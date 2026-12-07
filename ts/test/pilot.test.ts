/**
 * The pilot features (CONTRACT section 3): shadow mode per route, overrides, and the pilot
 * report. The refund policy is compiled with the Python front end once, in beforeAll.
 */

import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Bundle, compilePolicy, makeBundle, TS_DIR } from "../src/guard/bundle.ts";
import { decide, type DecideContext } from "../src/guard/decide.ts";
import { type GuardRequest, parseRequest } from "../src/guard/derive.ts";
import { Guard } from "../src/guard/guard.ts";
import { sinceTime } from "../src/guard/cli.ts";
import { generateKeys, type KeyPair } from "../src/guard/keys.ts";
import { buildReport, formatReport, percentile, type ReportDecisionRow } from "../src/guard/report.ts";
import { statement, verifyReceipt } from "../src/guard/receipt.ts";
import { serve } from "../src/guard/server.ts";
import { Store } from "../src/guard/store.ts";
import { FIXTURES, fakeRegistry } from "./fixtures/guard/fakes.ts";

const POLICIES = join(TS_DIR, "..", "drafts", "policies", "guard");
const tmp = mkdtempSync(join(tmpdir(), "guard-pilot-"));
let signer: KeyPair;
let guardKey: KeyPair;
let bundle: Bundle;

const ADAPTERS = {
  refund: [
    { adapter: "stripe", input: { order: "${target}", fixture: join(FIXTURES, "stripe.json") } },
    { adapter: "ledger", input: { order: "${target}", file: join(FIXTURES, "ledger.json") } },
  ],
};

beforeAll(async () => {
  const program = await compilePolicy(join(POLICIES, "refund.ov"));
  signer = (await generateKeys()).pair;
  guardKey = (await generateKeys()).pair;
  bundle = await makeBundle(program, { name: "refund", version: "0.1.0" }, signer);
}, 60_000);

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const ctx = (extra: Partial<DecideContext> = {}): DecideContext => ({ bundle, trust: { trustedKeys: [signer.publicKey] }, adapters: ADAPTERS, registry: fakeRegistry(), timeoutMs: 2000, key: guardKey, ...extra });
const refund = (order: string, cents: number): GuardRequest => parseRequest({ kind: "action", type: "refund", target: order, args: { amount_cents: cents }, actor: "finance-agent-3" });

/** A Guard with its own folder, config and fake adapters. */
async function openGuard(name: string, extra: Record<string, unknown> = {}): Promise<Guard> {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "bundle.json"), JSON.stringify(bundle));
  writeFileSync(join(dir, "guard.config.json"), JSON.stringify({ bundle: "bundle.json", trustedKeys: [signer.publicKey], keyDir: "keys", db: "guard.db", timeoutMs: 2000, adapters: ADAPTERS, ...extra }));
  return Guard.open(join(dir, "guard.config.json"), { registry: fakeRegistry() });
}

describe("shadow mode", () => {
  test("a block in shadow: the agent gets allow plus shadow; the receipt says shadow and block, and verifies", async () => {
    const d = await decide(ctx({ mode: "shadow" }), refund("order_1042", 55000));
    expect(d.decision).toBe("allow");
    expect(d.mode).toBe("shadow");
    expect(d.wouldBe).toBe("block");
    expect(d.shadow).toEqual({ decision: "block", reasons: ["over_refundable", "store_credit_already_issued"], missing: [] });
    expect(d.reasons).toEqual([]);
    const r = d.receipt!;
    expect(r.mode).toBe("shadow");
    expect(r.decision).toBe("block");
    expect(r.validUntil).toBeNull();
    const v = await verifyReceipt(r, bundle, guardKey.publicKey);
    expect(v.problems).toEqual([]);
    expect(v.decision).toBe("block");
    expect(v.statement).toBe(statement(r));
    expect(v.statement).toContain("shadow mode: Guard told the agent allow and did not enforce this decision");
  });

  test("a hold for approval in shadow requests no approval", async () => {
    const d = await decide(ctx({ mode: "shadow" }), refund("order_1001", 55000));
    expect(d.decision).toBe("allow");
    expect(d.shadow?.decision).toBe("hold");
    expect(d.shadow?.reasons).toEqual(["over_approval_limit"]);
    expect(d.approvalId).toBeUndefined();
    expect(d.receipt!.approvalId).toMatch(/^apr_/);
  });

  test("a real allow in shadow keeps its receipt's validity window", async () => {
    const d = await decide(ctx({ mode: "shadow" }), refund("order_1001", 45000));
    expect(d.decision).toBe("allow");
    expect(d.wouldBe).toBe("allow");
    expect(d.receipt!.validUntil).not.toBeNull();
  });

  test("a fail-closed hold (invalid bundle) is recorded as the real decision in shadow too", async () => {
    const bad = structuredClone(bundle);
    bad.signature = (bad.signature[0] === "A" ? "B" : "A") + bad.signature.slice(1);
    const d = await decide(ctx({ bundle: bad, mode: "shadow" }), refund("order_1001", 100));
    expect(d.decision).toBe("allow");
    expect(d.wouldBe).toBe("hold");
    expect(d.shadow!.reasons[0]).toContain("bad bundle signature");
    expect(d.receipt).toBeNull();
  });

  test("enforce receipts carry no mode (old receipts stay valid); mode cannot be added or removed", async () => {
    const e = (await decide(ctx(), refund("order_1042", 55000))).receipt!;
    expect("mode" in e).toBe(false);
    expect((await verifyReceipt(e, bundle, guardKey.publicKey)).ok).toBe(true);
    const s = (await decide(ctx({ mode: "shadow" }), refund("order_1042", 55000))).receipt!;
    const { mode: _m, ...stripped } = s;
    expect((await verifyReceipt(stripped, bundle, guardKey.publicKey)).problems).toContain("bad receipt signature");
    const enforced = { ...e, mode: "enforce" };
    const r = await verifyReceipt(enforced, bundle, guardKey.publicKey);
    expect(r.ok).toBe(false);
    expect(r.problems).toContain('unknown receipt mode "enforce"');
  });

  test("a store made before modes gains the columns and reads its old rows as enforce", () => {
    const path = join(tmp, "old.db");
    const db = new Database(path, { create: true });
    db.exec(`CREATE TABLE decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, action TEXT NOT NULL, kind TEXT NOT NULL,
      type TEXT NOT NULL, target TEXT NOT NULL, actor TEXT NOT NULL, decision TEXT NOT NULL,
      reasons TEXT NOT NULL, missing TEXT NOT NULL, approval_id TEXT, receipt_id TEXT, ms REAL NOT NULL);
      INSERT INTO decisions (at, action, kind, type, target, actor, decision, reasons, missing, ms) VALUES ('2026-12-01T00:00:00.000Z', 'a_1', 'action', 'refund', 'o', 'x', 'block', '["r"]', '[]', 3);`);
    db.close();
    const store = new Store(path);
    const [row] = store.decisions();
    expect(row).toMatchObject({ decision: "block", mode: "enforce", wouldBe: "block", reasons: ["r"] });
    store.close();
  });

  describe("over HTTP with routes in the config", () => {
    const TOKEN = "agent-token-shadow-0123";
    const APPROVER = "approver-token-shadow-0123";
    let guard: Guard;
    let server: ReturnType<typeof serve>;
    const call = (path: string, init: RequestInit = {}, token = TOKEN) => fetch(`http://127.0.0.1:${server.port}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
    beforeAll(async () => {
      guard = await openGuard("shadow-http", { routes: { refund: "shadow" } });
      server = serve(guard, { agent: TOKEN, approver: APPROVER }, 0);
    });
    afterAll(() => {
      server.stop(true);
      guard.close();
    });

    test("the agent is told allow with shadow; the log records the mode and the real decision", async () => {
      const r = await (await call("/v1/check", { method: "POST", body: JSON.stringify({ kind: "action", type: "refund", target: "order_1042", args: { amount_cents: 55000 } }) })).json();
      expect(r.decision).toBe("allow");
      expect(r.mode).toBe("shadow");
      expect(r.shadow).toEqual({ decision: "block", reasons: ["over_refundable", "store_credit_already_issued"], missing: [] });
      expect(r.wouldBe).toBeUndefined();
      const [row] = (await (await call("/v1/decisions?limit=1")).json()).decisions;
      expect(row).toMatchObject({ decision: "allow", mode: "shadow", wouldBe: "block", reasons: ["over_refundable", "store_credit_already_issued"] });
      expect((await (await call(`/v1/receipts/${r.receipt.id}`)).json()).mode).toBe("shadow");
    });

    test("a type with no route is enforced", async () => {
      const r = await (await call("/v1/check", { method: "POST", body: JSON.stringify({ kind: "claim", type: "done", target: "task_1", args: {} }) })).json();
      expect(r.mode).toBe("enforce");
      expect(r.decision).not.toBe("allow");
    });

    test("the console shows the mode", async () => {
      const html = await (await fetch(`http://127.0.0.1:${server.port}/`)).text();
      expect(html).toContain("<th>mode</th>");
      expect(html).toContain("shadow: would ");
    });
  });

  test("a bad routes entry is refused at load", async () => {
    await expect(openGuard("bad-routes", { routes: { refund: "off" } })).rejects.toThrow('must be "shadow" or "enforce"');
  });
});

describe("overrides", () => {
  const TOKEN = "agent-token-override-0123";
  const APPROVER = "approver-token-override-0123";
  let guard: Guard;
  let server: ReturnType<typeof serve>;
  const call = (path: string, init: RequestInit = {}, token = TOKEN) => fetch(`http://127.0.0.1:${server.port}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
  const check = async (order: string, cents: number) => {
    await call("/v1/check", { method: "POST", body: JSON.stringify({ kind: "action", type: "refund", target: order, args: { amount_cents: cents } }) });
    return (await (await call("/v1/decisions?limit=1")).json()).decisions[0];
  };
  const override = (id: number, body: unknown, token = APPROVER) => call(`/v1/decisions/${id}/override`, { method: "POST", body: JSON.stringify(body) }, token);
  beforeAll(async () => {
    guard = await openGuard("override-http", { routes: { tool_bash: "shadow" } });
    server = serve(guard, { agent: TOKEN, approver: APPROVER }, 0);
  });
  afterAll(() => {
    server.stop(true);
    guard.close();
  });

  test("only the approver token may override; it is stored once and shown with the decision", async () => {
    const d = await check("order_1042", 55000);
    expect(d.decision).toBe("block");
    expect(d.override).toBeNull();
    const self = await override(d.id, { reason: "agent says fine", by: "finance-agent-3" }, TOKEN);
    expect(self.status).toBe(403);
    const ok = await override(d.id, { reason: "the store credit was reversed last week", by: "maria" });
    expect(ok.status).toBe(200);
    expect((await ok.json()).decision.override).toMatchObject({ reason: "the store credit was reversed last week", by: "maria" });
    const again = await override(d.id, { reason: "twice", by: "omar" });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe("already overridden");
    const row = (await (await call("/v1/decisions?limit=5")).json()).decisions.find((x: { id: number }) => x.id === d.id);
    expect(row.override.by).toBe("maria");
  });

  test("an allow cannot be overridden; unknown decisions 404; bad bodies 400", async () => {
    const a = await check("order_1001", 100);
    expect(a.decision).toBe("allow");
    expect((await override(a.id, { reason: "x", by: "maria" })).status).toBe(409);
    expect((await override(999999, { reason: "x", by: "maria" })).status).toBe(404);
    expect((await override(a.id, { reason: "", by: "maria" })).status).toBe(400);
    expect((await override(a.id, { reason: "x", by: "not a name!" })).status).toBe(400);
    expect((await override(a.id, { reason: "x".repeat(1001), by: "maria" })).status).toBe(400);
    expect((await call(`/v1/decisions/${a.id}/override`, {}, APPROVER)).status).toBe(405);
  });

  test("a shadow would-block can be overridden; a hold too", async () => {
    await call("/v1/check", { method: "POST", body: JSON.stringify({ kind: "action", type: "tool_bash", target: "rm", args: {} }) });
    const s = (await (await call("/v1/decisions?limit=1")).json()).decisions[0];
    expect(s).toMatchObject({ decision: "allow", mode: "shadow" });
    expect(["block", "hold"]).toContain(s.wouldBe);
    expect((await override(s.id, { reason: "rm in a temp dir is fine", by: "maria" })).status).toBe(200);
    const h = await check("order_1001", 55000);
    expect(h.decision).toBe("hold");
    expect((await override(h.id, { reason: "below our real limit", by: "maria" })).status).toBe(200);
  });

  test("the console offers Mark wrong", async () => {
    expect(await (await fetch(`http://127.0.0.1:${server.port}/`)).text()).toContain("Mark wrong");
  });
});

describe("pilot report", () => {
  let next = 0;
  const overridden: number[] = [];
  const d = (at: string, extra: Partial<ReportDecisionRow> & { overridden?: boolean } = {}): ReportDecisionRow => {
    const { overridden: o, ...rest } = extra;
    const id = ++next;
    if (o) overridden.push(id);
    return { id, at, action: "a_1", kind: "action", type: "refund", mode: "enforce", decision: "allow", wouldBe: "allow", ms: 1, ...rest };
  };

  test("buildReport counts per route and mode, overrides, holds resolved, latency and approval wait", () => {
    const decisions = [
        d("2026-11-30T23:59:59Z", { ms: 999 }), // before the window
        d("2026-12-01T00:00:00Z", { ms: 10 }),
        d("2026-12-01T01:00:00Z", { decision: "block", wouldBe: "block", overridden: true, ms: 20 }),
        d("2026-12-01T02:00:00Z", { action: "a_2", decision: "hold", wouldBe: "hold", ms: 30 }), // resolved by its approval
        d("2026-12-01T03:00:00Z", { action: "a_3", decision: "hold", wouldBe: "hold", ms: 40 }), // resolved by a later allow
        d("2026-12-01T04:00:00Z", { action: "a_3", ms: 50 }),
        d("2026-12-01T05:00:00Z", { action: "a_4", decision: "hold", wouldBe: "hold", ms: 60 }), // never resolved
        d("2026-12-02T00:00:00Z", { type: "tool_bash", mode: "shadow", wouldBe: "block", ms: 5 }),
        d("2026-12-02T00:00:01Z", { action: "s_1", type: "tool_bash", mode: "shadow", wouldBe: "hold", overridden: true, ms: 6 }),
        d("2026-12-02T00:00:02Z", { type: "tool_bash", mode: "shadow", ms: 7 }),
        d("2026-12-03T00:00:00Z", { type: "done", kind: "claim", decision: "block", wouldBe: "block", ms: 3000 }),
        d("2026-12-08T00:00:00Z", { action: "s_1", ms: 999 }), // at the end: outside, though it resolves s_1
      ];
    const r = buildReport({
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-08T00:00:00Z",
      generatedAt: "2026-12-08T00:00:01Z",
      decisions,
      overrides: [...overridden.map((decisionId) => ({ decisionId })), { decisionId: overridden[0]! }, { decisionId: 999 }],
      approvals: [
        { action: "a_2", state: "approved", createdAt: "2026-12-01T02:00:00Z", decidedAt: "2026-12-01T02:05:00Z" },
        { action: "a_4", state: "pending", createdAt: "2026-12-01T05:00:00Z", decidedAt: null },
        { action: "a_5", state: "denied", createdAt: "2026-12-01T06:00:00Z", decidedAt: "2026-12-01T06:01:00Z" },
      ],
    });
    expect(r.v).toBe(1);
    expect(r.from).toBe("2026-12-01T00:00:00.000Z");
    expect(r.generatedAt).toBe("2026-12-08T00:00:01Z");
    expect(r.rows.map((x) => `${x.kind}/${x.type}/${x.mode}`)).toEqual(["claim/done/enforce", "action/refund/enforce", "action/tool_bash/shadow"]);
    const refund = r.rows.find((x) => x.type === "refund")!;
    expect(refund).toMatchObject({ decisions: 6, allow: 2, block: 1, hold: 3, wouldBlock: 0, wouldHold: 0, overrides: 1, holds: 3, holdsResolved: 2 });
    expect(refund.falseBlockRate).toBeCloseTo(1 / 6);
    const shadow = r.rows.find((x) => x.mode === "shadow")!;
    expect(shadow).toMatchObject({ decisions: 3, allow: 1, block: 0, hold: 0, wouldBlock: 1, wouldHold: 1, overrides: 1, holds: 1, holdsResolved: 1 });
    expect(r.totals).toEqual({ decisions: 10, allow: 3, block: 2, hold: 3, wouldBlock: 1, wouldHold: 1, overrides: 2, falseBlockRate: 0.2, holds: 4, holdsResolved: 3 });
    expect(r.latency.action).toEqual({ n: 9, p50: 20, p95: 60 });
    expect(r.latency.claim).toEqual({ n: 1, p50: 3000, p95: 3000 });
    expect(r.approvalWait).toEqual({ n: 2, p50: 60_000, p95: 300_000 });
    expect(r.receipts).toBeNull();
    const text = formatReport(r);
    expect(text).toContain("tool_bash");
    expect(text).toContain("16.7%");
    expect(text).toContain("counted by Snayu Cloud only");
  });

  test("holds resolved: same counts as the per-hold scan on a generated set, and 200k rows sharing one action run in seconds", () => {
    let seed = 42;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    const base = Date.parse("2026-12-01T00:00:00Z");
    const gen = (n: number, actions: number): ReportDecisionRow[] =>
      Array.from({ length: n }, (_, i) => {
        const w = ["allow", "hold", "block"][rnd(3)]!;
        const at = rnd(500) === 0 ? "not a date" : new Date(base + rnd(10 * 86_400_000)).toISOString();
        return { id: i, at, action: `a_${rnd(actions)}`, kind: "action", type: ["refund", "deploy"][rnd(2)]!, mode: rnd(2) ? "shadow" : "enforce", decision: w, wouldBe: w, ms: rnd(100) };
      });
    const input = (decisions: ReportDecisionRow[]) => ({
      from: "2026-12-02T00:00:00Z",
      to: "2026-12-09T00:00:00Z",
      generatedAt: "2026-12-09T00:00:00Z",
      decisions,
      overrides: decisions.filter((x) => Number(x.id) % 97 === 0).map((x) => ({ decisionId: x.id })),
      approvals: [{ action: "a_1", state: "approved", createdAt: "2026-12-03T00:00:00Z", decidedAt: "2026-12-03T00:01:00Z" }],
    });

    // Reference: the definition, scanned per hold (quadratic, so on a smaller set).
    const decisions = gen(30_000, 300);
    const r = buildReport(input(decisions));
    const from = Date.parse("2026-12-02T00:00:00Z");
    const to = Date.parse("2026-12-09T00:00:00Z");
    const want = new Map<string, number>();
    for (const x of decisions) {
      const t = Date.parse(x.at);
      if (x.wouldBe !== "hold" || !(t >= from && t < to)) continue;
      const ok = x.action === "a_1" || decisions.some((y) => y.wouldBe === "allow" && y.action === x.action && Date.parse(y.at) > t);
      if (ok) want.set(`${x.type}/${x.mode}`, (want.get(`${x.type}/${x.mode}`) ?? 0) + 1);
    }
    expect(Object.fromEntries(r.rows.map((x) => [`${x.type}/${x.mode}`, x.holdsResolved]))).toEqual(Object.fromEntries([...want].sort()));
    expect(r.totals.holdsResolved).toBe([...want.values()].reduce((a, b) => a + b, 0));
    expect(r.totals.holdsResolved).toBeGreaterThan(0);
    expect(r.totals.holdsResolved).toBeLessThan(r.totals.holds);

    // The slow case before: one action, every allow earlier than every hold (each hold scanned
    // all allows; about 2 minutes for 200k rows).
    const big = Array.from({ length: 200_000 }, (_, i): ReportDecisionRow => {
      const w = i < 100_000 ? "allow" : "hold";
      return { id: i, at: new Date(from + i * 1000).toISOString(), action: "a_9", kind: "action", type: "refund", mode: "enforce", decision: w, wouldBe: w, ms: 1 };
    });
    const t0 = performance.now();
    const rb = buildReport(input(big));
    const took = performance.now() - t0;
    expect(rb.totals).toMatchObject({ decisions: 200_000, allow: 100_000, holds: 100_000, holdsResolved: 0 });
    expect(took).toBeLessThan(3000);
  });

  test("percentile is nearest-rank", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([5], 0.95)).toBe(5);
    expect(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 0.95)).toBe(95);
    expect(percentile([3, 1, 2], 0.5)).toBe(2);
  });

  test("sinceTime reads 7d, 24h, 30m and ISO times", () => {
    const now = new Date("2026-12-08T00:00:00Z");
    expect(sinceTime("7d", now)?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(sinceTime("24h", now)?.toISOString()).toBe("2026-12-07T00:00:00.000Z");
    expect(sinceTime("30m", now)?.toISOString()).toBe("2026-12-07T23:30:00.000Z");
    expect(sinceTime("2026-12-05T00:00:00Z", now)?.toISOString()).toBe("2026-12-05T00:00:00.000Z");
    expect(sinceTime("last week", now)).toBeNull();
  });

  test("ovb guard report reads Guard's store, as text and as JSON", async () => {
    const guard = await openGuard("report", { routes: { tool_bash: "shadow" } });
    const ask = (body: object) => guard.check({ kind: "action", actor: "agent", ...body });
    const blocked = await ask({ type: "refund", target: "order_1042", args: { amount_cents: 55000 } });
    expect(blocked.decision).toBe("block");
    await ask({ type: "refund", target: "order_1001", args: { amount_cents: 100 } });
    const held = await ask({ type: "refund", target: "order_1001", args: { amount_cents: 55000 } });
    expect(held.decision).toBe("hold");
    guard.store.decideApproval(held.approvalId!, true, "maria");
    expect((await ask({ type: "refund", target: "order_1001", args: { amount_cents: 55000 } })).decision).toBe("allow");
    await ask({ type: "tool_bash", target: "ls", args: {} });
    const row = guard.store.decisions(10).find((x) => x.wouldBe === "block")!;
    expect(guard.store.addOverride(row.id, "credit reversed", "maria").changed).toBe(true);
    const config = guard.config.path;
    guard.close();
    const cli = join(TS_DIR, "src", "cli.ts");
    const j = Bun.spawnSync(["bun", cli, "guard", "report", "--config", config, "--since", "1h", "--json"]);
    expect(j.exitCode).toBe(0);
    const r = JSON.parse(j.stdout.toString());
    const refund = r.rows.find((x: { type: string }) => x.type === "refund");
    expect(refund).toMatchObject({ kind: "action", mode: "enforce", decisions: 4, allow: 2, block: 1, hold: 1, overrides: 1, holds: 1, holdsResolved: 1 });
    expect(refund.falseBlockRate).toBe(0.25);
    expect(r.rows.find((x: { type: string }) => x.type === "tool_bash")).toMatchObject({ mode: "shadow", decisions: 1 });
    expect(r.latency.action.n).toBe(5);
    expect(r.approvalWait.n).toBe(1);
    expect(r.receipts).toBeNull();
    expect(Object.keys(r).sort()).toEqual(["approvalWait", "from", "generatedAt", "latency", "receipts", "rows", "to", "totals", "v"]);
    const t = Bun.spawnSync(["bun", cli, "guard", "report", "--config", config]);
    expect(t.exitCode).toBe(0);
    expect(t.stdout.toString()).toContain("Snayu Guard pilot report");
    expect(t.stdout.toString()).toContain("25.0%");
    expect(Bun.spawnSync(["bun", cli, "guard", "report", "--config", config, "--since", "soon"]).exitCode).toBe(2);
  }, 30_000);
});
