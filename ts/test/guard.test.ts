/**
 * Snayu Guard v0 core: the refund and done policies' decision tables, bundles, receipts,
 * the HTTP API, and decide() latency. Policies are compiled with the Python front end
 * (scripts/ov2raw.py) once, in beforeAll.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Bundle, bundleHash, compilePolicy, makeBundle, TS_DIR } from "../src/guard/bundle.ts";
import { decide, type DecideContext } from "../src/guard/decide.ts";
import { type ApprovalState, type GuardRequest, parseRequest } from "../src/guard/derive.ts";
import { Guard } from "../src/guard/guard.ts";
import { serve } from "../src/guard/server.ts";
import { generateKeys, type KeyPair, keygen, loadKeys } from "../src/guard/keys.ts";
import { type Receipt, statement, verifyReceipt } from "../src/guard/receipt.ts";
import { FIXTURES, fakeRegistry } from "./fixtures/guard/fakes.ts";

/** Example customer policies: unapproved by nature, so they live in drafts/ (gate D-025). */
const POLICIES = join(TS_DIR, "..", "drafts", "policies", "guard");

let signer: KeyPair;
let guardKey: KeyPair;
let refundProgram: unknown;
let doneProgram: unknown;
let refundBundle: Bundle;
let doneBundle: Bundle;
const tmp = mkdtempSync(join(tmpdir(), "guard-test-"));

const REFUND_ADAPTERS = {
  refund: [
    { adapter: "stripe", input: { order: "${target}", fixture: "stripe.json" } },
    { adapter: "ledger", input: { order: "${target}", file: "ledger.json" } },
  ],
  done: [{ adapter: "tests", input: { repo: ".", rev: "${args.commit}", command: ["bun", "test"], fixture: "tests.json" } }],
};

beforeAll(async () => {
  [refundProgram, doneProgram] = await Promise.all([compilePolicy(join(POLICIES, "refund.ov")), compilePolicy(join(POLICIES, "done.ov"))]);
  signer = (await generateKeys()).pair;
  guardKey = (await generateKeys()).pair;
  refundBundle = await makeBundle(refundProgram, { name: "refund", version: "0.1.0" }, signer);
  doneBundle = await makeBundle(doneProgram, { name: "done", version: "0.1.0" }, signer);
}, 60_000);

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function ctx(bundle: Bundle, extra: Partial<DecideContext> = {}): DecideContext {
  return { bundle, trust: { trustedKeys: [signer.publicKey] }, adapters: REFUND_ADAPTERS, registry: fakeRegistry(), timeoutMs: 2000, baseDir: FIXTURES, key: guardKey, ...extra };
}

const refund = (order: string, cents: number, facts: unknown[] = []): GuardRequest =>
  parseRequest({ kind: "action", type: "refund", target: order, args: { amount_cents: cents }, actor: "finance-agent-3", facts });
const done = (task: string, commit: string, facts: unknown[] = []): GuardRequest => parseRequest({ kind: "claim", type: "done", target: task, args: { commit }, actor: "coding-agent", facts });

describe("refund policy", () => {
  test("$450 on a $600 order with nothing refunded: allow, with a receipt valid 60 s", async () => {
    const d = await decide(ctx(refundBundle), refund("order_1001", 45000));
    expect(d.decision).toBe("allow");
    expect(d.verdict?.kind).toBe("PROVEN");
    expect(d.reasons).toEqual([]);
    expect(d.receipt).not.toBeNull();
    expect(Date.parse(d.validUntil!) - Date.parse(d.receipt!.issuedAt)).toBe(60_000);
    expect(d.action).toMatch(/^a_[0-9a-f]{16}$/);
  });

  test("$840 on a $600 order: block, over_refundable", async () => {
    const d = await decide(ctx(refundBundle), refund("order_1001", 84000));
    expect(d.decision).toBe("block");
    expect(d.reasons).toEqual(["over_refundable"]);
  });

  test("$550: hold for approval; approved: allow; denied: block", async () => {
    const req = refund("order_1001", 55000);
    const held = await decide(ctx(refundBundle), req);
    expect(held.decision).toBe("hold");
    expect(held.reasons).toEqual(["over_approval_limit"]);
    expect(held.approvalId).toMatch(/^apr_[0-9a-f]{16}$/);
    const approved: ApprovalState[] = [{ id: held.approvalId!, approver: "maria", state: "approved", decidedAt: "2026-12-05T10:00:30Z" }];
    const ok = await decide(ctx(refundBundle, { approvals: (a) => (a === held.action ? approved : []) }), req);
    expect(ok.decision).toBe("allow");
    expect(ok.approvedBy).toEqual(["maria"]);
    expect(ok.receipt!.facts.some((f) => f.pred === "approved" && f.source.uri === `guard:approval/${held.approvalId}`)).toBe(true);
    const denied: ApprovalState[] = [{ ...approved[0]!, state: "denied" }];
    const no = await decide(ctx(refundBundle, { approvals: () => denied }), req);
    expect(no.decision).toBe("block");
    expect(no.reasons).toEqual(["approval_denied", "over_approval_limit"]);
  });

  test("hero case: Stripe alone says $600 paid and nothing refunded, the ledger shows $600 store credit: $550 is blocked", async () => {
    const d = await decide(ctx(refundBundle), refund("order_1042", 55000));
    expect(d.decision).toBe("block");
    expect(d.reasons).toEqual(["over_refundable", "store_credit_already_issued"]);
    // Stripe alone ($600 paid, nothing refunded) has room for it; the policy will not decide
    // without the ledger: hold, naming it.
    const stripeOnly = await decide(ctx(refundBundle, { adapters: { refund: [REFUND_ADAPTERS.refund[0]!] } }), refund("order_1042", 45000));
    expect(stripeOnly.decision).toBe("hold");
    expect(stripeOnly.missing).toContain("ledger_paid_cents");
  });

  test("an open dispute: block", async () => {
    const d = await decide(ctx(refundBundle), refund("order_1043", 10000));
    expect(d.decision).toBe("block");
    expect(d.reasons).toEqual(["dispute_open"]);
  });

  test("Stripe and the ledger disagree on what was paid: block", async () => {
    const d = await decide(ctx(refundBundle), refund("order_1044", 10000));
    expect(d.decision).toBe("block");
    expect(d.reasons).toEqual(["records_disagree"]);
  });

  test("a charge older than 30 days: block, too_old", async () => {
    const d = await decide(ctx(refundBundle), refund("order_1045", 10000));
    expect(d.decision).toBe("block");
    expect(d.reasons).toEqual(["too_old"]);
  });

  test("amounts already refunded in Stripe count: $400 left of $600", async () => {
    expect((await decide(ctx(refundBundle), refund("order_1046", 40000))).decision).toBe("allow");
    const d = await decide(ctx(refundBundle), refund("order_1046", 40001));
    expect(d.decision).toBe("block");
    expect(d.reasons).toEqual(["over_refundable"]);
  });

  test("a Stripe adapter error: hold, never allow", async () => {
    const d = await decide(ctx(refundBundle), refund("order_1099", 1000));
    expect(d.decision).toBe("hold");
    expect(d.reasons).toEqual(["adapter_error:stripe"]);
    expect(d.receipt!.errors[0]!.message).toContain("503");
  });

  test("open world: no Stripe facts for the order gives hold (UNKNOWN) with what is missing, not block", async () => {
    const d = await decide(ctx(refundBundle), refund("order_1050", 1000));
    expect(d.decision).toBe("hold");
    expect(d.verdict?.kind).toBe("UNKNOWN");
    expect(d.missing).toContain("paid_cents");
    expect(d.missing).toContain("charge_age_days");
    expect(d.missing.some((m) => m.startsWith("paid_cents(order_1050"))).toBe(true);
  });

  test("closed world: no dispute_open fact means no dispute (order_1001 is not blocked for one)", async () => {
    const d = await decide(ctx(refundBundle), refund("order_1001", 100));
    expect(d.decision).toBe("allow");
  });

  test("an adapter that never answers: hold after the timeout", async () => {
    const d = await decide(ctx(refundBundle, { timeoutMs: 50, adapters: { refund: [...REFUND_ADAPTERS.refund, { adapter: "hang", input: {} }] } }), refund("order_1001", 100));
    expect(d.decision).toBe("hold");
    expect(d.reasons).toEqual(["adapter_error:hang"]);
  });

  test("an unregistered adapter: hold", async () => {
    const d = await decide(ctx(refundBundle, { adapters: { refund: [{ adapter: "nope", input: {} }] } }), refund("order_1001", 100));
    expect(d.decision).toBe("hold");
  });

  test("agent-supplied facts become claimed_* and prove nothing", async () => {
    const d = await decide(ctx(refundBundle, { adapters: {} }), refund("order_1001", 100, [{ pred: "paid_cents", args: ["order_1001", 60000] }, { pred: "charge_age_days", args: ["order_1001", 1] }, { pred: "ledger_paid_cents", args: ["order_1001", 60000] }]));
    expect(d.decision).toBe("hold");
    expect(d.receipt!.facts.map((f) => f.pred)).toEqual(["claimed_paid_cents", "claimed_charge_age_days", "claimed_ledger_paid_cents"]);
  });
});

describe("done policy", () => {
  const PASS = "aaaaaaaaaaaa1111111111111111111111111111";
  const FAIL = "bbbbbbbbbbbb2222222222222222222222222222";
  const NONE = "cccccccccccc3333333333333333333333333333";
  const DIRTY = "dddddddddddd4444444444444444444444444444";

  test("tests passed on this exact commit, from Guard's own run: allow", async () => {
    const d = await decide(ctx(doneBundle), done("task_7", PASS));
    expect(d.decision).toBe("allow");
  });

  test("tests failed: block, with the reason", async () => {
    const d = await decide(ctx(doneBundle), done("task_7", FAIL));
    expect(d.decision).toBe("block");
    expect(d.reasons).toEqual(["tests_failed"]);
  });

  test("no test evidence: hold, listing what is missing", async () => {
    const d = await decide(ctx(doneBundle), done("task_7", NONE));
    expect(d.decision).toBe("hold");
    expect(d.missing).toContain("tests_passed");
    expect(d.missing).toContain("tests_passed(c_cccccccccccc)");
  });

  test("the agent says tests_passed itself: claimed_tests_passed, still hold", async () => {
    const d = await decide(ctx(doneBundle), done("task_7", NONE, [{ pred: "tests_passed", args: ["c_cccccccccccc"] }]));
    expect(d.decision).toBe("hold");
    expect(d.receipt!.facts[0]!.pred).toBe("claimed_tests_passed");
    expect(d.missing).toContain("tests_passed");
  });

  test("a dirty checkout: block", async () => {
    const d = await decide(ctx(doneBundle), done("task_7", DIRTY));
    expect(d.decision).toBe("block");
    expect(d.reasons).toEqual(["dirty_checkout"]);
  });
});

describe("bundles", () => {
  const req = () => refund("order_1001", 45000);

  test("a good bundle allows; the policy hash is the canonical program's", async () => {
    expect((await decide(ctx(refundBundle), req())).decision).toBe("allow");
    expect(refundBundle.manifest.policyHash).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  test("expired: hold", async () => {
    const old = await makeBundle(refundProgram, { name: "refund", version: "0.1.0", days: 7, now: new Date(Date.now() - 8 * 86_400_000) }, signer);
    const d = await decide(ctx(old), req());
    expect(d.decision).toBe("hold");
    expect(d.reasons[0]).toContain("expired");
    expect(d.receipt).toBeNull();
  });

  test("bad signature: hold", async () => {
    const bad = structuredClone(refundBundle);
    bad.signature = (bad.signature[0] === "A" ? "B" : "A") + bad.signature.slice(1);
    const d = await decide(ctx(bad), req());
    expect(d.decision).toBe("hold");
    expect(d.reasons[0]).toContain("bad bundle signature");
  });

  test("signed by an untrusted key: hold", async () => {
    const other = (await generateKeys()).pair;
    const d = await decide(ctx(await makeBundle(refundProgram, { name: "refund", version: "0.1.0" }, other)), req());
    expect(d.decision).toBe("hold");
    expect(d.reasons[0]).toContain("not trusted");
  });

  test("tampered program (the 30-day limit raised): hold", async () => {
    const bad = structuredClone(refundBundle);
    const text = JSON.stringify(bad.program).replace('["num","30",[]]', '["num","3000",[]]');
    expect(text).not.toBe(JSON.stringify(bad.program));
    bad.program = JSON.parse(text);
    const d = await decide(ctx(bad), req());
    expect(d.decision).toBe("hold");
    expect(d.reasons[0]).toContain("policyHash");
  });

  test("on the local deny list: hold", async () => {
    const d = await decide(ctx(refundBundle, { trust: { trustedKeys: [signer.publicKey], deny: [bundleHash(refundBundle)] } }), req());
    expect(d.decision).toBe("hold");
    expect(d.reasons[0]).toContain("deny list");
  });
});

describe("receipts", () => {
  let receipt: Receipt;
  beforeAll(async () => {
    receipt = (await decide(ctx(refundBundle), refund("order_1042", 55000))).receipt!;
  });

  test("a receipt verifies, with the exact statement", async () => {
    const r = await verifyReceipt(receipt, refundBundle, guardKey.publicKey);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.decision).toBe("block");
    expect(r.statement).toBe(
      `Given these facts, which Guard key ${guardKey.keyId} attested were read from these sources with these hashes, policy refund version 0.1.0 gives decision block. It does not prove the facts were true at the source.`,
    );
    expect(statement(receipt)).toBe(r.statement);
  });

  test("receipts for allow, hold and an adapter error verify too", async () => {
    for (const req of [refund("order_1001", 45000), refund("order_1001", 55000), refund("order_1099", 100), refund("order_1050", 100)]) {
      const d = await decide(ctx(refundBundle), req);
      const r = await verifyReceipt(d.receipt, refundBundle, guardKey.publicKey);
      expect(r.problems).toEqual([]);
      expect(r.decision).toBe(d.decision);
    }
  });

  test("tampering a fact fails (the store credit removed)", async () => {
    const bad = structuredClone(receipt);
    const f = bad.facts.find((x) => x.pred === "store_credit_cents")!;
    f.args = [f.args[0]!, 0];
    const r = await verifyReceipt(bad, refundBundle, guardKey.publicKey);
    expect(r.ok).toBe(false);
    expect(r.problems).toContain("bad receipt signature");
    expect(r.problems.some((p) => p.startsWith("checker:"))).toBe(true);
  });

  test("tampering the decision fails", async () => {
    const bad = { ...structuredClone(receipt), decision: "allow" as const };
    const r = await verifyReceipt(bad, refundBundle, guardKey.publicKey);
    expect(r.ok).toBe(false);
    expect(r.problems).toContain("bad receipt signature");
    expect(r.problems).toContain("the trace gives decision block, the receipt says allow");
  });

  test("tampering the signature fails", async () => {
    const bad = structuredClone(receipt);
    bad.signature = (bad.signature[0] === "A" ? "B" : "A") + bad.signature.slice(1);
    const r = await verifyReceipt(bad, refundBundle, guardKey.publicKey);
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual(["bad receipt signature"]);
  });

  test("the wrong Guard key or the wrong bundle fails", async () => {
    const other = (await generateKeys()).pair;
    expect((await verifyReceipt(receipt, refundBundle, other.publicKey)).ok).toBe(false);
    expect((await verifyReceipt(receipt, doneBundle, guardKey.publicKey)).ok).toBe(false);
  });

  test("tampering the trace fails in the checker", async () => {
    const lines = receipt.trace.split("\n");
    const bad = structuredClone(receipt);
    bad.trace = lines.filter((_, i) => i !== 3).join("\n");
    const r = await verifyReceipt(bad, refundBundle, guardKey.publicKey);
    expect(r.ok).toBe(false);
  });
});

describe("keys", () => {
  test("keygen writes the private key with mode 0600 and loads back", async () => {
    const dir = join(tmp, "keys");
    const k = await keygen(dir);
    expect(statSync(join(dir, "ed25519.key")).mode & 0o777).toBe(0o600);
    expect((await loadKeys(dir)).keyId).toBe(k.keyId);
    await expect(keygen(dir)).rejects.toThrow("already exists");
  });
});

describe("latency", () => {
  test("decide() on the refund policy, 1,000 warm calls", async () => {
    const c = ctx(refundBundle);
    const req = refund("order_1001", 45000);
    for (let i = 0; i < 50; i++) await decide(c, req);
    const ms: number[] = [];
    for (let i = 0; i < 1000; i++) {
      const t = performance.now();
      const d = await decide(c, req);
      ms.push(performance.now() - t);
      if (d.decision !== "allow") throw new Error("expected allow");
    }
    ms.sort((a, b) => a - b);
    const p50 = ms[499]!;
    const p95 = ms[949]!;
    console.log(`decide() refund policy, 1000 warm calls: p50 ${p50.toFixed(3)} ms, p95 ${p95.toFixed(3)} ms`);
    expect(p95).toBeLessThan(100);
  }, 60_000);
});

describe("HTTP API", () => {
  const TOKEN = "test-token-0123456789";
  const APPROVER = "approver-token-9876543210";
  let guard: Guard;
  let server: ReturnType<typeof serve>;
  let base: string;
  const call = (path: string, init: RequestInit = {}, token: string | null = TOKEN) =>
    fetch(base + path, { ...init, headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), "content-type": "application/json", ...(init.headers ?? {}) } });
  const check = (body: unknown) => call("/v1/check", { method: "POST", body: JSON.stringify(body) });

  beforeAll(async () => {
    const dir = join(tmp, "serve");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "bundle.json"), JSON.stringify(refundBundle));
    writeFileSync(
      join(dir, "guard.config.json"),
      JSON.stringify({ bundle: "bundle.json", trustedKeys: [signer.publicKey], keyDir: "keys", db: "guard.db", timeoutMs: 2000, adapters: { refund: [{ adapter: "stripe", input: { order: "${target}", fixture: join(FIXTURES, "stripe.json") } }, { adapter: "ledger", input: { order: "${target}", file: join(FIXTURES, "ledger.json") } }] } }),
    );
    guard = await Guard.open(join(dir, "guard.config.json"), { registry: fakeRegistry() });
    server = serve(guard, { agent: TOKEN, approver: APPROVER }, 0);
    base = `http://127.0.0.1:${server.port}`;
  });
  afterAll(() => {
    server?.stop(true);
    guard?.close();
  });

  test("401 without a token, with a wrong token, and with a token of another length", async () => {
    expect((await call("/v1/health", {}, null)).status).toBe(401);
    expect((await call("/v1/health", {}, "test-token-0123456780")).status).toBe(401);
    expect((await call("/v1/health", {}, "x")).status).toBe(401);
    expect((await check({ kind: "action", type: "refund", target: "order_1001", args: { amount_cents: 100 } }).then(() => call("/v1/decisions", {}, null))).status).toBe(401);
    expect((await call("/v1/health")).status).toBe(200);
    expect((await call("/v1/decisions", {}, APPROVER)).status).toBe(200);
  });

  test("serve() refuses a token pair that is empty or the same value", () => {
    expect(() => serve(guard, { agent: TOKEN, approver: TOKEN }, 0)).toThrow("the same");
    expect(() => serve(guard, { agent: TOKEN, approver: "" }, 0)).toThrow("empty");
  });

  test("POST /v1/check gives the decision and a receipt that verifies", async () => {
    const r = await check({ kind: "action", type: "refund", target: "order_1042", args: { amount_cents: 55000 }, actor: "finance-agent-3" });
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
    const d = await r.json();
    expect(d.decision).toBe("block");
    expect(d.reasons).toEqual(["over_refundable", "store_credit_already_issued"]);
    expect(d.receipt.id).toMatch(/^rcpt_/);
    const stored = await (await call(`/v1/receipts/${d.receipt.id}`)).json();
    expect(stored).toEqual(d.receipt);
    const v = await (await call(`/v1/receipts/${d.receipt.id}/verify`)).json();
    expect(v.ok).toBe(true);
    expect((await verifyReceipt(d.receipt, refundBundle, guard.key.publicKey)).ok).toBe(true);
    const g = await call(`/v1/receipts/${d.receipt.id}/graph`);
    expect(g.headers.get("content-type")).toContain("image/svg+xml");
    expect(await g.text()).toContain("<svg");
  });

  test("approval flow: hold, two concurrent approvals record one, then allow", async () => {
    const req = { kind: "action", type: "refund", target: "order_1001", args: { amount_cents: 55000 }, actor: "finance-agent-3" };
    const held = await (await check(req)).json();
    expect(held.decision).toBe("hold");
    expect(held.reasons).toEqual(["over_approval_limit"]);
    const pending = await (await call("/v1/approvals?state=pending")).json();
    expect(pending.approvals.map((a: { id: string }) => a.id)).toContain(held.approvalId);
    // The agent's own token cannot approve its held request (finding R1).
    const self = await call(`/v1/approvals/${held.approvalId}`, { method: "POST", body: JSON.stringify({ approve: true, approver: "finance-agent-3" }) });
    expect(self.status).toBe(403);
    expect((await (await call(`/v1/approvals/${held.approvalId}`)).json()).approval.state).toBe("pending");
    expect((await check(req).then((r) => r.json())).decision).toBe("hold");
    const [a, b] = await Promise.all([
      call(`/v1/approvals/${held.approvalId}`, { method: "POST", body: JSON.stringify({ approve: true, approver: "maria" }) }, APPROVER),
      call(`/v1/approvals/${held.approvalId}`, { method: "POST", body: JSON.stringify({ approve: false, approver: "omar" }) }, APPROVER),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const row = (await (await call(`/v1/approvals/${held.approvalId}`)).json()).approval;
    expect(row.state).toBe(a.status === 200 ? "approved" : "denied");
    const again = await (await check(req)).json();
    expect(again.decision).toBe(row.state === "approved" ? "allow" : "block");
    expect((await call("/v1/approvals?state=pending").then((r) => r.json())).approvals.length).toBe(0);
    const log = (await (await call("/v1/decisions?limit=5")).json()).decisions;
    expect(log[0].decision).toBe(again.decision);
  });

  test("bad input gives 4xx and the server keeps answering", async () => {
    const big = JSON.stringify({ kind: "action", type: "refund", target: "order_1001", args: { pad: { str: "x".repeat(300_000) } } });
    expect([400, 413]).toContain((await call("/v1/check", { method: "POST", body: big })).status);
    expect((await call("/v1/check", { method: "POST", body: "{not json" })).status).toBe(400);
    expect((await call("/v1/check", { method: "POST", body: "[".repeat(5000) + "]".repeat(5000) })).status).toBe(400);
    expect((await call("/v1/check", { method: "POST", body: JSON.stringify({ kind: "action", type: "refund", target: "order_1001", args: { amount_cents: 1.5 } }) })).status).toBe(400);
    expect((await call("/v1/check", { method: "POST", body: JSON.stringify({ kind: "nope" }) })).status).toBe(400);
    expect((await call(`/v1/approvals/apr_0000000000000000`, { method: "POST", body: JSON.stringify({ approve: true, approver: "maria" }) }, APPROVER)).status).toBe(404);
    expect((await call(`/v1/approvals/apr_0000000000000000`, { method: "POST", body: JSON.stringify({ approve: "yes" }) }, APPROVER)).status).toBe(400);
    expect((await call("/v1/check")).status).toBe(405);
    expect((await call("/v1/nothing")).status).toBe(404);
    const ok = await check({ kind: "action", type: "refund", target: "order_1001", args: { amount_cents: 45000 } });
    expect(ok.status).toBe(200);
    expect((await ok.json()).decision).toBe("allow");
  });

  test("the console is served without data, with a strict CSP; OPTIONS gets no CORS", async () => {
    const r = await fetch(base + "/");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    const html = await r.text();
    expect(html).toContain("Snayu Guard");
    expect(html).not.toContain("order_1001");
    const o = await fetch(base + "/v1/check", { method: "OPTIONS", headers: { origin: "http://evil.example", "access-control-request-method": "POST" } });
    expect(o.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("CLI", () => {
  const cli = join(TS_DIR, "src", "cli.ts");
  let dir: string;
  beforeAll(() => {
    dir = join(tmp, "cli");
    mkdirSync(dir, { recursive: true });
    for (const f of ["stripe.facts.json", "ledger.facts.json", "request-hero.json"]) writeFileSync(join(dir, f), readFileSync(join(FIXTURES, "demo", f)));
    const config = JSON.parse(readFileSync(join(FIXTURES, "demo", "guard.config.json"), "utf8"));
    writeFileSync(join(dir, "guard.config.json"), JSON.stringify({ ...config, trustedKeys: [signer.publicKey] }));
    writeFileSync(join(dir, "bundle.json"), JSON.stringify(refundBundle));
  });

  const serveWith = async (agent: string, approver: string) => {
    const p = Bun.spawn(["bun", cli, "guard", "serve", "--config", join(dir, "guard.config.json"), "--port", "0"], { env: { ...process.env, SNAYU_GUARD_TOKEN: agent, SNAYU_GUARD_APPROVER_TOKEN: approver }, stderr: "pipe", stdout: "pipe" });
    return { code: await p.exited, err: await new Response(p.stderr).text() };
  };

  test("serve refuses to start without the token variable", async () => {
    const r = await serveWith("", "approver-token");
    expect(r.code).toBe(2);
    expect(r.err).toContain("SNAYU_GUARD_TOKEN");
  });

  test("serve refuses to start without the approver token variable", async () => {
    const r = await serveWith("cli-token", "");
    expect(r.code).toBe(2);
    expect(r.err).toContain("SNAYU_GUARD_APPROVER_TOKEN");
  });

  test("serve refuses to start when both tokens hold the same value", async () => {
    const r = await serveWith("same-token", "same-token");
    expect(r.code).toBe(2);
    expect(r.err).toContain("same value");
  });

  test("serve --port 0 prints the address first; check, then receipt verify prints ok and the statement", async () => {
    const p = Bun.spawn(["bun", cli, "guard", "serve", "--config", join(dir, "guard.config.json"), "--port", "0"], { env: { ...process.env, SNAYU_GUARD_TOKEN: "cli-token", SNAYU_GUARD_APPROVER_TOKEN: "cli-approver-token" }, stdout: "pipe", stderr: "pipe" });
    try {
      const reader = p.stdout.getReader();
      let out = "";
      while (!out.includes("\n")) {
        const { value, done } = await reader.read();
        if (done) break;
        out += new TextDecoder().decode(value);
      }
      const first = out.split("\n")[0]!;
      expect(first).toMatch(/^listening http:\/\/127\.0\.0\.1:\d+$/);
      const r = await fetch(first.slice("listening ".length) + "/v1/check", { method: "POST", headers: { authorization: "Bearer cli-token", "content-type": "application/json" }, body: readFileSync(join(dir, "request-hero.json")) });
      const d = await r.json();
      expect(d.decision).toBe("block");
      expect(d.reasons).toEqual(["over_refundable", "store_credit_already_issued"]);
      expect(d.receipt.facts.every((f: { source: { adapter: string } }) => f.source.adapter.startsWith("fixture."))).toBe(true);
      writeFileSync(join(dir, "receipt.json"), JSON.stringify(d.receipt));
      const v = Bun.spawnSync(["bun", cli, "receipt", "verify", join(dir, "receipt.json"), "--bundle", join(dir, "bundle.json"), "--key", join(dir, ".snayu", "keys", "ed25519.pub")]);
      const text = v.stdout.toString();
      expect(v.exitCode).toBe(0);
      expect(text.split("\n")[0]).toBe("ok");
      expect(text).toContain(`policy refund version 0.1.0 gives decision block. It does not prove the facts were true at the source.`);
    } finally {
      p.kill();
      await p.exited;
    }
  }, 20_000);

  test("guard check decides one request from the command line", () => {
    const v = Bun.spawnSync(["bun", cli, "guard", "check", "--config", join(dir, "guard.config.json"), join(dir, "request-hero.json")]);
    expect(v.exitCode).toBe(1);
    expect(JSON.parse(v.stdout.toString()).decision).toBe("block");
  });
});
