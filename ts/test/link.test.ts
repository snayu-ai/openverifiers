/**
 * The link to Snayu Cloud (CONTRACT section 2; docs/LINK.md) against an in-process fake cloud
 * (Bun.serve on 127.0.0.1, port 0). No other network. The refund policy is compiled with the
 * Python front end once, in beforeAll.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "bun";
import { type Bundle, compilePolicy, makeBundle, TS_DIR } from "../src/guard/bundle.ts";
import { Guard } from "../src/guard/guard.ts";
import { generateKeys, type KeyPair, keyId, sign } from "../src/guard/keys.ts";
import { Link, MAX_BACKOFF_MS } from "../src/guard/link.ts";
import { approvalChallenge, approvalMessage, type ApproverKey, type LinkItem, type SignedApproval, type WebAuthnProof } from "../src/guard/link-protocol.ts";
import { verifyReceipt } from "../src/guard/receipt.ts";
import { b64, b64url, sha256 } from "../src/guard/util.ts";
import { derToRaw, rawToDer } from "../src/guard/webauthn.ts";
import { FIXTURES, fakeRegistry } from "./fixtures/guard/fakes.ts";

const POLICIES = join(TS_DIR, "..", "drafts", "policies", "guard");
const tmp = mkdtempSync(join(tmpdir(), "guard-link-"));
const LINK_TOKEN = "slk_test_" + "x".repeat(40);
let signer: KeyPair;
let program: unknown;
let bundle: Bundle;
let cloudKey: KeyPair;

const ADAPTERS = {
  refund: [
    { adapter: "stripe", input: { order: "${target}", fixture: join(FIXTURES, "stripe.json") } },
    { adapter: "ledger", input: { order: "${target}", file: join(FIXTURES, "ledger.json") } },
  ],
};

/** The cloud's ingest rules (CONTRACT 7.8): why an item is rejected, or null. */
function ingestError(it: LinkItem): string | null {
  const d = it.decision;
  if (d.mode === "enforce" && d.wouldBe !== d.decision) return "enforce: wouldBe differs from decision";
  if (d.mode === "shadow" && d.decision !== "allow") return "shadow: decision must be allow";
  if ((it.receipt?.id ?? null) !== d.receiptId) return "receipt id does not match the decision";
  if (it.approval && it.approval.id !== d.approvalId) return "approval id does not match the decision";
  return null;
}

/** An in-process Snayu Cloud: records what Guard sends, serves what a test puts in it. */
class FakeCloud {
  server: Server<undefined>;
  items: LinkItem[] = [];
  hellos: unknown[] = [];
  health: unknown[] = [];
  approvals: unknown[] = [];
  routes: Record<string, string> = {};
  bundle: unknown = null;
  revocations: string[] = [];
  gets: string[] = [];
  /** Every localId sent to /decisions, repeats included. */
  received: string[] = [];
  down = false;
  hang = false;
  approvalKey = "";

  constructor() {
    this.server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => this.handle(req) });
  }

  get url() {
    return `http://127.0.0.1:${this.server.port}`;
  }

  private async handle(req: Request): Promise<Response> {
    if (this.hang) return new Promise(() => {});
    if (this.down) return new Response("down", { status: 503 });
    if (req.headers.get("authorization") !== `Bearer ${LINK_TOKEN}`) return new Response("{}", { status: 401 });
    const url = new URL(req.url);
    const path = url.pathname;
    if (req.method === "GET") this.gets.push(path);
    const json = (x: unknown) => Response.json(x);
    if (path === "/link/v1/hello") {
      this.hellos.push(await req.json());
      return json({ guardId: "g_1", projectId: "p_1", routes: this.routes, approvalKey: this.approvalKey, approvalKeyId: keyId(this.approvalKey), pollSeconds: 1 });
    }
    if (path === "/link/v1/decisions") {
      const body = (await req.json()) as { items: LinkItem[] };
      const seen = new Set(this.items.map((i) => i.decision.localId));
      const accepted: string[] = [];
      const rejected: { localId: string; error: string }[] = [];
      for (const it of body.items) {
        this.received.push(it.decision.localId);
        const error = ingestError(it);
        if (error) {
          rejected.push({ localId: it.decision.localId, error });
          continue;
        }
        if (!seen.has(it.decision.localId)) this.items.push(it);
        accepted.push(it.decision.localId);
      }
      return json({ accepted, rejected });
    }
    if (path === "/link/v1/health") {
      this.health.push(await req.json());
      return json({ ok: true });
    }
    if (path === "/link/v1/approvals") {
      const after = Number(url.searchParams.get("after") ?? "0");
      return json({ items: this.approvals.slice(after), cursor: String(this.approvals.length) });
    }
    if (path === "/link/v1/routes") return json({ routes: this.routes });
    if (path === "/link/v1/bundle") return this.bundle === null ? new Response(null, { status: 204 }) : json({ bundle: this.bundle });
    if (path === "/link/v1/revocations") return json({ policyHashes: this.revocations });
    return new Response("{}", { status: 404 });
  }

  stop() {
    this.server.stop(true);
  }
}

const APPROVER = { id: "u_maria", name: "Maria", email: "maria@example.com" };

async function signedApproval(approvalId: string, action: string, opts: { approve?: boolean; key?: KeyPair; keyIdOf?: KeyPair; reason?: string | null } = {}): Promise<SignedApproval> {
  const key = opts.key ?? cloudKey;
  const fields = { approvalId, action, approve: opts.approve ?? true, approver: APPROVER, reason: opts.reason ?? "ok by finance", decidedAt: new Date().toISOString(), keyId: (opts.keyIdOf ?? key).keyId, guardKeyId: lastGuardKeyId };
  return { ...fields, signature: await sign(key.privateKey, approvalMessage(fields)) };
}

interface Passkey {
  credentialId: string;
  publicKey: string;
  alg: -7 | -8;
  privateKey: CryptoKey;
}

async function passkey(alg: -7 | -8): Promise<Passkey> {
  const k = (alg === -7
    ? await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])
    : await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", k.publicKey));
  return { credentialId: b64url(crypto.getRandomValues(new Uint8Array(16))), publicKey: b64(spki), alg, privateKey: k.privateKey };
}

/** A real WebAuthn assertion: authenticatorData || sha256(clientDataJSON), signed by the passkey (DER for ES256). */
const RP = { rpId: "cloud.snayu.example", origins: ["https://cloud.snayu.example"] };

async function assertion(pk: Passkey, challenge: string, opts: AssertOpts = {}): Promise<WebAuthnProof> {
  const authData = new Uint8Array(37);
  authData.set(sha256(opts.rpId ?? RP.rpId));
  authData[32] = opts.userPresent === false ? 0x04 : 0x05;
  authData[36] = 7;
  const clientData = new TextEncoder().encode(JSON.stringify({ type: opts.type ?? "webauthn.get", challenge, origin: opts.origin ?? RP.origins[0] }));
  const signed = new Uint8Array([...authData, ...sha256(clientData)]);
  const sig = new Uint8Array(await crypto.subtle.sign(pk.alg === -7 ? { name: "ECDSA", hash: "SHA-256" } : { name: "Ed25519" }, pk.privateKey, signed));
  return { credentialId: pk.credentialId, publicKey: pk.publicKey, alg: pk.alg, authenticatorData: b64url(authData), clientDataJSON: b64url(clientData), signature: b64url(pk.alg === -7 ? rawToDer(sig) : sig) };
}

interface AssertOpts {
  type?: string;
  userPresent?: boolean;
  rpId?: string;
  origin?: string;
}

async function withPasskey(a: SignedApproval, pk: Passkey, opts: AssertOpts & { challengeOf?: SignedApproval } = {}): Promise<SignedApproval> {
  return { ...a, webauthn: await assertion(pk, approvalChallenge(opts.challengeOf ?? a), opts) };
}

let n = 0;
/** The key id of the Guard opened last: the cloud signs approvals for it (CONTRACT 8.2). */
let lastGuardKeyId = "";
async function openLinked(cloud: FakeCloud, link: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Promise<Guard> {
  const dir = join(tmp, `g${n++}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "bundle.json"), JSON.stringify(bundle));
  writeFileSync(
    join(dir, "guard.config.json"),
    JSON.stringify({ bundle: "bundle.json", trustedKeys: [signer.publicKey], keyDir: "keys", db: "guard.db", timeoutMs: 2000, adapters: ADAPTERS, link: { url: cloud.url, cloudApprovalKey: cloudKey.publicKey, ...link }, ...extra }),
  );
  const g = await Guard.open(join(dir, "guard.config.json"), { registry: fakeRegistry() });
  lastGuardKeyId = g.key.keyId;
  return g;
}

const refund = (order: string, cents: number) => ({ kind: "action", type: "refund", target: order, args: { amount_cents: cents }, actor: "finance-agent-3" });

beforeAll(async () => {
  program = await compilePolicy(join(POLICIES, "refund.ov"));
  signer = (await generateKeys()).pair;
  cloudKey = (await generateKeys()).pair;
  bundle = await makeBundle(program, { name: "refund", version: "0.1.0" }, signer);
}, 60_000);

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("link", () => {
  let cloud: FakeCloud;
  let guard: Guard;
  let link: Link;
  const quiet = { log: () => {} };
  beforeEach(() => {
    cloud = new FakeCloud();
    cloud.approvalKey = cloudKey.publicKey;
  });
  afterEach(async () => {
    await link?.stop();
    guard?.close();
    cloud.stop();
  });

  test("decisions arrive with their receipts and pending approvals; hello and health are sent", async () => {
    guard = await openLinked(cloud);
    link = new Link(guard, LINK_TOKEN, quiet);
    await guard.check(refund("order_1042", 55000));
    const held = await guard.check(refund("order_1001", 55000));
    expect(guard.store.outboxCount()).toBe(2);
    await link.sync();
    expect(guard.store.outboxCount()).toBe(0);
    expect(cloud.hellos).toHaveLength(1);
    expect(cloud.hellos[0]).toMatchObject({ guardKeyId: guard.key.keyId, guardPublicKey: guard.key.publicKey, bundle: { name: "refund", version: "0.1.0", policyHash: bundle.manifest.policyHash }, adapters: ["ledger", "stripe"], routes: {} });
    expect(cloud.items.map((i) => i.decision.decision)).toEqual(["block", "hold"]);
    const [b, h] = cloud.items;
    expect(b!.decision).toMatchObject({ mode: "enforce", wouldBe: "block", reasons: ["over_refundable", "store_credit_already_issued"], kind: "action", type: "refund", target: "order_1042", actor: "finance-agent-3" });
    expect(b!.decision.localId).toMatch(/^dec_/);
    expect((await verifyReceipt(b!.receipt, bundle, guard.key.publicKey)).ok).toBe(true);
    expect(h!.approval).toMatchObject({ id: held.approvalId, action: held.action, reasons: ["over_approval_limit"] });
    expect(cloud.health).toHaveLength(1);
    expect((cloud.health[0] as { adapters: { name: string }[] }).adapters.map((a) => a.name).sort()).toEqual(["ledger", "stripe"]);
    await link.sync();
    expect(cloud.items).toHaveLength(2);
    expect(link.status).toMatchObject({ connected: true, guardId: "g_1", projectId: "p_1", failures: 0, approvalKeyMismatch: false });
  });

  test("items the cloud rejects are dropped from the outbox, counted and never sent again", async () => {
    guard = await openLinked(cloud, {}, { routes: { tool_bash: "shadow" } });
    link = new Link(guard, LINK_TOKEN, quiet);
    await guard.check(refund("order_1001", 100));
    await guard.check(refund("order_1042", 55000));
    await guard.check({ kind: "action", type: "tool_bash", target: "ls", args: {} });
    // corrupt one queued item so it breaks the ingest rules
    const row = guard.store.db.query("SELECT id, body FROM outbox ORDER BY id LIMIT 1 OFFSET 1").get() as { id: number; body: string };
    const item = JSON.parse(row.body);
    item.decision.decision = "allow";
    guard.store.db.query("UPDATE outbox SET body = ? WHERE id = ?").run(JSON.stringify(item), row.id);
    await link.sync();
    expect(cloud.items.map((i) => i.decision.mode)).toEqual(["enforce", "shadow"]);
    expect(guard.store.outboxCount()).toBe(0);
    expect(link.status.rejected).toBe(1);
    expect(link.status.refused).toEqual([expect.objectContaining({ what: "decision", id: item.decision.localId, reason: "rejected by the cloud: enforce: wouldBe differs from decision" })]);
    expect((guard.linkStatus!() as { rejected: number }).rejected).toBe(1);
    await link.sync();
    expect(cloud.received.filter((id) => id === item.decision.localId)).toHaveLength(1);
    // the count survives a restart
    const path = guard.config.path;
    await link.stop();
    guard.close();
    guard = await Guard.open(path, { registry: fakeRegistry() });
    link = new Link(guard, LINK_TOKEN, quiet);
    expect(link.status.rejected).toBe(1);
  });

  test("a signed approval from the cloud releases the held action; the next receipt records who approved", async () => {
    guard = await openLinked(cloud);
    link = new Link(guard, LINK_TOKEN, quiet);
    const held = await guard.check(refund("order_1001", 55000));
    expect(held.decision).toBe("hold");
    await link.sync();
    const a = await signedApproval(held.approvalId!, held.action);
    cloud.approvals.push(a);
    await link.sync();
    expect(guard.store.approval(held.approvalId!)).toMatchObject({ state: "approved", approver: "maria@example.com", via: "cloud" });
    const ok = await guard.check(refund("order_1001", 55000));
    expect(ok.decision).toBe("allow");
    expect(ok.approvedBy).toEqual(["maria@example.com"]);
    const fact = ok.receipt!.facts.find((f) => f.pred === "approved")!;
    expect(fact.args).toEqual([held.action, "maria@example.com"]);
    expect(fact.source.uri).toBe(`guard:approval/${held.approvalId}`);
    expect((await verifyReceipt(ok.receipt, bundle, guard.key.publicKey)).ok).toBe(true);
    // the cursor moved on: the same approval is not fetched again
    await link.sync();
    expect(link.status.refused).toEqual([]);
  });

  test("approvalId must be Guard's own apr_ id of the held action, not the cloud's id or another hold's (CONTRACT 7.3)", async () => {
    guard = await openLinked(cloud);
    link = new Link(guard, LINK_TOKEN, quiet);
    const held = await guard.check(refund("order_1001", 55000));
    const other = await guard.check(refund("order_1001", 60000));
    expect(other.approvalId).toMatch(/^apr_/);
    expect(other.approvalId).not.toBe(held.approvalId);
    cloud.approvals.push(
      await signedApproval("apv_7f3a9c0e5b2d4f61", held.action), // the cloud's own id
      await signedApproval(other.approvalId!, held.action), // another hold's Guard id
      await signedApproval(held.approvalId!, held.action),
    );
    await link.sync();
    const reasons = link.status.refused.map((r) => r.reason);
    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toBe("malformed approval: bad approvalId");
    expect(reasons[1]).toContain(`approval ${other.approvalId} is for action ${other.action}, not ${held.action}`);
    expect(guard.store.approval(held.approvalId!)!.state).toBe("approved");
    expect(guard.store.approval(other.approvalId!)!.state).toBe("pending");
  });

  test("a denial from the cloud blocks the held action", async () => {
    guard = await openLinked(cloud);
    link = new Link(guard, LINK_TOKEN, quiet);
    const held = await guard.check(refund("order_1001", 55000));
    cloud.approvals.push(await signedApproval(held.approvalId!, held.action, { approve: false, reason: "no" }));
    await link.sync();
    expect((await guard.check(refund("order_1001", 55000))).decision).toBe("block");
  });

  test("a tampered approval, the wrong key, and an approval for an unknown action are refused", async () => {
    guard = await openLinked(cloud);
    link = new Link(guard, LINK_TOKEN, quiet);
    const held = await guard.check(refund("order_1001", 55000));
    const other = (await generateKeys()).pair;
    const good = await signedApproval(held.approvalId!, held.action);
    const tampered = { ...good, approver: { ...APPROVER, email: "mallory@example.com" } };
    const otherKeyPinnedId = await signedApproval(held.approvalId!, held.action, { key: other, keyIdOf: cloudKey });
    const otherKey = await signedApproval(held.approvalId!, held.action, { key: other });
    const unknownId = await signedApproval("apr_0123456789abcdef", held.action);
    const wrongAction = await signedApproval(held.approvalId!, "a_0123456789abcdef");
    const unsigned = { ...good, signature: "" };
    const extraField = { ...good, note: "x" };
    cloud.approvals.push(tampered, otherKeyPinnedId, otherKey, unknownId, wrongAction, unsigned, extraField);
    await link.sync();
    const reasons = link.status.refused.map((r) => r.reason);
    expect(reasons).toHaveLength(7);
    expect(reasons[0]).toContain("bad signature");
    expect(reasons[1]).toContain("bad signature");
    expect(reasons[2]).toContain("not the pinned cloud approval key");
    expect(reasons[3]).toContain("no approval apr_0123456789abcdef is known");
    expect(reasons[4]).toContain(`is for action ${held.action}`);
    expect(reasons[5]).toContain("bad signature");
    expect(reasons[6]).toContain("malformed approval");
    expect(guard.store.approval(held.approvalId!)!.state).toBe("pending");
    expect((await guard.check(refund("order_1001", 55000))).decision).toBe("hold");
  });

  test("the cloud announcing another approval key changes nothing but the status", async () => {
    guard = await openLinked(cloud);
    link = new Link(guard, LINK_TOKEN, quiet);
    const evil = (await generateKeys()).pair;
    cloud.approvalKey = evil.publicKey;
    const held = await guard.check(refund("order_1001", 55000));
    cloud.approvals.push(await signedApproval(held.approvalId!, held.action, { key: evil }));
    await link.sync();
    expect(link.status.approvalKeyMismatch).toBe(true);
    expect(guard.store.approval(held.approvalId!)!.state).toBe("pending");
  });

  describe("passkey-required routes", () => {
    let es: Passkey;
    let ed: Passkey;
    let stranger: Passkey;
    const keysFile = () => join(tmp, `approver-keys-${n}.json`);
    const setup = async (keys: ApproverKey[]) => {
      const file = keysFile();
      writeFileSync(file, JSON.stringify({ keys }));
      guard = await openLinked(cloud, { requirePasskey: ["refund"], approverKeysFile: file, ...RP });
      link = new Link(guard, LINK_TOKEN, quiet);
      return guard.check(refund("order_1001", 55000));
    };
    beforeAll(async () => {
      [es, ed, stranger] = await Promise.all([passkey(-7), passkey(-8), passkey(-7)]);
    });
    const entry = (p: Passkey, userId = APPROVER.id): ApproverKey => ({ credentialId: p.credentialId, publicKey: p.publicKey, alg: p.alg, userId });

    test("no assertion, a wrong challenge, a wrong type, no user presence, a bad signature or an unknown key: refused", async () => {
      const held = await setup([entry(es), entry(ed)]);
      const a = await signedApproval(held.approvalId!, held.action);
      const other = await signedApproval(held.approvalId!, held.action, { reason: "something else" });
      const badSig = await withPasskey(a, es);
      badSig.webauthn = { ...badSig.webauthn!, signature: (await withPasskey(other, es)).webauthn!.signature };
      const swapped = await withPasskey(a, es);
      swapped.webauthn = { ...swapped.webauthn!, publicKey: stranger.publicKey };
      cloud.approvals.push(
        a,
        await withPasskey(a, es, { challengeOf: other }),
        await withPasskey(a, es, { type: "webauthn.create" }),
        await withPasskey(a, es, { userPresent: false }),
        badSig,
        await withPasskey(a, stranger),
        swapped,
      );
      await link.sync();
      const reasons = link.status.refused.map((r) => r.reason);
      expect(reasons).toHaveLength(7);
      expect(reasons[0]).toContain("requires a passkey assertion and there is none");
      expect(reasons[1]).toContain("different challenge");
      expect(reasons[2]).toContain('not "webauthn.get"');
      expect(reasons[3]).toContain("user-present");
      expect(reasons[4]).toContain("bad assertion signature");
      expect(reasons[5]).toContain("not in the approver keys file");
      expect(reasons[6]).toContain("different public key");
      expect(guard.store.approval(held.approvalId!)!.state).toBe("pending");
    });

    test("an assertion for another RP id or from another origin is refused", async () => {
      const held = await setup([entry(es)]);
      const a = await signedApproval(held.approvalId!, held.action);
      cloud.approvals.push(await withPasskey(a, es, { rpId: "evil.example" }), await withPasskey(a, es, { origin: "https://evil.example" }), await withPasskey(a, es, { origin: "http://cloud.snayu.example" }));
      await link.sync();
      const reasons = link.status.refused.map((r) => r.reason);
      expect(reasons).toHaveLength(3);
      expect(reasons[0]).toContain("another relying party");
      expect(reasons[1]).toContain('origin "https://evil.example" is not one of the configured origins');
      expect(reasons[2]).toContain("not one of the configured origins");
      expect(guard.store.approval(held.approvalId!)!.state).toBe("pending");
    });

    test("a valid ES256 assertion is accepted", async () => {
      const held = await setup([entry(es)]);
      cloud.approvals.push(await withPasskey(await signedApproval(held.approvalId!, held.action), es));
      await link.sync();
      expect(link.status.refused).toEqual([]);
      expect((await guard.check(refund("order_1001", 55000))).decision).toBe("allow");
    });

    test("a valid EdDSA assertion is accepted", async () => {
      const held = await setup([entry(ed)]);
      cloud.approvals.push(await withPasskey(await signedApproval(held.approvalId!, held.action), ed));
      await link.sync();
      expect(link.status.refused).toEqual([]);
      expect(guard.store.approval(held.approvalId!)!.state).toBe("approved");
    });

    test("a passkey registered to another person is refused", async () => {
      const held = await setup([entry(es, "u_omar")]);
      cloud.approvals.push(await withPasskey(await signedApproval(held.approvalId!, held.action), es));
      await link.sync();
      expect(link.status.refused[0]!.reason).toContain("belongs to u_omar");
    });

    test("routes not listed need no passkey", async () => {
      const file = keysFile();
      writeFileSync(file, JSON.stringify({ keys: [] }));
      guard = await openLinked(cloud, { requirePasskey: ["deploy"], approverKeysFile: file, ...RP });
      link = new Link(guard, LINK_TOKEN, quiet);
      const held = await guard.check(refund("order_1001", 55000));
      cloud.approvals.push(await signedApproval(held.approvalId!, held.action));
      await link.sync();
      expect(guard.store.approval(held.approvalId!)!.state).toBe("approved");
    });
  });

  test("cloud down: decisions are answered at once and queued, then delivered; backoff doubles to 5 minutes", async () => {
    guard = await openLinked(cloud);
    link = new Link(guard, LINK_TOKEN, quiet);
    cloud.down = true;
    for (const cents of [100, 200, 300]) expect((await guard.check(refund("order_1001", cents))).decision).toBe("allow");
    await expect(link.sync()).rejects.toThrow("503");
    await expect(link.sync()).rejects.toThrow("503");
    expect(guard.store.outboxCount()).toBe(3);
    expect(link.status).toMatchObject({ connected: false, failures: 2 });
    expect([1, 2, 3, 9, 10, 50].map((f) => link.backoffMs(f))).toEqual([1000, 2000, 4000, 256_000, MAX_BACKOFF_MS, MAX_BACKOFF_MS]);
    cloud.down = false;
    await link.sync();
    expect(guard.store.outboxCount()).toBe(0);
    expect(cloud.items.map((i) => i.decision.decision)).toEqual(["allow", "allow", "allow"]);
    expect(link.status.failures).toBe(0);
  });

  test("a hanging cloud never delays a decision; the background sender delivers once it answers", async () => {
    guard = await openLinked(cloud);
    link = new Link(guard, LINK_TOKEN, { ...quiet, minBackoffMs: 20, requestTimeoutMs: 150, kickMs: 5 });
    cloud.hang = true;
    link.start();
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      const d = await guard.check(refund("order_1042", 55000 + i));
      expect(d.decision).toBe("block");
      expect(performance.now() - t).toBeLessThan(150);
    }
    await Bun.sleep(400);
    expect(cloud.items).toHaveLength(0);
    expect(link.status.failures).toBeGreaterThan(0);
    cloud.hang = false;
    const deadline = Date.now() + 5000;
    while (cloud.items.length < 5 && Date.now() < deadline) await Bun.sleep(25);
    expect(cloud.items).toHaveLength(5);
    expect(guard.store.outboxCount()).toBe(0);
  }, 10_000);

  test("a wrong link token: 401, nothing is lost", async () => {
    guard = await openLinked(cloud);
    link = new Link(guard, "slk_wrong", quiet);
    await guard.check(refund("order_1001", 100));
    await expect(link.sync()).rejects.toThrow("401");
    expect(link.status.lastError).toContain("link token wrong or revoked");
    expect(guard.store.outboxCount()).toBe(1);
  });

  test("route modes from the cloud are ignored unless remoteModes is true", async () => {
    cloud.routes = { refund: "shadow" };
    guard = await openLinked(cloud, {}, { routes: { refund: "enforce" } });
    link = new Link(guard, LINK_TOKEN, quiet);
    await link.sync();
    expect(cloud.gets).not.toContain("/link/v1/routes");
    expect(guard.routeMode("refund")).toBe("enforce");
    expect((await guard.check(refund("order_1042", 55000))).decision).toBe("block");
    await link.stop();
    guard.close();

    guard = await openLinked(cloud, { remoteModes: true }, { routes: { refund: "enforce" } });
    link = new Link(guard, LINK_TOKEN, quiet);
    await link.sync();
    expect(guard.routeMode("refund")).toBe("shadow");
    const d = await guard.check(refund("order_1042", 55000));
    expect(d.decision).toBe("allow");
    expect(d.shadow?.decision).toBe("block");
    cloud.routes = { refund: "enforce" };
    await link.sync();
    expect((await guard.check(refund("order_1042", 55000))).decision).toBe("block");
    cloud.routes = { refund: "off" };
    await link.sync();
    expect(link.status.refused.at(-1)!.what).toBe("routes");
    expect(guard.routeMode("refund")).toBe("enforce");
  });

  test("remote bundles: ignored unless remoteBundles; unsigned or untrusted refused; a trusted one is used", async () => {
    const v2 = await makeBundle(program, { name: "refund", version: "0.2.0" }, signer);
    cloud.bundle = v2;
    guard = await openLinked(cloud);
    link = new Link(guard, LINK_TOKEN, quiet);
    await link.sync();
    expect(cloud.gets).not.toContain("/link/v1/bundle");
    expect(guard.bundle.manifest.version).toBe("0.1.0");
    await link.stop();
    guard.close();

    guard = await openLinked(cloud, { remoteBundles: true });
    link = new Link(guard, LINK_TOKEN, quiet);
    cloud.bundle = { ...v2, signature: "" };
    await link.sync();
    cloud.bundle = await makeBundle(program, { name: "refund", version: "0.3.0" }, (await generateKeys()).pair);
    await link.sync();
    const { signature: _s, ...noSig } = v2;
    cloud.bundle = noSig;
    await link.sync();
    expect(link.status.refused.map((r) => r.what)).toEqual(["bundle", "bundle", "bundle"]);
    expect(link.status.refused[0]!.reason).toContain("bad bundle signature");
    expect(link.status.refused[1]!.reason).toContain("not trusted");
    expect(guard.bundle.manifest.version).toBe("0.1.0");
    cloud.bundle = v2;
    await link.sync();
    expect(guard.bundle.manifest.version).toBe("0.2.0");
    const d = await guard.check(refund("order_1001", 100));
    expect(d.receipt!.bundle.version).toBe("0.2.0");
    // kept across a restart
    const path = guard.config.path;
    await link.stop();
    guard.close();
    guard = await Guard.open(path, { registry: fakeRegistry() });
    expect(guard.bundle.manifest.version).toBe("0.2.0");
  });

  test("revocations from the cloud join the deny list: the revoked bundle holds every check", async () => {
    guard = await openLinked(cloud);
    link = new Link(guard, LINK_TOKEN, quiet);
    expect((await guard.check(refund("order_1001", 100))).decision).toBe("allow");
    cloud.revocations = [bundle.manifest.policyHash, "not-a-hash"];
    await link.sync();
    expect(guard.revoked).toEqual([bundle.manifest.policyHash]);
    const d = await guard.check(refund("order_1001", 100));
    expect(d.decision).toBe("hold");
    expect(d.reasons[0]).toContain("deny list");
    cloud.revocations = [];
    await link.sync();
    expect(guard.revoked).toEqual([bundle.manifest.policyHash]);
  });
});

describe("link config", () => {
  const write = (link: unknown) => {
    const dir = join(tmp, `cfg${n++}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "bundle.json"), "{}");
    writeFileSync(join(dir, "c.json"), JSON.stringify({ bundle: "bundle.json", trustedKeys: [signer.publicKey], link }));
    return join(dir, "c.json");
  };
  test("refuses plain http to another host, a missing or bad cloudApprovalKey, and requirePasskey without approverKeysFile", async () => {
    const { loadConfig } = await import("../src/guard/config.ts");
    expect(() => loadConfig(write({ url: "http://cloud.example", cloudApprovalKey: cloudKey.publicKey }))).toThrow("https");
    expect(() => loadConfig(write({ url: "https://cloud.example" }))).toThrow("cloudApprovalKey");
    expect(() => loadConfig(write({ url: "https://cloud.example", cloudApprovalKey: "abc" }))).toThrow("cloudApprovalKey");
    expect(() => loadConfig(write({ url: "https://cloud.example", cloudApprovalKey: cloudKey.publicKey, requirePasskey: ["refund"] }))).toThrow("approverKeysFile");
    const pk = { url: "https://cloud.example", cloudApprovalKey: cloudKey.publicKey, requirePasskey: ["refund"], approverKeysFile: "k.json" };
    expect(() => loadConfig(write(pk))).toThrow("requirePasskey needs rpId and origins");
    expect(() => loadConfig(write({ ...pk, rpId: "cloud.example" }))).toThrow("requirePasskey needs rpId and origins");
    expect(() => loadConfig(write({ ...pk, origins: ["https://cloud.example"] }))).toThrow("requirePasskey needs rpId and origins");
    expect(() => loadConfig(write({ ...pk, rpId: "cloud.example", origins: ["cloud.example"] }))).toThrow("origins must be");
    expect(loadConfig(write({ ...pk, rpId: "cloud.example", origins: ["https://cloud.example"] })).link).toMatchObject({ rpId: "cloud.example", origins: ["https://cloud.example"] });
    expect(() => loadConfig(write({ url: "https://cloud.example", cloudApprovalKey: cloudKey.publicKey, typo: 1 }))).toThrow("unknown fields");
    const c = loadConfig(write({ url: "https://cloud.example/", cloudApprovalKey: cloudKey.publicKey }));
    expect(c.link).toEqual({ url: "https://cloud.example", tokenEnv: "SNAYU_LINK_TOKEN", cloudApprovalKey: cloudKey.publicKey, remoteModes: false, remoteBundles: false, requirePasskey: [], approverKeysFile: null, rpId: null, origins: [] });
  });
});

describe("webauthn DER", () => {
  test("derToRaw and rawToDer round-trip, including high-bit and short integers", () => {
    for (let i = 0; i < 200; i++) {
      const raw = crypto.getRandomValues(new Uint8Array(64));
      if (i % 3 === 0) raw.fill(0, 0, 2);
      if (i % 5 === 0) raw[32] = 0x80;
      expect(derToRaw(rawToDer(raw))).toEqual(raw);
    }
    expect(() => derToRaw(Uint8Array.of(0x30, 0x02, 0x02, 0x00))).toThrow();
    expect(() => derToRaw(Uint8Array.of(0x31, 0x00))).toThrow("SEQUENCE");
  });
});

describe("ovb guard serve with a link", () => {
  const cli = join(TS_DIR, "src", "cli.ts");
  let cloud: FakeCloud;
  beforeEach(() => {
    cloud = new FakeCloud();
    cloud.approvalKey = cloudKey.publicKey;
  });
  afterEach(() => cloud.stop());
  const config = () => {
    const dir = join(tmp, `serve${n++}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "bundle.json"), JSON.stringify(bundle));
    writeFileSync(join(dir, "c.json"), JSON.stringify({ bundle: "bundle.json", trustedKeys: [signer.publicKey], keyDir: "keys", db: "guard.db", link: { url: cloud.url, cloudApprovalKey: cloudKey.publicKey } }));
    return join(dir, "c.json");
  };
  const env = (link: string) => ({ ...process.env, SNAYU_GUARD_TOKEN: "agent-token-serve", SNAYU_GUARD_APPROVER_TOKEN: "approver-token-serve", SNAYU_LINK_TOKEN: link });

  test("refuses to start without the link token, or with a link token equal to another token", async () => {
    for (const [link, want] of [["", "SNAYU_LINK_TOKEN"], ["agent-token-serve", "must differ"]] as const) {
      const p = Bun.spawn(["bun", cli, "guard", "serve", "--config", config(), "--port", "0"], { env: env(link), stdout: "pipe", stderr: "pipe" });
      expect(await p.exited).toBe(2);
      expect(await new Response(p.stderr).text()).toContain(want);
    }
  });

  test("refuses to start when requirePasskey is set without rpId and origins", async () => {
    const path = config();
    const c = JSON.parse(await Bun.file(path).text());
    writeFileSync(join(path, "..", "k.json"), JSON.stringify({ keys: [] }));
    c.link = { ...c.link, requirePasskey: ["refund"], approverKeysFile: "k.json" };
    writeFileSync(path, JSON.stringify(c));
    const p = Bun.spawn(["bun", cli, "guard", "serve", "--config", path, "--port", "0"], { env: env(LINK_TOKEN), stdout: "pipe", stderr: "pipe" });
    expect(await p.exited).not.toBe(0);
    expect(await new Response(p.stderr).text()).toContain("requirePasskey needs rpId and origins");
  });

  test("decisions made through the HTTP API reach the cloud in the background; GET /v1/link reports it", async () => {
    const p = Bun.spawn(["bun", cli, "guard", "serve", "--config", config(), "--port", "0"], { env: env(LINK_TOKEN), stdout: "pipe", stderr: "pipe" });
    try {
      const reader = p.stdout.getReader();
      let out = "";
      while (!out.includes("\n")) {
        const { value, done } = await reader.read();
        if (done) break;
        out += new TextDecoder().decode(value);
      }
      const base = out.split("\n")[0]!.slice("listening ".length);
      const call = (path: string, body?: unknown) =>
        fetch(base + path, { method: body ? "POST" : "GET", headers: { authorization: "Bearer agent-token-serve", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const d = await (await call("/v1/check", refund("order_1001", 100))).json();
      expect(d.decision).not.toBe("allow"); // no adapters configured: the policy lacks facts
      const deadline = Date.now() + 5000;
      while (cloud.items.length < 1 && Date.now() < deadline) await Bun.sleep(25);
      expect(cloud.items).toHaveLength(1);
      expect(cloud.items[0]!.decision.receiptId).toBe(d.receipt.id);
      const status = await (await call("/v1/link")).json();
      expect(status).toMatchObject({ enabled: true, connected: true, projectId: "p_1", outbox: 0 });
    } finally {
      p.kill();
      await p.exited;
    }
  }, 15_000);
});
