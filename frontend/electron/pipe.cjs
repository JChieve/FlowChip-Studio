const { createInterface } = require('node:readline');
let sequence = 0;
const routes = /^\/(?:healthz|api\/(?:auth|capabilities|model-providers|model-configs|projects|runs|simulations|artifacts|principles|storage|cad|dashboard|local|compute\/(?:token|my-nodes|client-bundle))(?:\/[A-Za-z0-9_-]+)*)$/;

function connect(child, failed) {
  const calls = new Map();
  let closed = false;
  const send = frame => child.stdin.write(JSON.stringify(frame) + '\n');
  let ready;
  const handshake = new Promise(resolve => { ready = resolve; });
  const boot = setTimeout(() => fail('Backend startup timed out'), 90000);
  function fail(message) {
    if (closed) return;
    closed = true;
    clearTimeout(boot);
    ready(false);
    for (const call of calls.values()) call.reject?.(Error(message));
    calls.clear();
    failed(message);
  }
  child.on('error', e => fail(e.message));
  child.once('exit', () => fail('Local service exited'));
  child.stdin.on('error', e => fail(e.message));
  createInterface({input:child.stdout}).on('line', line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return fail('Invalid stdio response'); }
    if (msg.ready === 1) { clearTimeout(boot); ready(true); return; }
    if (!msg.id) return fail(msg.error || 'Invalid frame');
    const call = calls.get(msg.id);
    if (!call) return;
    if (msg.chunk !== undefined) msg.chunk = Buffer.from(msg.chunk, 'base64');
    if (call.resolve) {
      const resolve = call.resolve;
      call.resolve = call.reject = null;
      if (msg.done || msg.error) calls.delete(msg.id);
      resolve(msg);
    } else {
      const q = call.queue || (call.queue = []);
      if (q.length >= 512) {
        calls.delete(msg.id);
        send({ id: msg.id, op: 'cancel' });
        return;
      }
      q.push(msg);
    }
  });

  function request(frame) {
    if (closed) throw Error('Service unavailable');
    const { op, method, path, body, headers } = frame;
    let id = frame.id;
    if (op === 'start') {
      if (!['GET','POST','PUT','PATCH','DELETE'].includes(method) ||
          typeof path !== 'string' || path.length > 4096 || !routes.test(path.split('?')[0]) ||
          (body != null && (typeof body !== 'string' || Buffer.byteLength(body)>16000000)) ||
          calls.size>=128) throw Error('Invalid desktop operation');
      id = ++sequence;
      calls.set(id, {});
    }
    const call = calls.get(id);
    if (!call || op==='cancel') {
      if (call) {
        call.resolve?.({done:true});
        calls.delete(id);
        send({id,op});
      }
      return {done:true};
    }
    if (call.queue && call.queue.length > 0) {
      const next = call.queue.shift();
      if (next.done || next.error) calls.delete(id);
      return next;
    }
    if (call.resolve || !['start','pull'].includes(op)) throw Error('Invalid stream state');
    return new Promise((resolve,reject) => {
      const timer = setTimeout(() => {
        calls.delete(id);
        send({id,op:'cancel'});
        reject(Error('Local service timeout'));
      }, 300000);
      call.resolve = value => { clearTimeout(timer); resolve(value); };
      call.reject = error => { clearTimeout(timer); reject(error); };
      const safe = {};
      for (const name of ['idempotency-key','last-event-id']) {
        const value = headers?.[name];
        if (typeof value==='string' && /^[\x20-\x7e]{1,128}$/.test(value)) safe[name]=value;
      }
      send(op==='start'?{id,op,method,path,headers:safe,body}:{id,op});
    });
  }
  return {
    handshake,
    request,
    isClosed: () => closed,
    cancelAll() {
      for (const id of calls.keys()) request({op:'cancel',id});
    },
  };
}
module.exports = {connect};
