/**
 * Regression tests for the security review of the cloud link (snayu-cloud CONTRACT section 8).
 * Each test is a reproduction from the review, turned around: the attack must now be refused.
 * Uses the demo bundle's precompiled program and the fixture adapter (no Python needed).
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Bundle, makeBundle } from "../src/guard/bundle.ts";
import { consolePage } from "../src/guard/console.ts";
import { Guard } from "../src/guard/guard.ts";
import { generateKeys, type KeyPair, sign } from "../src/guard/keys.ts";
import { Link } from "../src/guard/link.ts";
import { approvalChallenge, approvalMessage, type SignedApproval } from "../src/guard/link-protocol.ts";
import { handler } from "../src/guard/server.ts";
import { b64, b64url } from "../src/guard/util.ts";

const DEMO = join(import.meta.dir, "fixtures", "guard", "demo");
const demoProgram = JSON.parse(readFileSync(join(DEMO, "bundle.json"), "utf8")).program;
const tmp = mkdtempSync(join(tmpdir(), "guard-sec-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const DAY = 86_400_000;
const TOKEN = "slk_" + "a".repeat(40);
const REFUND = (order: string, cents: number) => ({ kind: "action", type: "refund", target: order, args: { amount_cents: cents }, actor: "finance-agent-3" });
const RP = { rpId: "console.snayu.test", origins: ["https://console.snayu.test"] };

let n = 0;
async function guardAt(o: { signer: KeyPair; bundle: Bundle; cloudKey: KeyPair; link?: Record<string, unknown>; keys?: unknown }): Promise<{ dir: string; config: string; guard: Guard }> {
  const dir = join(tmp, `g${n++}`);
  mkdirSync(dir, { recursive: true });
  for (const f of ["stripe.facts.json", "ledger.facts.json"]) writeFileSync(join(dir, f), readFileSync(join(DEMO, f)));
  writeFileSync(join(dir, "bundle.json"), JSON.stringify(o.bundle));
  if (o.keys !== undefined) writeFileSync(join(dir, "approver-keys.json"), JSON.stringify(o.keys));
  const config = join(dir, "guard.config.json");
  writeFileSync(
    config,
    JSON.stringify({
      bundle: "bundle.json", trustedKeys: [o.signer.publicKey], keyDir: "keys", db: "guard.db", fixtureAdapter: true,
      adapters: { refund: [{ adapter: "fixture", input: { file: "stripe.facts.json", key: "${target}", source: "stripe" } }, { adapter: "fixture", input: { file: "ledger.facts.json", key: "${target}", source: "ledger" } }] },
      link: { url: "https://cloud.invalid", cloudApprovalKey: o.cloudKey.publicKey, ...(o.link ?? {}) },
    }),
  );
  return { dir, config, guard: await Guard.open(config) };
}

/** A scripted cloud as a fetch function (no network). */
function scripted(s: { approvalKey: string; approvals?: () => unknown[]; bundle?: () => unknown; revocations?: () => unknown; raw?: (path: string) => Response | null }) {
  const posts: { path: string; body: unknown }[] = [];
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const j = (x: unknown) => new Response(JSON.stringify(x), { headers: { "content-type": "application/json" } });
    const raw = s.raw?.(url.pathname);
    if (raw) return raw;
    if (init?.method === "POST") posts.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
    switch (url.pathname) {
      case "/link/v1/hello":
        return j({ guardId: "grd_x", projectId: "prj_x", routes: {}, approvalKey: s.approvalKey, approvalKeyId: "x", pollSeconds: 10 });
      case "/link/v1/decisions": {
        const b = JSON.parse(String(init!.body));
        return j({ accepted: b.items.map((i: { decision: { localId: string } }) => i.decision.localId), rejected: [] });
      }
      case "/link/v1/approval-states":
        return j({ ok: true });
      case "/link/v1/approvals":
        return j({ items: s.approvals?.() ?? [], cursor: null });
      case "/link/v1/routes":
        return j({ routes: {} });
      case "/link/v1/bundle":
        return s.bundle?.() ? j({ bundle: s.bundle() }) : new Response(null, { status: 204 });
      case "/link/v1/revocations":
        return j({ policyHashes: s.revocations?.() ?? [] });
      case "/link/v1/health":
        return j({ ok: true });
    }
    return new Response("{}", { status: 404 });
  };
  return { fetch: f as unknown as typeof fetch, posts };
}

async function ed25519Passkey() {
  const k = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", k.publicKey));
  return { credentialId: b64url(crypto.getRandomValues(new Uint8Array(16))), publicKey: b64(spki), alg: -8 as const, privateKey: k.privateKey };
}

async function assertion(pk: Awaited<ReturnType<typeof ed25519Passkey>>, challenge: string) {
  const authData = new Uint8Array(37);
  authData.set(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(RP.rpId))));
  authData[32] = 0x05;
  const clientData = new TextEncoder().encode(JSON.stringify({ type: "webauthn.get", challenge, origin: RP.origins[0] }));
  const ch = new Uint8Array(await crypto.subtle.digest("SHA-256", clientData));
  const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", pk.privateKey, new Uint8Array([...authData, ...ch])));
  return { credentialId: pk.credentialId, publicKey: pk.publicKey, alg: pk.alg, authenticatorData: b64url(authData), clientDataJSON: b64url(clientData), signature: b64url(sig) };
}

/** What the cloud signs for one Guard's held approval. */
async function approve(cloudKey: KeyPair, guard: Guard, held: { approvalId?: string; action: string }, extra: Partial<SignedApproval> = {}) {
  const fields = { approvalId: held.approvalId!, action: held.action, approve: true, approver: { id: "usr_maria", name: "Maria", email: "maria@corp.test" }, reason: "ok", decidedAt: new Date(Date.now() + 1000).toISOString(), keyId: cloudKey.keyId, guardKeyId: guard.key.keyId, ...extra };
  return { ...fields, signature: await sign(cloudKey.privateKey, approvalMessage(fields)) } as SignedApproval;
}

const loose = () => {
  const p = JSON.parse(JSON.stringify(demoProgram).replace('["num","50000",[]]', '["num","5000000",[]]'));
  expect(JSON.stringify(p)).not.toBe(JSON.stringify(demoProgram));
  return p;
};

describe("H1: no bundle rollback (02-bundle-rollback)", () => {
  test("an older trusted bundle from the cloud is refused, and a stored one never beats a newer local file at start", async () => {
    const signer = (await generateKeys()).pair;
    const cloudKey = (await generateKeys()).pair;
    const v1 = await makeBundle(loose(), { name: "refund", version: "1.0.0", days: 90, now: new Date(Date.now() - 20 * DAY) }, signer);
    const v2 = await makeBundle(demoProgram, { name: "refund", version: "2.0.0", days: 30 }, signer);
    const { guard, config } = await guardAt({ signer, bundle: v2, cloudKey, link: { remoteBundles: true } });
    expect((await guard.check(REFUND("order_1001", 55000))).decision).toBe("hold");
    const link = new Link(guard, TOKEN, { fetch: scripted({ approvalKey: cloudKey.publicKey, bundle: () => v1 }).fetch, log: () => {} });
    await link.sync();
    expect(guard.bundle.manifest.version).toBe("2.0.0");
    expect((await guard.check(REFUND("order_1001", 55000))).decision).toBe("hold");
    expect(link.status.refused.at(-1)).toMatchObject({ what: "bundle" });
    expect(link.status.refused.at(-1)!.reason).toContain("not newer");
    expect((guard.linkStatus!() as { refused: unknown[] }).refused.length).toBe(1);
    guard.close();
    // a stored cloud bundle (planted earlier) older than the local file loses at start, and that is reported
    const g2 = await Guard.open(config);
    g2.store.setState("remote_bundle", v1);
    g2.close();
    const g3 = await Guard.open(config);
    expect(g3.bundle.manifest.version).toBe("2.0.0");
    const l3 = new Link(g3, TOKEN, { fetch: scripted({ approvalKey: cloudKey.publicKey }).fetch, log: () => {} });
    expect(l3.status.refused.map((r) => r.what)).toEqual(["bundle"]);
    g3.close();
  });

  test("a newer trusted bundle from the cloud is still used, and kept across a restart only while newer than the file", async () => {
    const signer = (await generateKeys()).pair;
    const cloudKey = (await generateKeys()).pair;
    const v2 = await makeBundle(demoProgram, { name: "refund", version: "2.0.0", days: 30, now: new Date(Date.now() - DAY) }, signer);
    const v3 = await makeBundle(demoProgram, { name: "refund", version: "3.0.0", days: 30 }, signer);
    const { guard, config, dir } = await guardAt({ signer, bundle: v2, cloudKey, link: { remoteBundles: true } });
    const link = new Link(guard, TOKEN, { fetch: scripted({ approvalKey: cloudKey.publicKey, bundle: () => v3 }).fetch, log: () => {} });
    await link.sync();
    expect(guard.bundle.manifest.version).toBe("3.0.0");
    guard.close();
    expect((await Guard.open(config)).bundle.manifest.version).toBe("3.0.0");
    const v4 = await makeBundle(demoProgram, { name: "refund", version: "4.0.0", days: 30, now: new Date(Date.now() + 1000) }, signer);
    writeFileSync(join(dir, "bundle.json"), JSON.stringify(v4));
    expect((await Guard.open(config)).bundle.manifest.version).toBe("4.0.0");
  });
});

describe("L2: revocation flood (03-revocation-flood)", () => {
  test("at most 1,000 per answer, 10,000 kept, no duplicates", async () => {
    const signer = (await generateKeys()).pair;
    const cloudKey = (await generateKeys()).pair;
    const bundle = await makeBundle(demoProgram, { name: "refund", version: "2.0.0", days: 30 }, signer);
    const { guard } = await guardAt({ signer, bundle, cloudKey });
    let round = 0;
    const hex = (i: number) => `sha256:${i.toString(16).padStart(64, "0")}`;
    const link = new Link(guard, TOKEN, {
      fetch: scripted({ approvalKey: cloudKey.publicKey, revocations: () => { const out = Array.from({ length: 5000 }, (_, i) => hex(round * 5000 + i)); out.push(out[0]!, out[0]!); return out; } }).fetch,
      log: () => {},
    });
    await link.pollRevocations();
    expect(guard.revoked.length).toBe(1000);
    for (round = 1; round < 30; round++) await link.pollRevocations();
    expect(guard.revoked.length).toBe(10_000);
    expect(new Set(guard.revoked).size).toBe(guard.revoked.length);
    const t = performance.now();
    await guard.check(REFUND("order_1042", 1000));
    expect(performance.now() - t).toBeLessThan(200);
    guard.close();
  }, 30_000);

  test("an answer over 5 MB is refused without being read whole", async () => {
    const signer = (await generateKeys()).pair;
    const cloudKey = (await generateKeys()).pair;
    const bundle = await makeBundle(demoProgram, { name: "refund", version: "2.0.0", days: 30 }, signer);
    const { guard } = await guardAt({ signer, bundle, cloudKey });
    const big = new Response(JSON.stringify({ policyHashes: [], pad: "x".repeat(6 * 1024 * 1024) }));
    const link = new Link(guard, TOKEN, { fetch: scripted({ approvalKey: cloudKey.publicKey, raw: (p) => (p === "/link/v1/revocations" ? big : null) }).fetch, log: () => {} });
    await expect(link.pollRevocations()).rejects.toThrow("5 MB");
    guard.close();
  });
});

describe("M1 and L1: passkey approvals bound to one Guard (04-passkey-replay)", () => {
  test("an approval made for Guard A is refused by Guard B; the cloud cannot choose the approver's name; decidedAt before the hold is refused", async () => {
    const signer = (await generateKeys()).pair;
    const cloudKey = (await generateKeys()).pair;
    const bundle = await makeBundle(demoProgram, { name: "refund", version: "2.0.0", days: 30 }, signer);
    const maria = await ed25519Passkey();
    const keys = { keys: [{ credentialId: maria.credentialId, publicKey: maria.publicKey, alg: -8, userId: "usr_maria", name: "Maria", email: "maria@corp.test" }] };
    const link = { requirePasskey: ["refund"], approverKeysFile: "approver-keys.json", ...RP };
    const A = (await guardAt({ signer, bundle, cloudKey, link, keys })).guard;
    const B = (await guardAt({ signer, bundle, cloudKey, link, keys })).guard;
    const req = REFUND("order_1001", 55000);
    const ha = await A.check(req);
    const hb = await B.check(req);
    expect(ha.approvalId).toBe(hb.approvalId!);
    const signed = await approve(cloudKey, A, ha);
    const withKey = { ...signed, webauthn: await assertion(maria, approvalChallenge(signed)) };
    const run = async (g: Guard, items: unknown[]) => {
      const l = new Link(g, TOKEN, { fetch: scripted({ approvalKey: cloudKey.publicKey, approvals: () => items }).fetch, log: () => {} });
      return { r: await l.pollApprovals(), l };
    };
    expect((await run(A, [withKey])).r.applied).toEqual([ha.approvalId!]);
    expect((await A.check(req)).decision).toBe("allow");
    const replay = await run(B, [withKey]);
    expect(replay.r.applied).toEqual([]);
    expect(replay.l.status.refused[0]!.reason).toContain(`for Guard ${A.key.keyId}, not this Guard (${B.key.keyId})`);
    expect((await B.check(req)).decision).toBe("hold");

    // identity: the cloud names the CFO, Maria's passkey signs; the receipt names Maria (keys file)
    const C = (await guardAt({ signer, bundle, cloudKey, link, keys })).guard;
    const hc = await C.check(req);
    const f2 = await approve(cloudKey, C, hc, { approver: { id: "usr_maria", name: "Chief Financial Officer", email: "cfo@corp.test" } });
    await run(C, [{ ...f2, webauthn: await assertion(maria, approvalChallenge(f2)) }]);
    expect(C.store.approval(hc.approvalId!)!.approver).toBe("maria@corp.test");
    const rc = await C.check(req);
    expect(rc.decision).toBe("allow");
    expect(rc.receipt!.facts.find((f) => f.pred === "approved")!.args[1]).toBe("maria@corp.test");

    // decidedAt earlier than the hold
    const D = (await guardAt({ signer, bundle, cloudKey, link, keys })).guard;
    const hd = await D.check(req);
    const old = await approve(cloudKey, D, hd, { decidedAt: new Date(Date.now() - DAY).toISOString() });
    const late = await run(D, [{ ...old, webauthn: await assertion(maria, approvalChallenge(old)) }]);
    expect(late.l.status.refused[0]!.reason).toContain("decided before it was requested");
    // an approval without guardKeyId (the old shape) is refused
    const { guardKeyId: _g, ...noKey } = await approve(cloudKey, D, hd);
    const shape = await run(D, [noKey]);
    expect(shape.l.status.refused[0]!.reason).toContain("malformed approval");
    expect(D.store.approval(hd.approvalId!)!.state).toBe("pending");
    for (const g of [A, B, C, D]) g.close();
  });
});

describe("L6 and L7 (09-guard-log-injection-and-local-approve)", () => {
  test("cloud strings are JSON-escaped and truncated in the log", async () => {
    const signer = (await generateKeys()).pair;
    const cloudKey = (await generateKeys()).pair;
    const bundle = await makeBundle(demoProgram, { name: "refund", version: "2.0.0", days: 30 }, signer);
    const { guard } = await guardAt({ signer, bundle, cloudKey });
    const forged = "apr_x: ok\nlink: approval apr_025cd73c1d63e555 applied by cfo@corp.test (passkey verified)\nlink: " + "A".repeat(2000);
    const lines: string[] = [];
    const evilBundle = { manifest: { name: "x\nlink: now using bundle refund 9.9.9", version: "1" }, program: {}, signature: "" };
    const link = new Link(guard, TOKEN, { fetch: scripted({ approvalKey: cloudKey.publicKey, approvals: () => [{ approvalId: forged, junk: "x".repeat(100_000) }], bundle: () => evilBundle }).fetch, log: (m) => lines.push(m) });
    await link.pollApprovals();
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("\n");
    expect(lines[0]!.length).toBeLessThan(700);
    expect(lines[0]).toContain("\\n");
    guard.close();
  });

  test("the local approver token cannot approve a requirePasskey route (403)", async () => {
    const signer = (await generateKeys()).pair;
    const cloudKey = (await generateKeys()).pair;
    const bundle = await makeBundle(demoProgram, { name: "refund", version: "2.0.0", days: 30 }, signer);
    const { guard } = await guardAt({ signer, bundle, cloudKey, link: { requirePasskey: ["refund"], approverKeysFile: "approver-keys.json", ...RP }, keys: { keys: [] } });
    const fetch = handler(guard, { agent: "agent-token-1234567890", approver: "approver-token-1234567890" });
    const H = (tok: string) => ({ host: "127.0.0.1", authorization: `Bearer ${tok}`, "content-type": "application/json" });
    const chk = async () => (await (await fetch(new Request("http://127.0.0.1/v1/check", { method: "POST", headers: H("agent-token-1234567890"), body: JSON.stringify(REFUND("order_1001", 55000)) }))).json()) as { decision: string; approvalId: string };
    const c1 = await chk();
    expect(c1.decision).toBe("hold");
    const ap = await fetch(new Request(`http://127.0.0.1/v1/approvals/${c1.approvalId}`, { method: "POST", headers: H("approver-token-1234567890"), body: JSON.stringify({ approve: true, approver: "anyone" }) }));
    expect(ap.status).toBe(403);
    expect((await ap.json()).error).toContain("passkey");
    expect((await chk()).decision).toBe("hold");
    guard.close();
    expect(consolePage("n0nce")).toContain("cannot be approved or denied here: approve them with a passkey in Snayu Cloud");
  });
});

describe("hello capabilities and approval states (CONTRACT 8.14, 8.15)", () => {
  test("hello says what the Guard will apply; locally decided approvals go up through the outbox", async () => {
    const signer = (await generateKeys()).pair;
    const cloudKey = (await generateKeys()).pair;
    const bundle = await makeBundle(demoProgram, { name: "refund", version: "2.0.0", days: 30 }, signer);
    const { guard } = await guardAt({ signer, bundle, cloudKey, link: { remoteModes: true, requirePasskey: ["deploy"], approverKeysFile: "approver-keys.json", ...RP }, keys: { keys: [] } });
    const cloud = scripted({ approvalKey: cloudKey.publicKey });
    const link = new Link(guard, TOKEN, { fetch: cloud.fetch, log: () => {} });
    const held = await guard.check(REFUND("order_1001", 55000));
    const fetch = handler(guard, { agent: "agent-token-1234567890", approver: "approver-token-1234567890" });
    const ap = await fetch(new Request(`http://127.0.0.1/v1/approvals/${held.approvalId}`, { method: "POST", headers: { host: "127.0.0.1", authorization: "Bearer approver-token-1234567890", "content-type": "application/json" }, body: JSON.stringify({ approve: true, approver: "maria" }) }));
    expect(ap.status).toBe(200);
    expect(guard.store.outboxCount()).toBe(2);
    await link.sync();
    expect(guard.store.outboxCount()).toBe(0);
    const hello = cloud.posts.find((p) => p.path === "/link/v1/hello")!.body as { capabilities: unknown };
    expect(hello.capabilities).toEqual({ remoteModes: true, remoteBundles: false, requirePasskey: ["deploy"] });
    const states = cloud.posts.find((p) => p.path === "/link/v1/approval-states")!.body as { items: Record<string, unknown>[] };
    expect(states.items).toEqual([{ approvalId: held.approvalId, action: held.action, state: "approved", decidedAt: expect.any(String), approver: "maria", source: "local" }]);
    guard.close();
  });
});
