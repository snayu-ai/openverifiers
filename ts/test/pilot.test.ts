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
import { generateKeys, type KeyPair } from "../src/guard/keys.ts";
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
