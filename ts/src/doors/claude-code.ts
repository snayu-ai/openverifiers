/**
 * Claude Code hooks for Snayu Guard.
 *
 *   Stop        keeps the session going while Guard does not allow `done(task)` on the current HEAD.
 *   PreToolUse  asks Guard before listed tools run (deny on block, ask on hold).
 *
 * Both fail closed: when Guard cannot be reached the hook blocks. The functions are pure with
 * respect to the process (they return what to print and the exit code) so tests can call them.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { GuardClient, type CheckAnswer, type CheckRequest } from "./sdk.ts";

export interface HookResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface HookOptions {
  url: string;
  token?: string | undefined;
  timeoutMs?: number | undefined;
  taskFile?: string | undefined;
  exit2?: boolean | undefined;
  tools?: string[] | undefined;
}

const UNREACHABLE_REASON = "Guard unreachable: cannot confirm the task is done";
const LOOP_LIMIT = 3;
const ARG_CAP = 500;
const MAX_ARGS = 20;

function client(o: HookOptions): GuardClient {
  return new GuardClient({ url: o.url, ...(o.token ? { token: o.token } : {}), timeoutMs: o.timeoutMs ?? 5000 });
}

/** Plain words for what Guard said. */
export function explain(a: CheckAnswer, what: string): string {
  const parts: string[] = [];
  const verb = a.decision === "block" ? "blocked" : "is holding";
  parts.push(`Guard ${verb} ${what}.`);
  if (a.reasons.length) parts.push(`Reasons: ${a.reasons.join(", ")}.`);
  if (a.missing.length) parts.push(`Still missing: ${a.missing.join(", ")}.`);
  if (a.approvalId) parts.push(`A person must approve first (approval ${a.approvalId}).`);
  if (!a.reasons.length && !a.missing.length && !a.approvalId) parts.push("Guard gave no further detail.");
  return parts.join(" ");
}

function readJsonFile(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}

async function gitHead(repo: string): Promise<string> {
  const p = Bun.spawn(["git", "-C", repo, "rev-parse", "HEAD"], { stdout: "pipe", stderr: "pipe" });
  const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  const sha = out.trim();
  if (code !== 0 || !/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`cannot read HEAD of ${repo}`);
  return sha;
}

function inputOf(raw: string): Record<string, any> {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

interface LoopState {
  reason: string;
  count: number;
}

function stopResult(reason: string, o: HookOptions): HookResult {
  if (o.exit2) return { code: 2, stdout: "", stderr: reason + "\n" };
  return { code: 0, stdout: JSON.stringify({ decision: "block", reason }) + "\n", stderr: "" };
}

export async function stopHook(rawInput: string, o: HookOptions): Promise<HookResult> {
  const input = inputOf(rawInput);
  const base = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const taskFile = resolve(base, o.taskFile ?? ".snayu/task.json");
  if (!existsSync(taskFile)) return { code: 0, stdout: "", stderr: "" };
  const counter = join(base, ".snayu", "stop-hook-state.json");

  let reason: string | null = null; // null means allowed
  try {
    const t = readJsonFile(taskFile) as { task?: unknown; repo?: unknown };
    if (typeof t.task !== "string" || !t.task) throw new Error("task file has no task");
    const repo = resolve(base, typeof t.repo === "string" ? t.repo : ".");
    const commit = await gitHead(repo);
    const req: CheckRequest = { kind: "claim", type: "done", target: t.task, args: { commit }, actor: "claude-code" };
    let answer: CheckAnswer | null = null;
    try {
      answer = await client(o).check(req);
    } catch {
      reason = UNREACHABLE_REASON;
    }
    if (answer && answer.decision !== "allow") reason = explain(answer, `the claim that ${t.task} is done at commit ${commit.slice(0, 12)}`);
  } catch (e) {
    reason = `Guard hook cannot check the task: ${e instanceof Error ? e.message : String(e)}`;
  }

  if (reason === null) {
    rmSync(counter, { force: true });
    return { code: 0, stdout: "", stderr: "" };
  }

  // Loop guard: the same reason three times in a row, while Claude Code says the hook is already
  // keeping the agent going, lets the session stop so a person can look.
  let prev = 0;
  if (input.stop_hook_active === true) {
    try {
      const s = readJsonFile(counter) as LoopState;
      if (s.reason === reason && Number.isInteger(s.count)) prev = s.count;
    } catch {}
  }
  const count = prev + 1;
  if (input.stop_hook_active === true && count >= LOOP_LIMIT) {
    rmSync(counter, { force: true });
    return {
      code: 0,
      stdout: "",
      stderr: `snayu guard: allowing stop after ${LOOP_LIMIT} identical blocks; the task is still not confirmed done: ${reason}\n`,
    };
  }
  try {
    mkdirSync(dirname(counter), { recursive: true });
    writeFileSync(counter, JSON.stringify({ reason, count } satisfies LoopState));
  } catch {}
  return stopResult(reason, o);
}

function flatten(toolInput: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof toolInput !== "object" || toolInput === null) return out;
  for (const [k, v] of Object.entries(toolInput as Record<string, unknown>).slice(0, MAX_ARGS)) {
    const s = typeof v === "string" ? v : JSON.stringify(v) ?? "";
    out[k] = s.length > ARG_CAP ? s.slice(0, ARG_CAP) : s;
  }
  return out;
}

function pretoolOut(permissionDecision: "deny" | "ask", reason: string): HookResult {
  const o = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason: reason } };
  return { code: 0, stdout: JSON.stringify(o) + "\n", stderr: "" };
}

export async function pretoolHook(rawInput: string, o: HookOptions): Promise<HookResult> {
  const input = inputOf(rawInput);
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const listed = (o.tools ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (!tool || !listed.includes(tool.toLowerCase())) return { code: 0, stdout: "", stderr: "" };

  const ti = (typeof input.tool_input === "object" && input.tool_input !== null ? input.tool_input : {}) as Record<string, unknown>;
  const targetRaw = ti.command ?? ti.file_path ?? ti.path ?? ti.url ?? tool;
  const target = (typeof targetRaw === "string" ? targetRaw : String(targetRaw)).slice(0, ARG_CAP);
  const req: CheckRequest = {
    kind: "action",
    type: "tool_" + tool.toLowerCase().replace(/[^a-z0-9_]/g, "_"),
    target,
    args: flatten(ti),
    actor: "claude-code",
  };
  let answer: CheckAnswer;
  try {
    answer = await client(o).check(req);
  } catch {
    return pretoolOut("deny", `Guard unreachable: cannot confirm ${tool} is allowed`);
  }
  if (answer.decision === "allow") return { code: 0, stdout: "", stderr: "" };
  const reason = explain(answer, `the ${tool} call`);
  return pretoolOut(answer.decision === "block" ? "deny" : "ask", reason);
}


/**
 * TaskCompleted hook: same claim-done question as Stop, but a refusal is exit 2 with the reason on
 * stderr (Claude Code keeps the agent working). The task id comes from the hook input
 * (`task_id`) when present, else from the task file; the repo from the task file, else ".".
 */
export async function taskCompletedHook(rawInput: string, o: HookOptions): Promise<HookResult> {
  const input = inputOf(rawInput);
  const base = typeof input.cwd === "string" && input.cwd ? input.cwd : process.cwd();
  const taskFile = resolve(base, o.taskFile ?? ".snayu/task.json");
  let task: string | undefined = typeof input.task_id === "string" && input.task_id ? input.task_id : undefined;
  let repoRel = ".";
  if (existsSync(taskFile)) {
    try {
      const t = readJsonFile(taskFile) as { task?: unknown; repo?: unknown };
      if (task === undefined && typeof t.task === "string" && t.task) task = t.task;
      if (typeof t.repo === "string") repoRel = t.repo;
    } catch (e) {
      return refuse(`Guard hook cannot read the task file: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (task === undefined) return { code: 0, stdout: "", stderr: "" };
  let commit: string;
  try {
    commit = await gitHead(resolve(base, repoRel));
  } catch (e) {
    return refuse(`Guard hook cannot check the task: ${e instanceof Error ? e.message : String(e)}`);
  }
  let answer: CheckAnswer;
  try {
    answer = await client(o).check({ kind: "claim", type: "done", target: task, args: { commit }, actor: "claude-code" });
  } catch {
    return refuse(UNREACHABLE_REASON);
  }
  if (answer.decision === "allow") return { code: 0, stdout: "", stderr: "" };
  return refuse(explain(answer, `the claim that ${task} is done at commit ${commit.slice(0, 12)}`));
}

function refuse(reason: string): HookResult {
  return { code: 2, stdout: "", stderr: reason + "\n" };
}
