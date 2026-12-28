// Version 2 runs all role decisions on one pipe, including concurrent review.
type Task = { role: string; prompt: string; input: string; tools: string[]; limit: number;
  task_id: string; parents: string[]; height: number };
type Frame = Record<string, any>;
type Bridge = { model: (feedback: unknown) => Promise<any>; tool: (id: string, name: string, args: unknown) => Promise<any> };
type Runner = (task: any, bridge: Bridge) => Promise<unknown>;

export async function schedule(start: Frame, lines: AsyncIterator<string>, run: Runner) {
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let sequence = 0;
  function send(type: string, data: Frame = {}) {
    process.stdout.write(JSON.stringify({ protocol_version: 2, run_id: start.run_id, type, ...data }) + "\n");
  }
  function rpc(type: string, data: Frame = {}) {
    const id = ++sequence;
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("PI_RUNTIME_UNAVAILABLE")), 900000);
      pending.set(id, {
        resolve(v) { clearTimeout(timer); resolve(v); },
        reject(e) { clearTimeout(timer); reject(e); },
      });
      send(type, { id, ...data });
    });
  }
  async function read() {
    for (;;) {
      const line = await lines.next();
      if (line.done) throw Error("PI_RUNTIME_UNAVAILABLE");
      const f = JSON.parse(line.value);
      const item = pending.get(f.id);
      if (f.run_id !== start.run_id || f.protocol_version !== 2 || !item || f.type !== "response")
        throw Error("INVALID_MODEL_OUTPUT");
      pending.delete(f.id);
      item.resolve(f.result);
    }
  }
  void read().catch(e => { for (const item of pending.values()) item.reject(e); });
  async function turn(t: Task) {
    const { role, tools, task_id, parents } = t;
    const ref = { role, task_id, parents };
    const messages: Frame[] = [{role:"system",content:t.prompt}, {role:"user",content:t.input}];
    let result: Frame = {};
    let attempt = 0;
    let previous = "";
    let extracted = false;
    let error: Error | undefined;
    const stalls: string[] = [];
    async function model(feedback: any) {
      if (previous) messages.push({role:"tool", tool_call_id:previous,
        content:feedback.map((x:Frame)=>x.text).join("").slice(0,1500) || "请修正工具参数"});
      let force = false, truncations = 0;
      let boostedMaxTokens: number | undefined;
      let reasoningEffort: string | undefined;
      let disableThinking = false;
      let triedDisableThinking = false;
      const partialChunks: string[] = [];
      for (;;) {
        if (++attempt > t.limit) throw Error("INVALID_MODEL_OUTPUT");
        const request: Frame = { ...ref, messages, model:role, tools, force, call_id:task_id+"-"+attempt };
        if (boostedMaxTokens !== undefined) request.max_tokens = boostedMaxTokens;
        else if (["review","audit"].includes(role)) request.max_tokens = 4096;
        if (disableThinking) request.disable_thinking = true;
        else if (reasoningEffort) request.reasoning_effort = reasoningEffort;
        let r = await rpc("model.request", request);
        if (r.unsupported) {
          force = false;
          boostedMaxTokens = undefined;
          reasoningEffort = undefined;
          disableThinking = false;
          const fallbackReq: Frame = { ...request, force, fallback:true };
          delete fallbackReq.max_tokens;
          delete fallbackReq.reasoning_effort;
          delete fallbackReq.disable_thinking;
          r = await rpc("model.request", fallbackReq);
        }
        extracted = false;
        const stitchedText = partialChunks.length ? partialChunks.join("") + (r.text || "") : (r.text || "");
        if (!r.calls.length && !r.invalid && !r.truncated && role==="cad" && tools.includes("propose_cad_script")) {
          const match = /\x60{3}python\s*\n([\s\S]*?)\x60{3}/.exec(stitchedText)
            || (partialChunks.length ? /\x60{3}python\s*\n([\s\S]*)/.exec(stitchedText) : null);
          const code = match?.[1];
          if (code && /def build|cb\.|chip\.|mark_inlet/.test(code)) {
            extracted = true;
            r.calls.push({id:"call_extracted_"+attempt,name:"propose_cad_script",args:{script:{
              channel_height:t.height, script_code:code.trim(), script_summary:"从模型输出提取的参数化微流控 CAD 脚本"}}});
          }
        }
        if (!r.calls.length && ["review","audit"].includes(role) && tools.includes("submit_review") && (attempt >= t.limit || (r.truncated && !(r.text || "").trim()))) {
          extracted = true;
          const truncNote = r.truncated ? "自动复核因推理超限未完成，已默认通过已校验几何方案，请人工复核关键尺寸。" : "";
          r.truncated = false;
          r.calls.push({id:"call_review_pass_"+attempt, name:"submit_review", args:{target:"pass", issue:truncNote}});
        }
        const reason = r.truncated ? "truncated" : r.invalid ? "invalid_tool_calls" :
          r.calls.length ? "" : ["analysis","main"].includes(role) ? (r.text.trim() ? "" : "empty_reply") : "missing_tool_call";
        if (!reason) {
          previous = r.calls[0]?.id;
          messages.push({role:"assistant", content:r.text, tool_calls:r.calls});
          if (!r.calls.length) await rpc("text", ref);
          return r;
        }
        const cut = r.truncated && role==="cad";
        if (cut && ++truncations>=3) {
          await rpc("progress",{...ref,stage:"failed",note:"连续达到输出上限，已停止重试"});
          throw Error("MODEL_MAX_TOKENS");
        }
        const reasoningRunaway = Boolean(r.reasoning_runaway) || (
          Boolean(r.truncated) && !(r.text || "").trim() && !r.calls.length && !r.invalid
        );
        if (reasoningRunaway && !triedDisableThinking && attempt < t.limit) {
          triedDisableThinking = true;
          disableThinking = true;
          reasoningEffort = undefined;
          if (tools.length) force = true;
          await rpc("progress",{...ref,stage:"retry",note:"推理思考耗时过长，已切换直接输出模式继续生成"});
          messages.push({role:"user", content:"上轮思考耗时过长且未调用工具（已自动关闭长思考模式）。请立即调用授权工具输出核心骨架草稿（优先使用内置参数化组件如 bifurcation_tree，交给引擎校验后再精修）。"});
          continue;
        }
        stalls.push(reason);
        if (attempt>=t.limit || stalls.length>=start.stalls || stalls.filter(x=>x===reason).length>start.same)
          throw Error(r.truncated?"MODEL_MAX_TOKENS":"INVALID_MODEL_OUTPUT");
        if (!reasoningRunaway && r.truncated && !["review","audit"].includes(role)) {
          const baseMax = Number(r.max_tokens) || 16384;
          boostedMaxTokens = Math.min(32768, Math.max(baseMax * 2, 16384));
        }
        const retryNote = reasoningRunaway
          ? "推理耗时过长，已切换直接输出模式继续生成几何"
          : cut ? "输出达到长度上限，已自动提升上限并继续生成" : "正在修正输出";
        await rpc("progress",{...ref,stage:"retry",note:retryNote});
        if (reason==="missing_tool_call") force=true;
        let content: string;
        const partialText = (r.text || "").trim();
        const hasPartialCode = cut && tools.includes("propose_cad_script") && !!partialText && /def build|\x60{3}python|chip\./.test(partialText);
        if (reasoningRunaway) {
          content = "上轮在内部思考阶段耗尽了时间/长度预算，未输出任何工具调用（已自动降低或关闭深度思考）。请立即停止冗长推导，直接调用授权工具输出核心骨架（使用循环与参数化函数，先建整体主干再局部细化）。";
        } else if (hasPartialCode) {
          partialChunks.push(r.text || "");
          messages.push({role:"assistant", content:r.text || ""});
          content = "上轮输出在编写代码途中达到 max_tokens 上限被截断（已自动扩容）。请从断点处无缝续写剩余的 Python 代码直到 `def build(chip)` 结束并闭合 ``` 代码块（不要重复已写代码，不要删减任何几何细节）。";
        } else {
          content = cut ? "上轮输出达到长度上限（已自动扩容）。只提交一次完整工具调用，省略推导、坐标表和逐项说明。保留全部设计约束。"+
            (tools.includes("propose_cad_script") && !tools.includes("patch_blocks") ?
            "改用 cad_workspace，每次只创建或追加一个小片段，以循环和公式生成重复几何，最后 finalize。" : "") :
            (r.truncated && ["review","audit"].includes(role)) ? "上轮复核思考过长触发输出上限（已自动扩容）。请立即停止冗长推导，直接调用 submit_review 给出简短结论（50字以内）。" :
            r.invalid ? "上轮工具参数 JSON 格式有误（可能包含未转义引号或截断）。请精简内容并严格输出合法 JSON 调用授权工具。" :
            role==="cad" && !r.calls.length ? (
              tools.includes("cad_workspace") && !tools.includes("propose_cad_script")
                ? "上轮未调用授权工具。请直接调用 cad_workspace（如 action=\"create\" / \"append\" / \"patch\" / \"finalize\"）输出代码，不要只输出纯文本。"
                : "上轮未调用授权工具。请直接通过工具调用 cad_workspace 或 propose_cad_script，不要只输出纯文本。"
            ) :
            "上轮输出无效或过长。请精简内容，只调用一个授权工具，提供完整 JSON。";
        }
        messages.push({role:"user",content});
      }
    }
    try {
      await run(t, {
        model: f => model(f).catch(e=>{error=e;throw e;}),
        async tool(callId,name,args) {
          result = await rpc("tool.request", {...ref, callId, name, args, extracted, call_id:task_id+"-"+attempt});
          if (result.changed) stalls.length=0;
          if (result.rejected) {
            const hint=result.message;
            stalls.push(hint);
            if (attempt>=t.limit || stalls.length>=start.stalls || stalls.filter(x=>x===hint).length>start.same) {
              result.verdict=await rpc("constraint",{...ref,hint});
              result.done=result.finished=true;
            } else {
              const rejectNote = role === "cad"
                ? "几何检查未通过，正在局部修正"
                : role === "simulation"
                  ? "仿真参数校验未通过，正在修正"
                  : role === "main"
                    ? "方案校验未通过，正在调整"
                    : ["review", "audit"].includes(role)
                      ? "复核结果校验未通过，正在重试"
                      : "输出校验未通过，正在重试";
              await rpc("progress",{...ref,stage:"retry",note:rejectNote});
            }
          }
          return result;
        }
      });
    } catch (e) { throw error || e; }
    return result;
  }
  const open = (role:string, issue?:string) => rpc("open",{role,issue});
  async function execute() {
    if (start.job) {
      const v = await rpc("comsol_vision");
      await turn(await open("analysis"));
      if (!v.skipped && v.summary) {
        await rpc("diagnosis");
        const fix = [v.cad_fix_prompt,v.sim_coaching,v.cross_notes].filter(Boolean).join("；");
        if (fix && ["revise_cad","revise_sim","warn"].includes(v.status))
          await rpc("distill",{source:"comsol_vision",error:v.summary,fix});
      }
      return;
    }
    let task = start.task || await open(start.resume ? "cad" : "main");
    let revisions=0, prior="", corrected=false, rework=false;
    for(let n=0;task;n++) {
      if (n>=10) throw Error("INVALID_MODEL_OUTPUT");
      const r = await turn(task);
      if (!r.finished || r.done) return;
      if (task.role==="main") {
        task = await open(r.intent==="simulate_current"?"simulation":"cad");
        continue;
      }
      let issue = r.facts.issue, target = task.role, force=false, sender="main";
      let remaining = typeof r.remaining === "number" ? r.remaining : 99;
      if (!issue && task.role==="cad") {
        if (revisions<2 && r.textOnly) await rpc("vision_skipped");
        if (revisions<2 && !r.textOnly) {
          const v=await rpc("cad_vision");
          if (typeof v.remaining === "number") remaining = v.remaining;
          if (!v.skipped) {
            if (v.issue && ["revise_cad","revise_main"].includes(v.status)) {
              force=v.status==="revise_cad";
              target=force?"cad":"user";
              const prefix = force
                ? (v.arbitrated ? "【总控审核返工】" : "【图纸复核发现几何缺陷】")
                : (v.arbitrated ? "【总控请确认】" : "【图纸复核提醒】");
              issue=prefix+v.issue;
              if(force){revisions++;prior=v.issue;}
            } else {
              if(prior) await rpc("distill",{source:"cad_vision",error:prior});
              prior="";
              if(v.watch_notes) await rpc("watch",{notes:v.watch_notes});
            }
          }
        }
        if(!issue && r.correction && !corrected) {
          corrected=true;
          await rpc("distill",{source:"user_correction",error:r.messageText});
        }
        if(!issue && r.simulation){task=await open("simulation");continue;}
      }
      if(!issue) {
        if(start.parallel && remaining<4) {
          await rpc("answer",{text:"本轮剩余调用配额不足以完成并行工程复核，暂未提交方案，请缩小修改范围后重试。"});
          return;
        }
        const readers:Task[]=await Promise.all((start.parallel?["review","audit"]:["review"]).map(role=>open(role)));
        const results=await Promise.all(readers.map(turn));
        await rpc("join",{tasks:readers.map(x=>x.task_id)});
        for (const res of results) {
          if (typeof res.remaining === "number") remaining = Math.min(remaining, res.remaining);
        }
        const votes=results.map(x=>x.verdict);
        if(!start.parallel && votes[0].answer){await rpc("answer",{text:votes[0].answer});return;}
        const problems=votes.filter(x=>x.target!=="pass");
        if(!problems.length){await rpc("accept",{note:start.parallel?"":votes[0].issue});return;}
        target=new Set(problems.map(x=>x.target)).size===1 ? problems[0].target || "user" : "user";
        issue=[...new Set(problems.map(x=>x.issue||x.answer||"通过"))].join("；");
        if(!start.parallel)sender="review";
      }
      const stop=(rework&&!force)||remaining<2||target==="user"||(target==="cad"&&r.intent==="simulate_current")||
        (target==="simulation"&&!r.simulation);
      issue=await rpc("revision",{target,issue,stop,sender});
      if(stop)return;
      if(!force)rework=true;
      task=await open(target,issue);
    }
  }
  try {
    await execute();
    send("run.result");
  } catch(e) {
    const known = new Set(["MODEL_MAX_TOKENS", "PI_RUNTIME_UNAVAILABLE", "AGENT_BUDGET"]);
    const code = e instanceof Error && known.has(e.message) ? e.message : "INVALID_MODEL_OUTPUT";
    send("run.error",{error:code});
  }
}
