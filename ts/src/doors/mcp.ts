/**
 * Snayu Guard as an MCP server on stdio: JSON-RPC 2.0, one JSON message per line, protocol
 * version 2024-11-05, standard library only. Tools: check_action, check_done.
 * A Guard failure is reported as a tool error (isError), never as an allow.
 */

import { GuardClient, type ArgValue, type CheckAnswer, type CheckRequest } from "./sdk.ts";

export const PROTOCOL_VERSION = "2024-11-05";

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

const TOOLS = [
  {
    name: "check_action",
    description:
      "Ask Snayu Guard whether an action may go ahead BEFORE doing it (refund, deploy, delete, merge, ...). Only proceed when the decision is allow; use the receipt id as the idempotency key.",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", description: "Action type, for example refund or deploy" },
        target: { type: "string", description: "What the action is about, for example order_1042" },
        args: { type: "object", description: "Action arguments, for example {\"amount_cents\": 55000}", additionalProperties: true },
        actor: { type: "string", description: "Who is acting (agent name)" },
      },
      required: ["type", "target"],
    },
  },
  {
    name: "check_done",
    description:
      "Ask Snayu Guard whether a task counts as done at a given commit. Guard gathers its own evidence (it runs the tests itself); do not tell the user the task is done unless the decision is allow.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "Task id, for example task_7" },
        commit: { type: "string", description: "The commit the work is on (full hash)" },
        actor: { type: "string", description: "Who is claiming (agent name)" },
      },
      required: ["task", "commit"],
    },
  },
];

type Id = string | number | null;

interface RpcError {
  code: number;
  message: string;
}

class ParamError extends Error {}

function str(p: Record<string, unknown>, k: string, required: boolean): string | undefined {
  const v = p[k];
  if (v === undefined || v === null) {
    if (required) throw new ParamError(`missing required argument: ${k}`);
    return undefined;
  }
  if (typeof v !== "string" || (required && v === "")) throw new ParamError(`argument ${k} must be a${required ? " non-empty" : ""} string`);
  return v;
}

function toRequest(name: string, a: Record<string, unknown>): CheckRequest {
  if (name === "check_action") {
    const type = str(a, "type", true)!;
    const target = str(a, "target", true)!;
    const actor = str(a, "actor", false);
    let args: Record<string, ArgValue> | undefined;
    if (a.args !== undefined) {
      if (typeof a.args !== "object" || a.args === null || Array.isArray(a.args)) throw new ParamError("argument args must be an object");
      args = {};
      for (const [k, v] of Object.entries(a.args)) {
        if (v !== null && !["string", "number", "boolean"].includes(typeof v)) throw new ParamError(`args.${k} must be a string, number, boolean or null`);
        args[k] = v as ArgValue;
      }
    }
    return { kind: "action", type, target, ...(args ? { args } : {}), ...(actor ? { actor } : {}) };
  }
  const task = str(a, "task", true)!;
  const commit = str(a, "commit", true)!;
  const actor = str(a, "actor", false);
  return { kind: "claim", type: "done", target: task, args: { commit }, ...(actor ? { actor } : {}) };
}

function answerText(a: CheckAnswer): string {
  const lines = [`decision: ${a.decision}`];
  lines.push(`reasons: ${a.reasons.length ? a.reasons.join(", ") : "none"}`);
  lines.push(`missing: ${a.missing.length ? a.missing.join(", ") : "none"}`);
  if (a.approvalId) lines.push(`approvalId: ${a.approvalId}`);
  lines.push(`receipt: ${a.receipt?.id ?? "none"}`);
  if (a.validUntil) lines.push(`validUntil: ${a.validUntil}`);
  if (a.decision !== "allow") lines.push("Do NOT proceed or claim success until Guard says allow.");
  return lines.join("\n");
}

/** Handle one parsed JSON-RPC message. Returns the response, or null for notifications. */
export async function handleMessage(msg: unknown, guard: GuardClient): Promise<object | null> {
  const err = (id: Id, e: RpcError) => ({ jsonrpc: "2.0", id, error: e });
  if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return err(null, { code: INVALID_REQUEST, message: "Invalid Request" });
  const m = msg as Record<string, unknown>;
  const hasId = "id" in m;
  const id = (hasId ? m.id : null) as Id;
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string" || (hasId && id !== null && typeof id !== "string" && typeof id !== "number"))
    return err(hasId ? id : null, { code: INVALID_REQUEST, message: "Invalid Request" });
  const ok = (result: object) => ({ jsonrpc: "2.0", id, result });
  if (!hasId) return null; // notifications (notifications/initialized, ...) get no reply
  const method = m.method;
  const params = m.params;
  if (params !== undefined && (typeof params !== "object" || params === null || Array.isArray(params)))
    return err(id, { code: INVALID_PARAMS, message: "params must be an object" });
  const p = (params ?? {}) as Record<string, unknown>;

  switch (method) {
    case "initialize":
      return ok({ protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "snayu-guard", version: "0.1.0" } });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      const name = p.name;
      if (typeof name !== "string") return err(id, { code: INVALID_PARAMS, message: "params.name must be a string" });
      if (!TOOLS.some((t) => t.name === name)) return err(id, { code: INVALID_PARAMS, message: `Unknown tool: ${name}` });
      const args = p.arguments ?? {};
      if (typeof args !== "object" || args === null || Array.isArray(args)) return err(id, { code: INVALID_PARAMS, message: "params.arguments must be an object" });
      let req: CheckRequest;
      try {
        req = toRequest(name, args as Record<string, unknown>);
      } catch (e) {
        if (e instanceof ParamError) return err(id, { code: INVALID_PARAMS, message: e.message });
        throw e;
      }
      try {
        const a = await guard.check(req);
        const structured = {
          decision: a.decision,
          reasons: a.reasons,
          missing: a.missing,
          approvalId: a.approvalId ?? null,
          receiptId: a.receipt?.id ?? null,
          validUntil: a.validUntil ?? null,
        };
        return ok({ content: [{ type: "text", text: answerText(a) }], structuredContent: structured, isError: false });
      } catch (e) {
        const text = `Guard unreachable or gave no clear answer (${e instanceof Error ? e.message : String(e)}). Fail closed: treat this as NOT allowed.`;
        return ok({
          content: [{ type: "text", text }],
          structuredContent: { decision: "hold", reasons: ["guard_unreachable"], missing: [], approvalId: null, receiptId: null, validUntil: null },
          isError: true,
        });
      }
    }
    default:
      return err(id, { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` });
  }
}

/** Read newline-delimited JSON-RPC from stdin until it closes. Returns the exit code. */
export async function serveMcp(o: { url: string; token?: string | undefined; timeoutMs?: number }): Promise<number> {
  const guard = new GuardClient({ url: o.url, ...(o.token ? { token: o.token } : {}), ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) });
  const pending = new Set<Promise<void>>();
  const send = (obj: object) => process.stdout.write(JSON.stringify(obj) + "\n");
  const handleLine = async (line: string) => {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: PARSE_ERROR, message: "Parse error" } });
      return;
    }
    try {
      const r = await handleMessage(msg, guard);
      if (r) send(r);
    } catch (e) {
      const id = typeof msg === "object" && msg !== null && "id" in msg ? ((msg as { id: Id }).id ?? null) : null;
      send({ jsonrpc: "2.0", id, error: { code: -32603, message: `Internal error: ${e instanceof Error ? e.message : String(e)}` } });
    }
  };
  let buf = "";
  const dec = new TextDecoder();
  const take = (final: boolean) => {
    const parts = buf.split("\n");
    buf = final ? "" : parts.pop()!;
    for (const l of parts) {
      const t = l.trim();
      if (!t) continue;
      const pr = handleLine(t).finally(() => pending.delete(pr));
      pending.add(pr);
    }
  };
  for await (const chunk of Bun.stdin.stream()) {
    buf += dec.decode(chunk, { stream: true });
    take(false);
  }
  buf += dec.decode();
  take(true);
  await Promise.all(pending);
  return 0;
}
