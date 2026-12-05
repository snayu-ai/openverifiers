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
