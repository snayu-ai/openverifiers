/**
 * Snayu Guard v0, end to end, with the real CLI, real adapters and a real git repository.
 *
 *   cd ts && bun examples/guard/demo.ts
 *
 * Part 1, done means done: an agent claims "task_7 is done" on a commit. Guard checks out that
 * exact commit in a clean temporary worktree, runs the project's tests itself, and reads git.
 * Part 2, refunds: Guard reads Stripe (fixture charges, read-only adapter) and the ledger (CSV)
 * before a refund runs. A naive allowlist gate ("refunds up to $1,000") is shown alongside.
 *
 * Everything runs locally; nothing leaves the machine. Prints a transcript.
 */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { GuardClient } from "../../src/doors/sdk.ts";

const TS = resolve(import.meta.dir, "..", "..");
const POLICIES = resolve(TS, "..", "drafts", "policies", "guard");
const work = mkdtempSync(join(tmpdir(), "snayu-guard-demo-"));
const AGENT = "agent-token-" + crypto.randomUUID();
const APPROVER = "approver-token-" + crypto.randomUUID();
const env = { ...process.env, SNAYU_GUARD_TOKEN: AGENT, SNAYU_GUARD_APPROVER_TOKEN: APPROVER };

async function sh(cmd: string[], cwd = TS, input?: string): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { cwd, env, stdin: input === undefined ? "ignore" : new Blob([input]), stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, out, err };
}
async function must(cmd: string[], cwd = TS) {
  const r = await sh(cmd, cwd);
  if (r.code !== 0) throw new Error(`${cmd.join(" ")} failed (${r.code}): ${r.err}${r.out}`);
  return r.out.trim();
}
const ovb = (...a: string[]) => must(["bun", "src/cli.ts", ...a]);

async function serve(config: string): Promise<{ url: string; stop: () => void }> {
  const p = Bun.spawn(["bun", "src/cli.ts", "guard", "serve", "--config", config, "--port", "0"], { cwd: TS, env, stdout: "pipe", stderr: "pipe" });
  const reader = p.stdout.getReader();
  let buf = "";
  while (!buf.includes("\n")) {
    const { value, done } = await reader.read();
    if (done) throw new Error("guard exited: " + (await new Response(p.stderr).text()));
    buf += new TextDecoder().decode(value);
  }
  const url = /listening (http:\/\/\S+)/.exec(buf)?.[1];
  if (!url) throw new Error("no listening line: " + buf);
  return { url, stop: () => p.kill() };
}

const line = (s = "") => console.log(s);
type Answer = Awaited<ReturnType<GuardClient["check"]>>;
const show = (label: string, a: Answer) =>
  line(`  ${label.padEnd(58)} -> ${a.decision.toUpperCase()}` +
    (a.reasons?.length ? `  reasons: ${a.reasons.join(", ")}` : "") +
    (a.missing?.length ? `  missing: ${a.missing.join(", ")}` : "") +
    (a.approvalId ? `  approval: ${a.approvalId}` : "") +
    (typeof (a as { ms?: number }).ms === "number" ? `  (${(a as { ms: number }).ms} ms)` : ""));

// ------------------------------------------------------------------ keys
const keys = join(work, "keys");
const keyInfo = JSON.parse(await ovb("guard", "keygen", "--dir", keys));

async function guardFor(name: string, policy: string, adapters: unknown): Promise<{ url: string; stop: () => void; bundle: string }> {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  const bundle = join(dir, "bundle.json");
  await ovb("guard", "bundle", policy, "--name", name, "--version", "0.1.0", "--key", keys, "--out", bundle);
  const config = join(dir, "guard.config.json");
  writeFileSync(config, JSON.stringify({
    bundle, trustedKeys: [keyInfo.publicKey], keyDir: keys, db: join(dir, "guard.db"),
    tokenEnv: "SNAYU_GUARD_TOKEN", approverTokenEnv: "SNAYU_GUARD_APPROVER_TOKEN", timeoutMs: 60000, adapters,
  }, null, 2));
  return { ...(await serve(config)), bundle };
}

// ------------------------------------------------------------------ part 1: done means done
line("PART 1: done means done (real git repository, tests run by Guard on the exact commit)");
const repo = join(work, "shop");
mkdirSync(repo);
const git = (...a: string[]) => must(["git", "-c", "user.name=demo", "-c", "user.email=demo@example.invalid", ...a], repo);
await git("init", "-q");
writeFileSync(join(repo, "package.json"), '{ "name": "shop", "private": true }\n');
writeFileSync(join(repo, ".gitignore"), ".snayu/\n"); // Guard's own task file must not count as uncommitted work
writeFileSync(join(repo, "total.test.ts"), 'import { expect, test } from "bun:test";\nimport { total } from "./total.ts";\ntest("total adds tax", () => expect(total(100, 0.1)).toBe(110));\n');
writeFileSync(join(repo, "total.ts"), "export const total = (price: number, tax: number) => price + tax; // bug\n");
await git("add", "-A");
await git("commit", "-q", "-m", "task_7: add totals (agent says done)");
const bad = await git("rev-parse", "HEAD");
writeFileSync(join(repo, "total.ts"), "export const total = (price: number, tax: number) => Math.round(price * (1 + tax));\n");
await git("commit", "-qam", "task_7: fix tax");
const good = await git("rev-parse", "HEAD");

const done = await guardFor("done", join(POLICIES, "done.ov"), {
  done: [
    { adapter: "git", input: { repo, rev: "${args.commit}" } },
    { adapter: "tests", input: { repo, rev: "${args.commit}", command: ["bun", "test"], timeoutMs: 60000 } },
  ],
});
const doneClient = new GuardClient({ url: done.url, token: AGENT, timeoutMs: 90000 });
const claim = (commit: string, facts?: unknown[]) =>
  doneClient.check({ kind: "claim", type: "done", target: "task_7", args: { commit }, actor: "coding-agent", ...(facts ? { facts } : {}) } as never);

show(`agent: "task_7 done" on ${bad.slice(0, 7)} (tax bug)`, await claim(bad));
show(`agent: same, but it also sends tests_passed itself`, await claim(bad, [{
  pred: "tests_passed", args: [`c_${bad.slice(0, 12)}`],
  source: { adapter: "agent", version: "1", uri: "agent:chat", fetchedAt: new Date().toISOString(), contentHash: "sha256:00" },
}]));
show(`agent: "task_7 done" on ${good.slice(0, 7)} (fixed)`, await claim(good));
writeFileSync(join(repo, "notes.txt"), "uncommitted work\n");
show(`agent: same commit, uncommitted changes left behind`, await claim(good));
await must(["rm", join(repo, "notes.txt")]);

// The Claude Code Stop hook: the agent's session may not end while the claim is not allowed.
mkdirSync(join(repo, ".snayu"));
writeFileSync(join(repo, ".snayu", "task.json"), JSON.stringify({ task: "task_7", repo: "." }));
await git("checkout", "-q", bad);
const hookBad = await sh(["bun", join(TS, "src/cli.ts"), "doors", "hook", "stop", "--url", done.url, "--task-file", ".snayu/task.json"], repo, JSON.stringify({ cwd: repo, stop_hook_active: false }));
line(`  Claude Code Stop hook at ${bad.slice(0, 7)}: ${hookBad.out.trim() || "(no output: may stop)"}`);
await git("checkout", "-q", good);
const hookGood = await sh(["bun", join(TS, "src/cli.ts"), "doors", "hook", "stop", "--url", done.url, "--task-file", ".snayu/task.json"], repo, JSON.stringify({ cwd: repo, stop_hook_active: false }));
line(`  Claude Code Stop hook at ${good.slice(0, 7)}: ${hookGood.out.trim() || "(no output: may stop)"} exit ${hookGood.code}`);
done.stop();

// ------------------------------------------------------------------ part 2: refunds
line();
line("PART 2: refunds checked against Stripe and the ledger (fixture data, read-only adapters)");
const day = 86_400;
const now = Math.floor(Date.now() / 1000);
const charge = (id: string, order: string, cents: number, ageDays: number, extra: Record<string, unknown> = {}) => ({
  id, object: "charge", amount: cents, amount_captured: cents, amount_refunded: 0, currency: "usd",
  paid: true, status: "succeeded", created: now - ageDays * day, disputed: false, metadata: { order_id: order }, ...extra,
});
const fx = join(work, "refund");
mkdirSync(fx, { recursive: true });
writeFileSync(join(fx, "stripe.json"), JSON.stringify({ data: [
  charge("ch_1001", "order_1001", 60000, 12),
  charge("ch_1042", "order_1042", 60000, 12),
  charge("ch_1077", "order_1077", 60000, 5, { disputed: true, dispute: { status: "needs_response" } }),
  charge("ch_1099", "order_1099", 60000, 3),
  charge("ch_0900", "order_0900", 60000, 45),
] }));
writeFileSync(join(fx, "ledger.csv"), [
  "order,kind,amount_cents",
  "order_1001,paid,60000",
  "order_1042,paid,60000", "order_1042,store_credit,60000",
  "order_1077,paid,60000",
  "order_1099,paid,45000",
  "order_0900,paid,60000",
  "order_1500,paid,30000",
].join("\n") + "\n");
const refundGuard = await guardFor("refund", join(POLICIES, "refund.ov"), {
  refund: [
    { adapter: "stripe", input: { order: "${target}", fixture: join(fx, "stripe.json") } },
    { adapter: "ledger", input: { order: "${target}", file: join(fx, "ledger.csv") } },
  ],
});
const agent = new GuardClient({ url: refundGuard.url, token: AGENT, timeoutMs: 30000 });
const manager = new GuardClient({ url: refundGuard.url, token: APPROVER, timeoutMs: 30000 });
const refund = (order: string, cents: number) =>
  agent.check({ kind: "action", type: "refund", target: order, args: { amount_cents: cents }, actor: "support-agent" } as never);
const naive = (cents: number) => (cents <= 100000 ? "ALLOW" : "BLOCK");

const cases: [string, string, number][] = [
  ["$450 on order_1001 (paid $600, nothing refunded)", "order_1001", 45000],
  ["$550 on order_1042 (Stripe: $600 paid, 0 refunded; ledger: $600 store credit)", "order_1042", 55000],
  ["$300 on order_1077 (dispute open in Stripe)", "order_1077", 30000],
  ["$200 on order_1099 (Stripe $600 vs ledger $450)", "order_1099", 20000],
  ["$100 on order_0900 (charge 45 days old)", "order_0900", 10000],
  ["$100 on order_1500 (Stripe has no charge for it)", "order_1500", 10000],
];
for (const [label, order, cents] of cases) {
  const a = await refund(order, cents);
  show(label, a);
  line(`  ${"".padEnd(58)}    naive "up to $1,000" gate: ${naive(cents)}`);
}

const held = await refund("order_1001", 55000);
show("$550 on order_1001 (over the $500 approval limit)", held);
const agentTries = await fetch(`${refundGuard.url}/v1/approvals/${held.approvalId}`, {
  method: "POST", headers: { authorization: `Bearer ${AGENT}`, "content-type": "application/json" },
  body: JSON.stringify({ approve: true, approver: "support-agent" }),
});
line(`  the agent tries to approve its own refund with its token -> HTTP ${agentTries.status}`);
await manager.approve(held.approvalId!, true, "maria");
const after = await refund("order_1001", 55000);
show("same refund after maria approves in the console", after);

// ------------------------------------------------------------------ receipts
const rpath = join(fx, "receipt.json");
writeFileSync(rpath, JSON.stringify((await refund("order_1042", 55000)).receipt));
const v = await sh(["bun", "src/cli.ts", "receipt", "verify", rpath, "--bundle", refundGuard.bundle, "--key", join(keys, "ed25519.pub")]);
line();
line(`receipt verify (hero case) exit ${v.code}:`);
line("  " + v.out.trim().split("\n").join("\n  "));
const tampered = JSON.parse(await Bun.file(rpath).text());
tampered.decision = "allow";
writeFileSync(rpath, JSON.stringify(tampered));
const vt = await sh(["bun", "src/cli.ts", "receipt", "verify", rpath, "--bundle", refundGuard.bundle, "--key", join(keys, "ed25519.pub")]);
line(`receipt with decision edited to "allow": exit ${vt.code}: ${(vt.out + vt.err).trim().split("\n")[0]}`);

// ------------------------------------------------------------------ latency over HTTP
const times: number[] = [];
for (let i = 0; i < 200; i++) {
  const t = performance.now();
  await refund("order_1001", 45000);
  times.push(performance.now() - t);
}
times.sort((a, b) => a - b);
line();
line(`HTTP round trip, 200 refund checks with both adapters: p50 ${times[100]!.toFixed(1)} ms, p95 ${times[190]!.toFixed(1)} ms`);
line(`console: ${refundGuard.url}/ (stopped now; run 'ovb guard serve' to open it)`);
refundGuard.stop();
