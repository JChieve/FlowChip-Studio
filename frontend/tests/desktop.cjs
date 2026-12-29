const {spawn} = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const {connect} = require('../electron/pipe.cjs');
const {randomUUID} = require('node:crypto');
const root = path.resolve(__dirname,'../..');
fs.mkdirSync(path.join(root,'.pytest_cache'),{recursive:true});
const dir = fs.mkdtempSync(path.join(root,'.pytest_cache','desktop-'));
const server = net.createServer(s=>s.destroy());
const design = {chip_type:'T_junction',geometry:{unit:'um',continuous_channel_width:100,
  continuous_channel_length:1500,dispersed_channel_width:120,dispersed_channel_length:800,
  outlet_width:150,outlet_length:2500,channel_height:50}};

// Loopback fixture substitutes only for the external model provider.
const seenImages = [];
const provider = require('node:http').createServer(async (req,res)=>{
  let text='';
  for await (const buf of req) text+=buf;
  const input=JSON.parse(text);
  const parts=input.messages.at(-1).content;
  const vision=Array.isArray(parts) && parts[1]?.image_url?.url.startsWith('data:image/png;base64,');
  if (vision) seenImages.push([input.model,parts[1].image_url.url]);
  const verdict=input.messages.length===1?'The dominant color is blue.':JSON.stringify({status:'pass'});
  const smokeCode = "def build(chip):\n    chip.set_height(50)\n    w1 = chip.well(500, center=(0, 0))\n    w2 = chip.well(500, center=(1500, 0))\n    chip.channel(w1, w2, width=100)\n    chip.mark_inlet('inlet_1', w1)\n    chip.mark_outlet('outlet_1', w2)\n";
  const hasCreated = (input.messages || []).some(m => m.role === 'tool' && String(m.content || '').includes('已创建草稿'));
  const replies={
    submit_design_spec:{spec:{chip_summary:'T junction'}},
    propose_cad_script:{script:{channel_height:50,script_summary:'T junction',script_code:smokeCode}},
    cad_workspace:hasCreated ? {action:'finalize'} : {action:'create',height:50,summary:'T junction',code:smokeCode},
    propose_design:{design},
    submit_review:{target:'pass'},
  };
  const name=input.tools?.map(t=>t.function.name).find(n=>Object.hasOwn(replies,n));
  const message={role:'assistant',content:vision?verdict:name?'':'T junction'};
  if(name) message.tool_calls=[{index:0,id:'call_'+name,type:'function',function:{name,arguments:JSON.stringify(replies[name])}}];
  const output={id:'test',created:1,model:'test',object:input.stream?'chat.completion.chunk':'chat.completion',
    choices:[{index:0,[input.stream?'delta':'message']:message,finish_reason:name?'tool_calls':'stop'}],
    usage:{prompt_tokens:10,completion_tokens:10,total_tokens:20}};
  res.setHeader('Content-Type',input.stream?'text/event-stream':'application/json');
  res.end(input.stream?'data: '+JSON.stringify(output)+'\n\ndata: [DONE]\n\n':JSON.stringify(output));
});

async function smoke() {
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  await new Promise((resolve,reject)=> {
    server.on('error',e=>e.code==='EADDRINUSE'?resolve():reject(e));
    server.listen(18765,'127.0.0.1',resolve);
  });
  const venvPython = path.join(root, '.venv', 'Scripts', 'python.exe');
  const defaultPython = fs.existsSync(venvPython) ? venvPython : 'python';
  const child = spawn(process.argv[2] || defaultPython,
    process.argv[2]?['--stdio']:['-m','backend.local_launcher','--stdio'],
    {cwd:root, windowsHide:true, env:{...process.env,NO_PROXY:'127.0.0.1,localhost',FLOWCHIP_DATA:dir},stdio:['pipe','pipe','inherit']});
  const pipe=connect(child, e=>{if(child.exitCode!==0) console.error(e);});
  async function start(path,method='GET',body) {
    return pipe.request({op:'start',method,path,body:JSON.stringify(body),headers:{'idempotency-key':randomUUID()}});
  }
  async function call(path,method,body,status=200) {
    const head=await start(path,method,body);
    const chunks=[];
    for (;;) {
      const data=await pipe.request({op:'pull',id:head.id});
      if(data.done)break;
      chunks.push(data.chunk);
    }
    const buf=Buffer.concat(chunks);
    assert.equal(head.status,status,buf.toString().slice(0,256));
    return head.headers['content-type'].includes('json')?JSON.parse(buf):buf;
  }
  try {
    assert(await pipe.handshake);
    assert.throws(()=>pipe.request({op:'start',method:'GET',path:'/../../secret'}));
    assert.equal((await call('/healthz')).local_mode,true);
    await Promise.all(['/api/auth/mode','/api/capabilities','/api/projects','/api/model-configs',
      '/api/dashboard/summary?range=7d','/api/principles','/api/storage/stats'].map(p=>call(p)));
    await call('/api/projects?limit=999','GET',undefined,422);
    const project=await call('/api/projects','POST',{name:'IPC'},201);
    const memory=await call('/api/principles','POST',{principle:'Use one consistent reference unit for each geometry.'});
    await call('/api/principles/'+memory.id,'PATCH',{enabled:false});
    await call('/api/principles/'+memory.id,'DELETE');
    const fixture=await call('/api/model-configs','POST',{name:'Fixture',provider:'deepseek',model:'deepseek-chat',
      base_url:'http://127.0.0.1:'+provider.address().port+'/v1',api_key:'local-fixture'},201);
    const probe=await call('/api/model-configs/'+fixture.id+'/test','POST',{vision:true,model:'qwen-plus-gateway'});
    assert.equal(probe.ok,true);
    assert.equal(probe.model,'qwen-plus-gateway');
    const created=await call('/api/projects/'+project.id+'/agent-runs','POST',{message:'T junction',review_level:'strict',agent_models:{cad_vision:fixture.id+'::qwen-plus-gateway'}},202);
    let run=created;
    for(let i=0;i<120 && ['queued','parsing'].includes(run.status);i++){
      await new Promise(r=>setTimeout(r,500));
      run=await call('/api/runs/'+created.id);
    }
    assert.equal(run.status,'awaiting_confirmation',JSON.stringify(run).slice(0,400));
    const board=await call('/api/runs/'+run.id+'/agents');
    assert.deepEqual(board.tasks.map(t=>t.role).sort(),['cad','cad_vision','main','review']);
    assert.deepEqual(seenImages.map(x=>x[0]),['qwen-plus-gateway','qwen-plus-gateway']);
    assert.notEqual(seenImages[0][1],seenImages[1][1]);
    const base='/api/runs/'+run.id;
    const stream=await start(base+'/events?trace_only=true');
    const event=await pipe.request({op:'pull',id:stream.id});
    assert.match(event.chunk.toString(),/id: \d+/);
    await pipe.request({op:'cancel',id:stream.id});
    assert((await call('/api/cad/export-dxf','POST',design)).length>100);
    await call(base+'/decisions','POST',{decision_id:run.pending.decision_id,decision:'approve'});
    for(let i=0;i<120;i++){
      const state=await call(base);
      if(state.status==='completed') {
        const job=await call('/api/simulations/'+state.job_id);
        const file=job.artifacts.find(a=>a.name==='geometry.dxf');
        assert.equal((await call('/api/artifacts/'+file.id)).length,file.size);
        console.log('IPC Pi subagents, CAD and artifact OK with port occupied');
        return;
      }
      assert.notEqual(state.status,'failed',state.error);
      await new Promise(r=>setTimeout(r,500));
    }
    throw Error('CAD timeout');
  } finally {
    pipe.cancelAll();
    child.stdin.end();
    server.close();
    provider.close();
  }
}
smoke().catch(e=>{console.error(e);process.exitCode=1;});
