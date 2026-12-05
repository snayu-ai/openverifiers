import { afterAll, describe, expect, test } from "bun:test";
import { GuardBlocked, GuardClient, GuardHeld, GuardUnreachable } from "../src/doors/sdk.ts";
import { TOKEN, deadUrl, startStub } from "./fixtures/doors/stub.ts";

const stubs: ReturnType<typeof startStub>[] = [];
function stub(a?: Parameters<typeof startStub>[0]) {
  const s = startStub(a);
  stubs.push(s);
  return s;
}
afterAll(() => stubs.forEach((s) => s.stop()));

const REFUND = { kind: "action", type: "refund", target: "order_1", args: { amount_cents: 55000 }, actor: "bot" } as const;

describe("SDK", () => {
  test("allow runs fn and passes the receipt; token sent as bearer; body as given", async () => {
    const s = stub();
    const c = new GuardClient({ url: s.url, token: TOKEN });
    let ran = 0;
    const out = await c.guarded(REFUND, (a) => {
      ran++;
      return a.receipt?.id;
    });
    expect(out).toBe("rcpt_1");
    expect(ran).toBe(1);
    expect(s.seen[0]!.auth).toBe(`Bearer ${TOKEN}`);
    expect(s.seen[0]!.path).toBe("/v1/check");
    expect(s.seen[0]!.body).toEqual(REFUND);
  });

  test("block throws GuardBlocked with reasons and does not run fn", async () => {
    const s = stub({ decision: "block", reasons: ["over_approval_limit"], missing: [] });
    const c = new GuardClient({ url: s.url, token: TOKEN });
    let ran = false;
    const err = await c.guarded(REFUND, () => (ran = true)).catch((e) => e);
    expect(err).toBeInstanceOf(GuardBlocked);
    expect(err.reasons).toEqual(["over_approval_limit"]);
    expect(ran).toBe(false);
  });

  test("hold throws GuardHeld with missing items and approvalId", async () => {
    const s = stub({ decision: "hold", reasons: [], missing: ["tests_passed(c_a1)"], approvalId: "apr_9" });
    const c = new GuardClient({ url: s.url, token: TOKEN });
    let ran = false;
    const err = await c.guarded(REFUND, () => (ran = true)).catch((e) => e);
    expect(err).toBeInstanceOf(GuardHeld);
    expect(err.missing).toEqual(["tests_passed(c_a1)"]);
    expect(err.approvalId).toBe("apr_9");
    expect(ran).toBe(false);
  });

  test("connection refused fails closed", async () => {
    const c = new GuardClient({ url: deadUrl(), token: TOKEN, timeoutMs: 1000 });
    let ran = false;
    const err = await c.guarded(REFUND, () => (ran = true)).catch((e) => e);
    expect(err).toBeInstanceOf(GuardUnreachable);
    expect(ran).toBe(false);
  });

  test("timeout fails closed", async () => {
    const slow = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Promise<Response>(() => {}) });
    try {
      const c = new GuardClient({ url: `http://127.0.0.1:${slow.port}`, token: TOKEN, timeoutMs: 150 });
      let ran = false;
      const err = await c.guarded(REFUND, () => (ran = true)).catch((e) => e);
      expect(err).toBeInstanceOf(GuardUnreachable);
      expect(err.message).toContain("timed out");
      expect(ran).toBe(false);
    } finally {
      slow.stop(true);
    }
  });

  test("wrong token (HTTP 401), garbage and unknown decisions fail closed", async () => {
    const s = stub();
    const bad = new GuardClient({ url: s.url, token: "nope" });
    expect(await bad.check(REFUND).catch((e) => e)).toBeInstanceOf(GuardUnreachable);
    const weird = stub({ decision: "maybe" });
    const c = new GuardClient({ url: weird.url, token: TOKEN });
    let ran = false;
    expect(await c.guarded(REFUND, () => (ran = true)).catch((e) => e)).toBeInstanceOf(GuardUnreachable);
    const empty = stub({});
    expect(await new GuardClient({ url: empty.url, token: TOKEN }).guarded(REFUND, () => (ran = true)).catch((e) => e)).toBeInstanceOf(GuardUnreachable);
    expect(ran).toBe(false);
  });

  test("approve, pendingApprovals, receipt, health", async () => {
    const s = stub();
    const c = new GuardClient({ url: s.url, token: TOKEN });
    expect((await c.approve("apr_1", true, "maria")).state).toBe("approved");
    expect(s.seen.at(-1)!.body).toEqual({ approve: true, approver: "maria" });
    expect(s.seen.at(-1)!.path).toBe("/v1/approvals/apr_1");
    expect(await c.pendingApprovals()).toEqual([{ id: "apr_1", state: "pending" }]);
    expect(s.seen.at(-1)!.path).toBe("/v1/approvals?state=pending");
    expect(((await c.receipt("rcpt_1")) as any).id).toBe("rcpt_1");
    expect(await c.health()).toEqual({ ok: true });
  });
});

// ---------- Claude Code hooks (run through the real CLI, as Claude Code would) ----------

import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

async function runCli(args: string[], stdin: string, cwd: string, env: Record<string, string> = {}) {
  const p = Bun.spawn(["bun", CLI, ...args], {
    cwd,
    env: { ...process.env, SNAYU_GUARD_TOKEN: TOKEN, ...env },
    stdin: new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { stdout, stderr, code };
}

function git(cwd: string, ...a: string[]) {
  const r = Bun.spawnSync(["git", "-C", cwd, ...a], { env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
}

function tempProject(withTask = true): { dir: string; head: string } {
  const dir = mkdtempSync(join(tmpdir(), "doors-"));
  git(dir, "init", "-q");
  writeFileSync(join(dir, "a.txt"), "x");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  if (withTask) {
    mkdirSync(join(dir, ".snayu"));
    writeFileSync(join(dir, ".snayu", "task.json"), JSON.stringify({ task: "task_7", repo: "." }));
  }
  return { dir, head: git(dir, "rev-parse", "HEAD") };
}

const STOP = (url: string, ...extra: string[]) => ["doors", "hook", "stop", "--url", url, "--task-file", ".snayu/task.json", ...extra];
const stopInput = (dir: string, active = false) => JSON.stringify({ hook_event_name: "Stop", cwd: dir, stop_hook_active: active });

describe("Stop hook", () => {
  test("allow: exit 0, no output; asks Guard for claim done on HEAD", async () => {
    const s = stub();
    const { dir, head } = tempProject();
    const r = await runCli(STOP(s.url), stopInput(dir), dir);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
    expect(s.seen).toHaveLength(1);
    expect(s.seen[0]!.auth).toBe(`Bearer ${TOKEN}`);
    expect(s.seen[0]!.body).toMatchObject({ kind: "claim", type: "done", target: "task_7", args: { commit: head } });
  });

  test("no task file: allow without calling Guard", async () => {
    const s = stub();
    const { dir } = tempProject(false);
    const r = await runCli(STOP(s.url), stopInput(dir), dir);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
    expect(s.seen).toHaveLength(0);
  });

  test("block and hold: JSON block with a plain reason", async () => {
    const { dir } = tempProject();
    const b = stub({ decision: "block", reasons: ["tests_failed"], missing: [] });
    const r = await runCli(STOP(b.url), stopInput(dir), dir);
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("tests_failed");
    const h = stub({ decision: "hold", reasons: [], missing: ["tests_passed(c_a1)"], approvalId: "apr_3" });
    const r2 = await runCli(STOP(h.url), stopInput(dir), dir);
    const out2 = JSON.parse(r2.stdout);
    expect(out2.decision).toBe("block");
    expect(out2.reason).toContain("tests_passed(c_a1)");
    expect(out2.reason).toContain("apr_3");
  });

  test("--exit2: reason on stderr, exit code 2", async () => {
    const { dir } = tempProject();
    const b = stub({ decision: "block", reasons: ["tests_failed"], missing: [] });
    const r = await runCli(STOP(b.url, "--exit2"), stopInput(dir), dir);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("tests_failed");
  });

  test("Guard down: blocks (fail closed)", async () => {
    const { dir } = tempProject();
    const r = await runCli(STOP(deadUrl()), stopInput(dir), dir);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ decision: "block", reason: "Guard unreachable: cannot confirm the task is done" });
  });

  test("not a git repo: blocks rather than guessing a commit", async () => {
    const s = stub();
    const dir = mkdtempSync(join(tmpdir(), "doors-nogit-"));
    mkdirSync(join(dir, ".snayu"));
    writeFileSync(join(dir, ".snayu", "task.json"), JSON.stringify({ task: "task_7", repo: "." }));
    const r = await runCli(STOP(s.url), stopInput(dir), dir);
    expect(JSON.parse(r.stdout).decision).toBe("block");
    expect(s.seen).toHaveLength(0);
  });

  test("loop guard: third identical block with stop_hook_active allows with a warning; counter resets", async () => {
    const s = stub({ decision: "block", reasons: ["tests_failed"], missing: [] });
    const { dir } = tempProject();
    const r1 = await runCli(STOP(s.url), stopInput(dir, false), dir);
    expect(JSON.parse(r1.stdout).decision).toBe("block");
    const r2 = await runCli(STOP(s.url), stopInput(dir, true), dir);
    expect(JSON.parse(r2.stdout).decision).toBe("block");
    const r3 = await runCli(STOP(s.url), stopInput(dir, true), dir);
    expect(r3.stdout).toBe("");
    expect(r3.code).toBe(0);
    expect(r3.stderr).toContain("allowing stop");
    expect(existsSync(join(dir, ".snayu", "stop-hook-state.json"))).toBe(false);
    // Without stop_hook_active the loop guard never lets go.
    for (let i = 0; i < 4; i++) expect(JSON.parse((await runCli(STOP(s.url), stopInput(dir, false), dir)).stdout).decision).toBe("block");
  });

  test("loop guard: a different reason restarts the count", async () => {
    const { dir } = tempProject();
    const a = stub({ decision: "block", reasons: ["one"], missing: [] });
    const b = stub({ decision: "block", reasons: ["two"], missing: [] });
    await runCli(STOP(a.url), stopInput(dir, true), dir);
    await runCli(STOP(a.url), stopInput(dir, true), dir);
    const r = await runCli(STOP(b.url), stopInput(dir, true), dir);
    expect(JSON.parse(r.stdout).decision).toBe("block");
    expect(JSON.parse(readFileSync(join(dir, ".snayu", "stop-hook-state.json"), "utf8")).count).toBe(1);
  });
});

describe("TaskCompleted hook", () => {
  const TC = (url: string) => ["doors", "hook", "task-completed", "--url", url, "--task-file", ".snayu/task.json"];
  test("allow exits 0; block and Guard down exit 2 with reason on stderr; input task_id wins", async () => {
    const { dir, head } = tempProject();
    const input = (extra: object = {}) => JSON.stringify({ hook_event_name: "TaskCompleted", cwd: dir, ...extra });
    const ok = stub();
    const a = await runCli(TC(ok.url), input({ task_id: "task_99" }), dir);
    expect(a.code).toBe(0);
    expect(a.stdout + a.stderr).toBe("");
    expect(ok.seen[0]!.body).toMatchObject({ kind: "claim", type: "done", target: "task_99", args: { commit: head } });
    await runCli(TC(ok.url), input(), dir);
    expect(ok.seen[1]!.body.target).toBe("task_7");
    const b = stub({ decision: "block", reasons: ["tests_failed"], missing: [] });
    const r = await runCli(TC(b.url), input(), dir);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("tests_failed");
    const d = await runCli(TC(deadUrl()), input(), dir);
    expect(d.code).toBe(2);
    expect(d.stderr).toContain("Guard unreachable");
  });
});

const PRE = (url: string, tools = "Bash,Write") => ["doors", "hook", "pretool", "--url", url, "--tools", tools];
const preInput = (tool: string, tool_input: object) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool, tool_input });

describe("PreToolUse hook", () => {
  test("allow: exit 0 with nothing; request carries type, target and flattened args", async () => {
    const s = stub();
    const r = await runCli(PRE(s.url), preInput("Bash", { command: "rm -rf build", timeout: 5000, big: "x".repeat(2000) }), tmpdir());
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("");
    const body = s.seen[0]!.body;
    expect(body).toMatchObject({ kind: "action", type: "tool_bash", target: "rm -rf build" });
    expect(body.args.timeout).toBe("5000");
    expect(body.args.big.length).toBe(500);
  });

  test("block gives deny; hold gives ask", async () => {
    const b = stub({ decision: "block", reasons: ["destructive_command"], missing: [] });
    const r = await runCli(PRE(b.url), preInput("Write", { file_path: "/etc/passwd", content: "x" }), tmpdir());
    expect(r.code).toBe(0);
    const o = JSON.parse(r.stdout).hookSpecificOutput;
    expect(o.hookEventName).toBe("PreToolUse");
    expect(o.permissionDecision).toBe("deny");
    expect(o.permissionDecisionReason).toContain("destructive_command");
    expect(b.seen[0]!.body).toMatchObject({ type: "tool_write", target: "/etc/passwd" });
    const h = stub({ decision: "hold", reasons: [], missing: [], approvalId: "apr_5" });
    const o2 = JSON.parse((await runCli(PRE(h.url), preInput("Bash", { command: "deploy" }), tmpdir())).stdout).hookSpecificOutput;
    expect(o2.permissionDecision).toBe("ask");
    expect(o2.permissionDecisionReason).toContain("apr_5");
  });

  test("unlisted tools are not sent to Guard; Guard down denies listed tools", async () => {
    const s = stub({ decision: "block", reasons: ["x"], missing: [] });
    const r = await runCli(PRE(s.url), preInput("Read", { file_path: "/a" }), tmpdir());
    expect(r.stdout).toBe("");
    expect(s.seen).toHaveLength(0);
    const d = await runCli(PRE(deadUrl()), preInput("Bash", { command: "ls" }), tmpdir());
    expect(JSON.parse(d.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
  });
});

// ---------- MCP server ----------

class McpProc {
  proc!: ReturnType<typeof Bun.spawn>;
  private lines: string[] = [];
  private waiters: ((l: string) => void)[] = [];
  constructor(url: string) {
    this.proc = Bun.spawn(["bun", CLI, "doors", "mcp", "--url", url], {
      env: { ...process.env, SNAYU_GUARD_TOKEN: TOKEN },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    (async () => {
      let buf = "";
      const dec = new TextDecoder();
      for await (const c of this.proc.stdout as ReadableStream<Uint8Array>) {
        buf += dec.decode(c, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const l = buf.slice(0, i);
          buf = buf.slice(i + 1);
          const w = this.waiters.shift();
          if (w) w(l);
          else this.lines.push(l);
        }
      }
    })();
  }
  sendRaw(s: string) {
    (this.proc.stdin as import("bun").FileSink).write(s + "\n");
    (this.proc.stdin as import("bun").FileSink).flush();
  }
  next(): Promise<any> {
    const l = this.lines.shift();
    if (l !== undefined) return Promise.resolve(JSON.parse(l));
    return new Promise((res) => this.waiters.push((x) => res(JSON.parse(x))));
  }
  async rpc(method: string, params?: object, id: number = 1): Promise<any> {
    this.sendRaw(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }));
    return this.next();
  }
  async close(): Promise<number> {
    (this.proc.stdin as import("bun").FileSink).end();
    return this.proc.exited;
  }
}

describe("MCP server", () => {
  test("initialize, notification, ping, tools/list", async () => {
    const s = stub();
    const m = new McpProc(s.url);
    const init = await m.rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    expect(init.result.protocolVersion).toBe("2024-11-05");
    expect(init.result.capabilities.tools).toBeDefined();
    m.sendRaw(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })); // no reply
    expect((await m.rpc("ping", undefined, 2)).result).toEqual({});
    const list = await m.rpc("tools/list", undefined, 3);
    expect(list.id).toBe(3);
    expect(list.result.tools.map((t: any) => t.name).sort()).toEqual(["check_action", "check_done"]);
    expect(await m.close()).toBe(0);
  });

  test("tools/call check_action and check_done forward to Guard", async () => {
    const s = stub({ decision: "hold", reasons: [], missing: ["tests_passed(c_1)"], approvalId: "apr_2", receipt: { id: "rcpt_7" } });
    const m = new McpProc(s.url);
    const a = await m.rpc("tools/call", { name: "check_action", arguments: { type: "refund", target: "order_1", args: { amount_cents: 55000 }, actor: "bot" } });
    expect(a.result.isError).toBe(false);
    expect(a.result.structuredContent).toMatchObject({ decision: "hold", missing: ["tests_passed(c_1)"], approvalId: "apr_2", receiptId: "rcpt_7" });
    expect(a.result.content[0].text).toContain("decision: hold");
    expect(a.result.content[0].text).toContain("rcpt_7");
    expect(s.seen[0]!.body).toEqual({ kind: "action", type: "refund", target: "order_1", args: { amount_cents: 55000 }, actor: "bot" });
    expect(s.seen[0]!.auth).toBe(`Bearer ${TOKEN}`);
    const d = await m.rpc("tools/call", { name: "check_done", arguments: { task: "task_7", commit: "abc123", actor: "bot" } }, 2);
    expect(d.result.structuredContent.decision).toBe("hold");
    expect(s.seen[1]!.body).toEqual({ kind: "claim", type: "done", target: "task_7", args: { commit: "abc123" }, actor: "bot" });
    await m.close();
  });

  test("errors: unknown method, bad params, unknown tool, parse error, invalid request", async () => {
    const s = stub();
    const m = new McpProc(s.url);
    expect((await m.rpc("no/such")).error.code).toBe(-32601);
    expect((await m.rpc("tools/call", { name: "check_action", arguments: { type: "refund" } }, 2)).error.code).toBe(-32602);
    expect((await m.rpc("tools/call", { name: "check_done", arguments: { task: 7, commit: "x" } }, 3)).error.code).toBe(-32602);
    expect((await m.rpc("tools/call", { name: "nope", arguments: {} }, 4)).error.code).toBe(-32602);
    expect((await m.rpc("tools/call", { arguments: {} }, 5)).error.code).toBe(-32602);
    m.sendRaw("{not json");
    const pe = await m.next();
    expect(pe.error.code).toBe(-32700);
    expect(pe.id).toBeNull();
    m.sendRaw(JSON.stringify({ id: 9, method: "ping" }));
    expect((await m.next()).error.code).toBe(-32600);
    expect(s.seen).toHaveLength(0); // nothing reached Guard
    await m.close();
  });

  test("Guard down: tool error, never an allow", async () => {
    const m = new McpProc(deadUrl());
    const r = await m.rpc("tools/call", { name: "check_done", arguments: { task: "t", commit: "c" } });
    expect(r.result.isError).toBe(true);
    expect(r.result.structuredContent.decision).not.toBe("allow");
    expect(r.result.content[0].text).toContain("Fail closed");
    await m.close();
  });
});
