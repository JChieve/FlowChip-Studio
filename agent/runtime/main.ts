import { schedule } from "./schedule.ts";
import { createInterface } from "node:readline";
import { Agent, type AgentTool } from "@earendil-works/pi-agent-core";
import { createAssistantMessageEventStream, type AssistantMessage, type JsonObject, type Model } from "@earendil-works/pi-ai";

type Role = "main" | "cad" | "simulation" | "review" | "audit" | "analysis";
type Task = { role: Role; prompt: string; input: string; tools: string[]; limit: number };
type Reply = {
  text: string;
  calls: { id: string; name: string; args: JsonObject }[];
  usage: { input_tokens: number; output_tokens: number; total_tokens: number };
};
type ToolReply = { finished: boolean; message: string; delegate?: Task };

// One worker pipe per run. Only one specialist owns the current turn.
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const incoming = lines[Symbol.asyncIterator]();
let runId: string;
let sequence = 0;
async function read() {
  const line = await incoming.next();
  if (line.done) throw new Error("worker disconnected");
  const frame = JSON.parse(line.value);
  if (![1, 2].includes(frame.protocol_version)) throw new Error("protocol mismatch");
  return frame;
}
function send(type: string, data: object) {
  process.stdout.write(JSON.stringify({ protocol_version: 1, run_id: runId, type, ...data }) + "\n");
}
async function rpc<T>(type: string, data: object): Promise<T> {
  const id = ++sequence;
  send(type, { id, ...data });
  const frame = await read();
  if (frame.run_id !== runId || frame.id !== id || frame.type !== "response")
    throw new Error("unexpected response");
  return frame.result;
}

// Model requests use the authenticated Python provider adapter. Pi owns tool
// execution and turn boundaries. No API keys or provider URLs enter this process.
const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const model: Model<"flowchip"> = {
  id: "worker", name: "FlowChip", api: "flowchip", provider: "flowchip", baseUrl: "",
  reasoning: false, input: ["text"], cost, contextWindow: 0, maxTokens: 0,
};

async function run(task: Task, bridge?: {
  model: (feedback: unknown) => Promise<Reply>;
  tool: (callId: string, name: string, args: unknown) => Promise<ToolReply>;
}): Promise<Task | undefined> {
  const { role } = task;
  let next: Task | undefined;
  let finished = false;
  let attempts = 0;
  const tools: AgentTool[] = task.tools.map(name => ({
    name, label: name, description: name,
    // Full tool schemas are bound at the provider and validated by Pydantic.
    parameters: { type: "object", additionalProperties: true },
    async execute(callId, args) {
      if (finished) throw new Error("task already completed");
      const result = bridge ? await bridge.tool(callId, name, args) : await rpc<ToolReply>("tool.request", { role, name, callId });
      finished = result.finished;
      next = result.delegate;
      return { content: [{ type: "text", text: result.message }], details: {}, terminate: finished };
    },
  }));
  const agent = new Agent({
    initialState: { model, systemPrompt: task.prompt, tools },
    toolExecution: "sequential",
    async streamFn(_, context) {
      if (finished || ++attempts > task.limit) throw new Error("turn limit");
      const last = context.messages.at(-1);
      const feedback = last?.role === "toolResult" ? last.content : [];
      const reply = bridge ? await bridge.model(feedback) : await rpc<Reply>("model.request", { role, feedback });
      const content: AssistantMessage["content"] = [];
      if (reply.text) content.push({ type: "text", text: reply.text });
      for (const call of reply.calls) {
        content.push({ type: "toolCall", id: call.id, name: call.name, arguments: call.args });
      }
      const stopReason = reply.calls.length ? "toolUse" : "stop";
      const message: AssistantMessage = {
        role: "assistant", api: model.api, model: model.id, provider: model.provider,
        content, stopReason, timestamp: Date.now(),
        usage: { input: reply.usage.input_tokens, output: reply.usage.output_tokens,
          totalTokens: reply.usage.total_tokens, cacheRead: 0, cacheWrite: 0, cost: { ...cost, total: 0 } },
      };
      const stream = createAssistantMessageEventStream();
      stream.push({ type: "start", partial: message });
      stream.push({ type: "done", reason: stopReason, message });
      return stream;
    },
  });
  await agent.prompt(task.input);
  if (agent.state.errorMessage || (role !== "main" && role !== "analysis" && !finished)) throw new Error("task failed");
  return next;
}

try {
  const start = await read();
  if (start.protocol_version === 2) {
    await schedule(start, incoming, run);
  } else {
  if (start.type !== "run.start" || !["main", "cad", "analysis", "review", "audit"].includes(start.task.role)) throw new Error("invalid start");
  runId = start.run_id;
  // Flatten handoffs so a failed child cannot be retried as a parent tool.
  // Allow two visual revisions in addition to normal review handoffs.
  let task: Task | undefined = start.task;
  for (let n = 0; task; n++) {
    if (n >= 10 || (n > 0 && task.role === "main")) throw new Error("invalid handoff");
    task = await run(task);
  }
  send("run.result", {});
  }
} catch {
  send("run.error", {});
  process.exitCode = 1;
} finally {
  lines.close();
  process.stdin.pause();
}
