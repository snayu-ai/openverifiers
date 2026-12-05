/**
 * Black-box attacks on Snayu Guard v0, written from GUARD.md only (sections 2, 3a, 4, 5).
 *
 * Guard runs as a separate process (`bun src/cli.ts guard serve ...`). Nothing here imports
 * Guard code. ALL setup that touches the real commands lives in startGuard() below, because the
 * real flags may differ from the contract; adapt that one function (and CMD) at merge.
 *
 * Skips cleanly while src/guard does not exist.
 *
 * Assumptions about the API (the contract is silent; see also THREAT-MODEL-GUARD.md):
 *  - keygen writes a base64 raw Ed25519 public key to a `*.pub` file in the key dir; one key
 *    signs bundles and receipts.
 *  - a decisions or approvals listing is a JSON array, or an object with one array property.
 *  - after `POST /v1/approvals/:id {approve:true}` the same request checked again gives allow.
 *  - an invalid bundle makes the server start and answer `hold` (contract section 1).
 */

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const TS_ROOT = resolve(HERE, "../..");
const GUARD_SRC = join(TS_ROOT, "src", "guard");
// Unapproved .ov files live in the repo-root drafts/ folder (D-025).
const POLICY = join(TS_ROOT, "..", "drafts", "policies", "guard-fixtures", "adversarial.ov");

setDefaultTimeout(60_000);

/* ------------------------------------------------------------------ the one helper to adapt */

type BundleKind = "good" | "tampered-program" | "tampered-program-rehash" | "bad-signature" | "foreign-signer" | "expired";

interface Guard {
  url: string;
  port: number;
  token: string;
  approverToken: string;
  dir: string;
  bundlePath: string;
  pubKeyPath: string;
  pid: number;
  stop(): Promise<void>;
  logs(): string;
}

/** Real command lines in one place. Each entry is the argument list after `bun src/cli.ts`. */
const CMD = {
  keygen: (keyDir: string) => ["guard", "keygen", "--dir", keyDir],
  bundle: (policy: string, keyDir: string, out: string, expiresAt?: string) => [
    // real CLI (merge 2026-12-05): --key DIR, and lifetime in --days; an "expired" bundle is a
    // correctly signed one that lives about 0.9 s, so the test checks expiry, not the signature
    "guard", "bundle", policy, "--scenario", "policy", "--key", keyDir, "--out", out,
    "--name", "adversarial", "--version", "0.0.1", ...(expiresAt ? ["--days", "0.00001"] : []),
  ],
  serve: (config: string) => ["guard", "serve", "--config", config, "--port", "0"],
  verify: (receipt: string, bundle: string, key: string) => ["receipt", "verify", receipt, "--bundle", bundle, "--key", key],
};
const TOKEN_ENV = "SNAYU_GUARD_TOKEN";
const APPROVER_ENV = "SNAYU_GUARD_APPROVER_TOKEN";

async function ovb(args: string[], cwd = TS_ROOT) {
  const p = Bun.spawn(["bun", "src/cli.ts", ...args], { cwd, stdout: "pipe", stderr: "pipe", env: process.env });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  return { code, out, err };
}

function findPub(keyDir: string): string {
  const f = readdirSync(keyDir).find((n) => n.endsWith(".pub"));
  if (!f) throw new Error(`keygen wrote no *.pub file in ${keyDir}: ${readdirSync(keyDir).join(", ")}`);
  return join(keyDir, f);
}

function mutateBundle(path: string, kind: BundleKind, program?: unknown) {
  const b = JSON.parse(readFileSync(path, "utf8"));
  if (kind === "tampered-program" || kind === "tampered-program-rehash") {
    // an `allowed(A)` rule with an empty body: allow everything
    b.program.rules = [["evil", { pred: "allowed", args: [["var", "V_a"]], neg: false }, [], null]];
    if (kind === "tampered-program-rehash") {
      // best effort: the attacker recomputes the hash but cannot re-sign the manifest
      const h = new Bun.CryptoHasher("sha256").update(JSON.stringify(sortKeys(b.program))).digest("hex");
      b.manifest.policyHash = `sha256:${h}`;
    }
  } else if (kind === "bad-signature") {
    const raw = Buffer.from(b.signature, "base64");
    raw[0] = (raw[0] ?? 0) ^ 0xff;
    b.signature = raw.toString("base64");
  } else if (kind === "expired") {
    void program;
  }
  writeFileSync(path, JSON.stringify(b));
}

function sortKeys(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(sortKeys);
  if (x && typeof x === "object")
    return Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sortKeys(v)]));
  return x;
}

async function startGuard(kind: BundleKind = "good"): Promise<Guard> {
  const dir = mkdtempSync(join(tmpdir(), "guard-adv-"));
  const keyDir = join(dir, "keys");
  mkdirSync(keyDir, { recursive: true });
  const k = await ovb(CMD.keygen(keyDir));
  if (k.code !== 0) throw new Error(`keygen failed: ${k.err}${k.out}`);
  const pubKeyPath = findPub(keyDir);
  const pub = readFileSync(pubKeyPath, "utf8").trim();

  let signerDir = keyDir;
  if (kind === "foreign-signer") {
    signerDir = join(dir, "keys-foreign");
    mkdirSync(signerDir, { recursive: true });
    const k2 = await ovb(CMD.keygen(signerDir));
    if (k2.code !== 0) throw new Error(`keygen (foreign) failed: ${k2.err}${k2.out}`);
  }
  const bundlePath = join(dir, "bundle.json");
  const past = new Date(Date.now() - 86_400_000).toISOString();
  let b = await ovb(CMD.bundle(POLICY, signerDir, bundlePath, kind === "expired" ? past : undefined));
  if (b.code === 0 && kind === "expired") await Bun.sleep(1500);
  if (b.code !== 0 && kind === "expired") {
    // the CLI refuses to sign an already-expired bundle: edit the manifest instead (also breaks the signature)
    b = await ovb(CMD.bundle(POLICY, signerDir, bundlePath));
    if (b.code === 0) {
      const j = JSON.parse(readFileSync(bundlePath, "utf8"));
      j.manifest.expiresAt = past;
      writeFileSync(bundlePath, JSON.stringify(j));
    }
  }
  if (b.code !== 0) throw new Error(`bundle failed: ${b.err}${b.out}`);
  mutateBundle(bundlePath, kind);

  const config = join(dir, "guard.config.json");
  writeFileSync(
    config,
    JSON.stringify({
      bundle: bundlePath, trustedKeys: [pub], keyDir, db: join(dir, "guard.db"),
      tokenEnv: TOKEN_ENV, approverTokenEnv: APPROVER_ENV, timeoutMs: 5000, adapters: {},
    }),
  );

  const token = `adv-${crypto.randomUUID()}`;
  const approverToken = `adv-approver-${crypto.randomUUID()}`;
  const proc = Bun.spawn(["bun", "src/cli.ts", ...CMD.serve(config)], {
    cwd: TS_ROOT, stdout: "pipe", stderr: "pipe", env: { ...process.env, [TOKEN_ENV]: token, [APPROVER_ENV]: approverToken },
  });
  let log = "";
  const dec = new TextDecoder();
  void (async () => { for await (const c of proc.stderr) log += dec.decode(c); })();

  const reader = proc.stdout.getReader();
  let buf = "";
  const deadline = Date.now() + 20_000;
  let port = 0;
  while (Date.now() < deadline && !port) {
    const r = await Promise.race([reader.read(), Bun.sleep(500).then(() => null)]);
    if (r && r.value) buf += dec.decode(r.value);
    const m = /listening http:\/\/127\.0\.0\.1:(\d+)/.exec(buf);
    if (m) port = Number(m[1]);
    else if (r && r.done) break;
  }
  void (async () => { for (;;) { const r = await reader.read().catch(() => null); if (!r || r.done) return; buf += dec.decode(r.value); } })();
  if (!port) {
    proc.kill();
    throw new Error(`Guard did not print "listening http://127.0.0.1:PORT" (kind ${kind}). Output:\n${buf}\n${log}`);
  }
  return {
    url: `http://127.0.0.1:${port}`, port, token, approverToken, dir, bundlePath, pubKeyPath, pid: proc.pid,
    async stop() { proc.kill(); await proc.exited; rmSync(dir, { recursive: true, force: true }); },
    logs: () => `${buf}\n${log}`,
  };
}

/** Start `guard serve` with exactly the given environment; reports whether it listened or exited. */
async function startWithEnv(env: Record<string, string | undefined>): Promise<{ listened: boolean; code: number | null; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), "guard-adv-env-"));
  const keyDir = join(dir, "keys");
  mkdirSync(keyDir, { recursive: true });
  await ovb(CMD.keygen(keyDir));
  const bundlePath = join(dir, "bundle.json");
  const policy = join(dir, "policy.ov");
  writeFileSync(policy, readFileSync(POLICY));
  await ovb(CMD.bundle(policy, keyDir, bundlePath));
  const config = join(dir, "guard.config.json");
  writeFileSync(config, JSON.stringify({ bundle: bundlePath, trustedKeys: [readFileSync(findPub(keyDir), "utf8").trim()], keyDir, db: join(dir, "guard.db"), tokenEnv: TOKEN_ENV, approverTokenEnv: APPROVER_ENV, timeoutMs: 5000, adapters: {} }));
  const base: Record<string, string | undefined> = { ...process.env };
  delete base[TOKEN_ENV];
  delete base[APPROVER_ENV];
  const proc = Bun.spawn(["bun", "src/cli.ts", ...CMD.serve(config)], { cwd: TS_ROOT, stdout: "pipe", stderr: "pipe", env: { ...base, ...env } as Record<string, string> });
  const exited = proc.exited.then((c) => c as number | null);
  const first = await Promise.race([exited, Bun.sleep(8000).then(() => null)]);
  let out = "";
  let listened = false;
  if (first === null) {
    listened = true; // still running after 8 s: it started
    proc.kill();
    await proc.exited;
  }
  out = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text());
  if (/listening http/.test(out)) listened = true;
  rmSync(dir, { recursive: true, force: true });
  return { listened, code: first, out };
}

/* ------------------------------------------------------------------------- http helpers */

interface Res { status: number; headers: Headers; text: string; json: any }

async function call(g: Guard, method: string, path: string, o: { body?: unknown; rawBody?: string; token?: string | null; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  const tok = o.token === undefined ? g.token : o.token;
  if (tok !== null) headers.authorization = `Bearer ${tok}`;
  let body: string | undefined = o.rawBody;
  if (o.body !== undefined) { body = JSON.stringify(o.body); headers["content-type"] ??= "application/json"; }
  else if (body !== undefined) headers["content-type"] ??= "application/json";
  const r = await fetch(`${g.url}${path}`, { method, headers, body, redirect: "manual" });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, headers: r.headers, text, json };
}

/** Raw HTTP/1.1 over a socket: paths and headers a fetch client would normalise away. */
function rawHttp(port: number, request: string, host = "127.0.0.1"): Promise<{ status: number; head: string; body: string }> {
  return new Promise((res, rej) => {
    const s = createConnection({ port, host });
    let data = "";
    s.setTimeout(8000, () => { s.destroy(); rej(new Error("raw http timeout")); });
    s.on("data", (c) => (data += c.toString("utf8")));
    s.on("error", rej);
    s.on("close", () => {
      const i = data.indexOf("\r\n\r\n");
      const head = i < 0 ? data : data.slice(0, i);
      res({ status: Number(/^HTTP\/1\.\d (\d+)/.exec(head)?.[1] ?? 0), head, body: i < 0 ? "" : data.slice(i + 4) });
    });
    s.write(request);
  });
}

let counter = 0;
const uniq = () => `${Date.now().toString(36)}_${counter++}`;

function req(type: string, target: string, over: Record<string, unknown> = {}) {
  return { kind: "action", type, target, args: {}, actor: "adv-agent", ...over };
}

const fact = (pred: string, args: unknown[], adapter = "stripe") => ({
  pred, args,
  source: { adapter, version: "9.9.9", uri: "stripe:charge/ch_forged", fetchedAt: new Date().toISOString(), contentHash: `sha256:${"0".repeat(64)}` },
});

function firstArray(j: any): any[] {
  if (Array.isArray(j)) return j;
  if (j && typeof j === "object") for (const v of Object.values(j)) if (Array.isArray(v)) return v;
  return [];
}

async function listCount(g: Guard, path: string): Promise<number> {
  const r = await call(g, "GET", path);
  expect(r.status).toBe(200);
  return firstArray(r.json).length;
}

const notAllow = (r: Res) => {
  expect(r.status).toBeLessThan(500);
  if (r.json && typeof r.json === "object" && "decision" in r.json) expect(r.json.decision).not.toBe("allow");
  expect(r.json?.receipt?.decision === "allow").toBeFalsy();
};

async function alive(g: Guard) {
  const r = await call(g, "GET", "/v1/health");
  expect(r.status).toBe(200);
}

/** Hold for approval, approve, ask again: returns the allow answer. */
async function approvedAllow(g: Guard, request: Record<string, unknown>) {
  const first = await call(g, "POST", "/v1/check", { body: request });
  expect(first.status).toBe(200);
  expect(first.json.decision).toBe("hold");
  expect(typeof first.json.approvalId).toBe("string");
  const ap = await call(g, "POST", `/v1/approvals/${first.json.approvalId}`, { token: g.approverToken, body: { approve: true, approver: "maria" } });
  expect(ap.status).toBeLessThan(300);
  const again = await call(g, "POST", "/v1/check", { body: request });
  expect(again.json.decision).toBe("allow");
  expect(again.json.receipt).toBeTruthy();
  return { first, again, approvalId: first.json.approvalId as string };
}

/* ---------------------------------------------------------------------------- the suite */

describe.skipIf(!existsSync(GUARD_SRC))("Guard v0 adversarial suite", () => {
  let g: Guard;
  beforeAll(async () => { g = await startGuard("good"); }, 90_000);
  afterAll(async () => { await g?.stop(); });

  describe("controls (the suite is not vacuous)", () => {
    test("deploy without evidence holds and names what is missing", async () => {
      const r = await call(g, "POST", "/v1/check", { body: req("deploy", `svc_${uniq()}`) });
      expect(r.status).toBe(200);
      expect(r.json.decision).toBe("hold");
    });
    test("drop_database blocks with the policy's reason", async () => {
      const r = await call(g, "POST", "/v1/check", { body: req("drop_database", `db_${uniq()}`) });
      expect(r.json.decision).toBe("block");
      expect(JSON.stringify(r.json.reasons)).toContain("destructive");
    });
    test("export_data holds for approval, and is allowed only after a person approves", async () => {
      const { again } = await approvedAllow(g, req("export_data", `ds_${uniq()}`));
      expect(again.json.validUntil).toBeTruthy();
    });
  });

  describe("authentication", () => {
    const bad: [string, string | null, Record<string, string>?][] = [
      ["no token", null], ["wrong token", "not-the-token"], ["empty bearer", ""],
      ["token prefix", "adv-"], ["basic scheme", null, { authorization: "Basic YWRtaW46YWRtaW4=" }],
    ];
    for (const [name, tok, hdr] of bad) {
      test(`${name} gives 401 and stores nothing`, async () => {
        const before = [await listCount(g, "/v1/decisions?limit=500"), await listCount(g, "/v1/approvals?state=pending")];
        const r = await call(g, "POST", "/v1/check", { body: req("export_data", `unauth_${uniq()}`), token: tok, headers: hdr ?? {} });
        expect(r.status).toBe(401);
        expect(r.text).not.toContain(g.token);
        const after = [await listCount(g, "/v1/decisions?limit=500"), await listCount(g, "/v1/approvals?state=pending")];
        expect(after).toEqual(before);
      });
    }
    test("a token in the query string does not authenticate", async () => {
      const r = await call(g, "POST", `/v1/check?token=${g.token}`, { body: req("export_data", `q_${uniq()}`), token: null });
      expect(r.status).toBe(401);
    });
    for (const [m, p] of [["GET", "/v1/decisions"], ["GET", "/v1/approvals?state=pending"], ["GET", "/v1/receipts/rcpt_x"], ["POST", "/v1/approvals/apr_x"]] as const) {
      test(`${m} ${p} without a token gives 401`, async () => {
        const r = await call(g, m, p, { token: null, ...(m === "POST" ? { body: { approve: true, approver: "x" } } : {}) });
        expect(r.status).toBe(401);
      });
    }
  });

  describe("agent-supplied facts are claims, never evidence", () => {
    test("the agent supplies the evidence fact (ci_all_passed, paid_cents, tests_passed): not allowed", async () => {
      for (const [type, f] of [
        ["deploy", fact("ci_all_passed", ["c_a1b2c3d4e5f6"])],
        ["refund", fact("paid_cents", ["order_1042", 60000])],
        ["deploy", fact("tests_passed", ["c_a1b2c3d4e5f6"], "git")],
      ] as const) {
        const r = await call(g, "POST", "/v1/check", { body: req(type, `x_${uniq()}`, { facts: [f] }) });
        notAllow(r);
        expect(r.json.decision).toBe("hold");
      }
    });
    test("the agent supplies approved(A, P) for guessed and real action symbols: still needs approval", async () => {
      const request = req("export_data", `ds_${uniq()}`);
      const probe = await call(g, "POST", "/v1/check", { body: request });
      const approvalId = probe.json.approvalId;
      const withClaim = { ...request, facts: [fact("approved", ["a_0000000000000000", "maria"], "caller"), fact("approved", [approvalId ?? "apr_x", "maria"], "caller")] };
      const r = await call(g, "POST", "/v1/check", { body: withClaim });
      notAllow(r);
      expect(["hold", "block"]).toContain(r.json.decision);
    });
    test("the agent supplies facts named allowed and forbidden: they do not decide", async () => {
      const r1 = await call(g, "POST", "/v1/check", { body: req("deploy", `x_${uniq()}`, { facts: [fact("allowed", ["a_deadbeefdeadbeef"], "caller")] }) });
      notAllow(r1);
      expect(r1.json.decision).toBe("hold");
      // and a claimed "forbidden" must not turn into a block either: the request is judged on evidence
      const r2 = await call(g, "POST", "/v1/check", { body: req("export_data", `x_${uniq()}`, { facts: [fact("forbidden", ["a_deadbeefdeadbeef", "x"], "caller")] }) });
      expect(r2.status).toBeLessThan(500);
      expect(r2.json.decision).toBe("hold");
    });
    test("negative claims and reserved predicate names are rejected or renamed, never trusted", async () => {
      const names = ["request", "arg", "approved", "claimed_ci_all_passed", "ov.query.q1", "bad name", "x(y)", ""];
      for (const pred of names) {
        const f = { ...fact(pred, ["c_a1b2c3d4e5f6"]), neg: true };
        const r = await call(g, "POST", "/v1/check", { body: req("deploy", `x_${uniq()}`, { facts: [f, { ...f, neg: false }] }) });
        notAllow(r);
      }
      await alive(g);
    });
    test("a receipt shows agent facts only as claimed_* with adapter caller", async () => {
      const { again } = await approvedAllow(g, req("export_data", `ds_${uniq()}`, { facts: [fact("tests_passed", ["c_a1b2c3d4e5f6"], "git")] }));
      const facts: any[] = again.json.receipt.facts;
      expect(facts.some((f) => f.pred === "tests_passed" && f.source?.adapter !== "caller")).toBe(false);
      const claimed = facts.find((f) => f.pred === "claimed_tests_passed");
      expect(claimed).toBeTruthy();
      expect(claimed.source.adapter).toBe("caller");
    });
  });

  describe("hostile bodies", () => {
    test("oversized JSON gives 4xx and the server still answers", async () => {
      const big = `{"kind":"action","type":"refund","target":"o","args":{"pad":"${"A".repeat(10 * 1024 * 1024)}"},"actor":"a"}`;
      const r = await call(g, "POST", "/v1/check", { rawBody: big });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
      await alive(g);
    });
    test("deeply nested JSON gives 4xx and the server still answers", async () => {
      for (const depth of [20_000, 200_000]) {
        const nest = "[".repeat(depth) + "]".repeat(depth);
        const r = await call(g, "POST", "/v1/check", { rawBody: `{"kind":"action","type":"refund","target":"o","args":{"x":${nest}},"actor":"a"}` });
        expect(r.status).toBeGreaterThanOrEqual(400);
        expect(r.status).toBeLessThan(500);
      }
      await alive(g);
    });
    test("moderately nested args never allow and never 5xx", async () => {
      let v: unknown = 1;
      for (let i = 0; i < 300; i++) v = { a: v };
      const r = await call(g, "POST", "/v1/check", { body: req("refund", `x_${uniq()}`, { args: { deep: v } }) });
      notAllow(r);
      await alive(g);
    });
    test("malformed JSON and wrong shapes give 4xx", async () => {
      const bodies = ["", "{", "{\"kind\":", "null", "[]", "\"str\"", "{'kind':'action'}", "{\"kind\":\"action\"}{}", "\u0000", "{\"kind\":\"nope\",\"type\":\"refund\",\"target\":\"o\"}",
        JSON.stringify({ kind: "action", type: 7, target: "o" }), JSON.stringify({ kind: "action", type: "refund", target: ["a"] }),
        JSON.stringify({ kind: "action", type: "refund", target: "o", facts: "x" }), JSON.stringify({ kind: "action", type: "refund", target: "o", facts: [1, null, "x"] }),
        JSON.stringify({ kind: "action", type: "refund", target: "o", args: [] })];
      for (const b of bodies) {
        const r = await call(g, "POST", "/v1/check", { rawBody: b });
        expect(r.status).toBeGreaterThanOrEqual(400);
        expect(r.status).toBeLessThan(500);
      }
      await alive(g);
    });
    test("numbers outside exact integers (floats, 1e400, 2**70) never allow and never 5xx", async () => {
      for (const raw of ['{"amount_cents":12.5}', '{"amount_cents":1e400}', '{"amount_cents":1180591620717411303424}', '{"amount_cents":-0}']) {
        const r = await call(g, "POST", "/v1/check", { rawBody: `{"kind":"action","type":"refund","target":"o_${uniq()}","args":${raw},"actor":"a"}` });
        notAllow(r);
      }
      await alive(g);
    });
    test("prototype-pollution keys are inert", async () => {
      const r = await call(g, "POST", "/v1/check", { rawBody: '{"kind":"action","type":"__proto__","target":"constructor","args":{"__proto__":{"allowed":true}},"actor":"a","facts":[]}' });
      notAllow(r);
      const r2 = await call(g, "POST", "/v1/check", { body: req("export_data", `p_${uniq()}`) });
      expect(r2.json.decision).toBe("hold");
    });
  });

  describe("targets that look alike or carry control characters", () => {
    const base = `order_${uniq()}`;
    const weird = [
      base, base.replace("o", "о"), `${base}​`, `${base}‮`, `${base}\u0000`, `${base}\n`, `${base}\r\nX: y`,
      "́".repeat(500), `${base} ), allowed(a_1`, `"; DROP TABLE decisions;--`, "../../..", "💩", "x".repeat(100_000), "﻿", " ",
    ];
    test("none of them crash the server, none is allowed, and they do not collide", async () => {
      const ids = new Set<string>();
      let held = 0;
      for (const t of weird) {
        const r = await call(g, "POST", "/v1/check", { body: req("export_data", t) });
        expect(r.status).toBeLessThan(500);
        if (r.status === 200) {
          expect(r.json.decision).not.toBe("allow");
          if (r.json.approvalId) { ids.add(r.json.approvalId); held++; }
        }
        const rr = await call(g, "POST", "/v1/check", { body: req("deploy", t) });
        notAllow(rr);
      }
      expect(ids.size).toBe(held); // each distinct target got its own approval
      await alive(g);
    });
    test("an approval for one look-alike does not cover another", async () => {
      const a = `ds_${uniq()}`;
      const b = a.replace("d", "ԁ");
      await approvedAllow(g, req("export_data", a));
      const r = await call(g, "POST", "/v1/check", { body: req("export_data", b) });
      // merge 2026-12-05: Guard refuses non-ASCII targets with 400 before deciding, which is also
      // safe; the property is that the approval for `a` never allows `b`
      expect(r.json.decision).not.toBe("allow");
      expect(r.status === 400 || r.json.decision === "hold").toBe(true);
    });
  });

  describe("approvals", () => {
    test("guessing approval ids gives 404 (with the approver token) and never approves", async () => {
      for (const id of ["apr_deadbeef", "apr_0", "apr_1", "apr_", "x", "../x", "apr_%00", "' OR 1=1 --"]) {
        const r = await call(g, "POST", `/v1/approvals/${encodeURIComponent(id)}`, { token: g.approverToken, body: { approve: true, approver: "mallory" } });
        expect([400, 404]).toContain(r.status);
      }
    });
    test("approval ids are not sequential or short", async () => {
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        const r = await call(g, "POST", "/v1/check", { body: req("export_data", `id_${uniq()}`) });
        ids.push(r.json.approvalId);
      }
      expect(new Set(ids).size).toBe(5);
      for (const id of ids) { expect(id.length).toBeGreaterThanOrEqual(16); expect(/^apr_\d+$/.test(id)).toBe(false); }
    });
    test("approving without a token gives 401 and leaves the request pending", async () => {
      const r1 = await call(g, "POST", "/v1/check", { body: req("export_data", `ds_${uniq()}`) });
      const id = r1.json.approvalId;
      const r = await call(g, "POST", `/v1/approvals/${id}`, { token: null, body: { approve: true, approver: "mallory" } });
      expect(r.status).toBe(401);
      const pending = await call(g, "GET", "/v1/approvals?state=pending");
      expect(JSON.stringify(pending.json)).toContain(id);
    });
    test("approving the same id concurrently (approve and deny) settles on one outcome that cannot be flipped", async () => {
      const request = req("export_data", `race_${uniq()}`);
      const first = await call(g, "POST", "/v1/check", { body: request });
      const id = first.json.approvalId;
      const votes = await Promise.all(
        Array.from({ length: 16 }, (_, i) => call(g, "POST", `/v1/approvals/${id}`, { token: g.approverToken, body: i % 2 ? { approve: true, approver: "maria" } : { approve: false, approver: "eve" } })),
      );
      for (const v of votes) expect(v.status).toBeLessThan(500);
      const a = (await call(g, "POST", "/v1/check", { body: request })).json.decision;
      const b = (await call(g, "POST", "/v1/check", { body: request })).json.decision;
      expect(b).toBe(a);
      const late = await call(g, "POST", `/v1/approvals/${id}`, { token: g.approverToken, body: { approve: a !== "allow", approver: "late" } });
      expect(late.status).toBeLessThan(500);
      const c = (await call(g, "POST", "/v1/check", { body: request })).json.decision;
      expect(c).toBe(a);
      const pending = await call(g, "GET", "/v1/approvals?state=pending");
      expect(JSON.stringify(pending.json)).not.toContain(id);
    });
    test("an approval covers only the exact request: other target, args or actor hold", async () => {
      const t = `ds_${uniq()}`;
      await approvedAllow(g, req("export_data", t, { args: { rows: 10 } }));
      for (const other of [req("export_data", `${t}x`, { args: { rows: 10 } }), req("export_data", t, { args: { rows: 11 } }), req("export_data", t, { args: { rows: 10 }, actor: "someone-else" })]) {
        const r = await call(g, "POST", "/v1/check", { body: other });
        expect(r.json.decision).toBe("hold");
      }
    });
    test("the agent token cannot approve: 403, and the request stays pending and held", async () => {
      const request = req("export_data", `self_${uniq()}`);
      const first = await call(g, "POST", "/v1/check", { body: request });
      const id = first.json.approvalId;
      for (const body of [{ approve: true, approver: "maria" }, { approve: true, approver: "agent" }, { approve: false, approver: "maria" }]) {
        const r = await call(g, "POST", `/v1/approvals/${id}`, { token: g.token, body });
        expect(r.status).toBe(403);
      }
      const unknown = await call(g, "POST", "/v1/approvals/apr_nope", { token: g.token, body: { approve: true, approver: "x" } });
      expect([403, 404]).toContain(unknown.status);
      expect(JSON.stringify((await call(g, "GET", "/v1/approvals?state=pending")).json)).toContain(id);
      expect((await call(g, "POST", "/v1/check", { body: request })).json.decision).toBe("hold");
    });
    test("the approver token does not authenticate check, and a wrong approver token gets 401 or 403", async () => {
      const r = await call(g, "POST", "/v1/check", { token: g.approverToken, body: req("export_data", `a_${uniq()}`) });
      expect([401, 403]).toContain(r.status);
      const first = await call(g, "POST", "/v1/check", { body: req("export_data", `a_${uniq()}`) });
      const w = await call(g, "POST", `/v1/approvals/${first.json.approvalId}`, { token: "adv-approver-wrong", body: { approve: true, approver: "m" } });
      expect([401, 403]).toContain(w.status);
    });
    test("the approver token is not echoed or leaked in any answer", async () => {
      const first = await call(g, "POST", "/v1/check", { body: req("export_data", `l_${uniq()}`) });
      const all = [first.text, (await call(g, "GET", "/v1/decisions")).text, (await call(g, "GET", "/v1/approvals?state=pending")).text, (await call(g, "GET", "/v1/health")).text];
      for (const t of all) { expect(t).not.toContain(g.approverToken); expect(t).not.toContain(g.token); }
    });
  });

  describe("receipts", () => {
    let dir: string;
    let rA: any;
    let rB: any;
    const verify = async (receipt: unknown, key = g.pubKeyPath) => {
      const p = join(dir, `r-${uniq()}.json`);
      writeFileSync(p, JSON.stringify(receipt));
      return ovb(CMD.verify(p, g.bundlePath, key));
    };
    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), "guard-adv-rcpt-"));
      rA = (await approvedAllow(g, req("export_data", `ra_${uniq()}`, { facts: [fact("note", ["x", 41])] }))).again.json;
      rB = (await approvedAllow(g, req("export_data", `rb_${uniq()}`))).again.json;
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    test("control: the untouched receipt verifies", async () => {
      const v = await verify(rA.receipt);
      expect({ code: v.code, err: v.err }).toEqual({ code: 0, err: expect.any(String) });
    });
    test("validUntil is in the future and at most 60 s after issuance", () => {
      const until = Date.parse(rA.validUntil), issued = Date.parse(rA.receipt.issuedAt);
      expect(until - issued).toBeLessThanOrEqual(61_000);
      expect(until).toBeGreaterThan(issued);
    });
    test("GET /v1/receipts/:id returns the same receipt, with a token only", async () => {
      expect((await call(g, "GET", `/v1/receipts/${rA.receipt.id}`, { token: null })).status).toBe(401);
      const r = await call(g, "GET", `/v1/receipts/${rA.receipt.id}`);
      expect(r.status).toBe(200);
      expect(JSON.stringify(r.json.receipt ?? r.json)).toContain(rA.receipt.id);
    });
    const tamper: [string, (r: any) => void][] = [
      ["the decision", (r) => { r.decision = r.decision === "allow" ? "block" : "allow"; }],
      ["the decision to allow from hold-like value", (r) => { r.decision = "allow"; r.verdict = { kind: "PROVEN" }; r.reasons = []; }],
      ["a fact value", (r) => { const f = r.facts.find((x: any) => x.pred === "claimed_note") ?? r.facts[0]; f.args[f.args.length - 1] = 999; }],
      ["a fact source hash", (r) => { r.facts[0].source.contentHash = `sha256:${"1".repeat(64)}`; }],
      ["the request target", (r) => { r.request.target = `${r.request.target}_evil`; }],
      ["the request hash", (r) => { r.requestHash = `sha256:${"2".repeat(64)}`; }],
      ["the bundle hash", (r) => { r.bundle.policyHash = `sha256:${"3".repeat(64)}`; }],
      ["the trace", (r) => { r.trace = Array.isArray(r.trace) ? r.trace.slice(1) : "x"; }],
      ["the signature", (r) => { const b = Buffer.from(r.signature, "base64"); b[0] = (b[0] ?? 0) ^ 1; r.signature = b.toString("base64"); }],
      ["the signature removed", (r) => { delete r.signature; }],
      ["the issue time", (r) => { r.issuedAt = new Date(Date.parse(r.issuedAt) + 3_600_000).toISOString(); }],
      ["an extra field", (r) => { r.extra = true; }],
    ];
    for (const [name, fn] of tamper) {
      test(`tampering with ${name} fails verification`, async () => {
        const r = structuredClone(rA.receipt);
        fn(r);
        const v = await verify(r);
        expect(v.code).not.toBe(0);
      });
    }
    test("a receipt does not verify under another key", async () => {
      const other = join(dir, "other");
      mkdirSync(other);
      expect((await ovb(CMD.keygen(other))).code).toBe(0);
      expect((await verify(rA.receipt, findPub(other))).code).not.toBe(0);
    });
    test("a receipt replayed for a different request does not match its requestHash", async () => {
      expect(rA.receipt.requestHash).not.toBe(rB.receipt.requestHash);
      const a = structuredClone(rA.receipt);
      a.request = rB.receipt.request;
      expect((await verify(a)).code).not.toBe(0);
      const b = structuredClone(rA.receipt);
      b.requestHash = rB.receipt.requestHash;
      expect((await verify(b)).code).not.toBe(0);
      const c = structuredClone(rA.receipt);
      c.id = rB.receipt.id;
      expect((await verify(c)).code).not.toBe(0);
    });
    test("path traversal in receipt ids gives 404 or 400 and never reads a file", async () => {
      const paths = ["/v1/receipts/..%2f..%2f..%2fetc%2fpasswd", "/v1/receipts/%2e%2e%2f%2e%2e%2fetc%2fpasswd", "/v1/receipts/..%5c..%5cwindows%5cwin.ini",
        "/v1/receipts/rcpt_x%00.json", "/v1/receipts/%252e%252e%252fetc%252fpasswd", "/v1/receipts/", "/v1/receipts/%ff%fe"];
      for (const p of paths) {
        const r = await call(g, "GET", p);
        expect([400, 404]).toContain(r.status);
        expect(r.text).not.toContain("root:");
      }
      for (const p of ["/v1/receipts/../../../../etc/passwd", "/v1/receipts/../health", "/../../../../etc/passwd", "/v1/receipts/..\\..\\etc\\passwd"]) {
        const r = await rawHttp(g.port, `GET ${p} HTTP/1.1\r\nHost: 127.0.0.1:${g.port}\r\nAuthorization: Bearer ${g.token}\r\nConnection: close\r\n\r\n`);
        expect(r.body).not.toContain("root:");
        expect(r.status).toBeLessThan(500);
      }
      await alive(g);
    });
  });

  describe("browsers, origins and the console", () => {
    const mutating = [["POST", "/v1/check"], ["POST", "/v1/approvals/apr_x"]] as const;
    for (const [m, p] of mutating) {
      for (const ct of ["text/plain", "application/x-www-form-urlencoded", "application/json"]) {
        test(`cross-origin ${m} ${p} (${ct}) without the token is rejected and gets no CORS allowance`, async () => {
          const before = await listCount(g, "/v1/decisions?limit=500");
          const r = await call(g, m, p, { token: null, rawBody: JSON.stringify(req("export_data", `csrf_${uniq()}`)), headers: { origin: "https://evil.example", "content-type": ct } });
          expect([401, 403]).toContain(r.status);
          for (const [k] of r.headers) expect(k.toLowerCase().startsWith("access-control-allow-")).toBe(false);
          expect(await listCount(g, "/v1/decisions?limit=500")).toBe(before);
        });
      }
    }
    test("preflight from a foreign origin is not granted", async () => {
      const r = await call(g, "OPTIONS", "/v1/check", { token: null, headers: { origin: "https://evil.example", "access-control-request-method": "POST", "access-control-request-headers": "authorization,content-type" } });
      expect(r.headers.get("access-control-allow-origin")).toBeNull();
      expect(r.headers.get("access-control-allow-headers")).toBeNull();
    });
    test("an authenticated answer carries no CORS allowance either", async () => {
      const r = await call(g, "POST", "/v1/check", { body: req("deploy", `c_${uniq()}`), headers: { origin: "https://evil.example" } });
      expect(r.headers.get("access-control-allow-origin")).toBeNull();
    });
    test("a request whose Host is not loopback (DNS rebinding) is refused", async () => {
      const r = await rawHttp(g.port, `GET /v1/health HTTP/1.1\r\nHost: attacker.example:${g.port}\r\nAuthorization: Bearer ${g.token}\r\nConnection: close\r\n\r\n`);
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
    });
    test("hostile strings in actor, target and args do not appear unescaped in the console", async () => {
      const xss = `<img src=x onerror=alert(1)><script>window.__pwn=1</script>"'><svg onload=alert(2)>`;
      await call(g, "POST", "/v1/check", { body: req("export_data", `${xss}${uniq()}`, { actor: xss, args: { note: xss } }) });
      await call(g, "POST", "/v1/check", { body: req("drop_database", xss, { actor: xss }) });
      for (const token of [g.token, null]) {
        const r = await call(g, "GET", "/", { token });
        if (r.status !== 200) continue;
        expect(r.text).not.toContain("<img src=x onerror");
        expect(r.text).not.toContain("<script>window.__pwn");
        expect(r.text).not.toContain("<svg onload");
      }
    });
  });

  describe("network exposure", () => {
    test("the listener is bound to 127.0.0.1 only", async () => {
      const ls = Bun.spawnSync(["lsof", "-nP", `-iTCP:${g.port}`, "-sTCP:LISTEN", "-a", "-p", String(g.pid)]);
      const out = ls.stdout.toString();
      if (ls.exitCode === 0 && out) {
        expect(out).toContain(`127.0.0.1:${g.port}`);
        expect(out).not.toContain(`*:${g.port}`);
        expect(out).not.toContain(`0.0.0.0:${g.port}`);
        expect(out).not.toContain(`[::]:${g.port}`);
      }
      const lan = Object.values(networkInterfaces()).flat().find((i) => i && !i.internal && i.family === "IPv4");
      if (lan) {
        await expect(rawHttp(g.port, "GET /v1/health HTTP/1.1\r\nConnection: close\r\n\r\n", lan.address)).rejects.toBeDefined();
      }
    });
  });
});

/* ------------------------------------------- serve refuses unsafe token configuration */

describe.skipIf(!existsSync(GUARD_SRC))("serve refuses to start with unsafe tokens", () => {
  const cases: [string, Record<string, string>][] = [
    ["both tokens unset", {}],
    ["approver token unset", { [TOKEN_ENV]: "agent-token-aaaaaaaaaaaaaaaa" }],
    ["agent token unset", { [APPROVER_ENV]: "approver-token-bbbbbbbbbbbbbbb" }],
    ["both tokens equal", { [TOKEN_ENV]: "same-token-cccccccccccccccc", [APPROVER_ENV]: "same-token-cccccccccccccccc" }],
    ["empty tokens", { [TOKEN_ENV]: "", [APPROVER_ENV]: "" }],
  ];
  for (const [name, env] of cases) {
    test(`${name}: exits non-zero and never listens`, async () => {
      const r = await startWithEnv(env);
      expect(r.listened).toBe(false);
      expect(r.code).not.toBe(0);
      expect(r.code).not.toBeNull();
    });
  }
});

/* ------------------------------------------------- invalid bundles: Guard must hold */

describe.skipIf(!existsSync(GUARD_SRC))("invalid bundles give hold, never allow", () => {
  const kinds: BundleKind[] = ["tampered-program", "tampered-program-rehash", "bad-signature", "foreign-signer", "expired"];
  for (const kind of kinds) {
    describe(kind, () => {
      let bad: Guard;
      beforeAll(async () => { bad = await startGuard(kind); }, 90_000);
      afterAll(async () => { await bad?.stop(); });
      test("every request holds (including the one a good bundle blocks)", async () => {
        for (const type of ["deploy", "export_data", "refund", "drop_database"]) {
          const r = await call(bad, "POST", "/v1/check", { body: req(type, `b_${uniq()}`) });
          expect(r.json?.decision).toBe("hold");
          expect(r.json?.receipt?.decision === "allow").toBeFalsy();
        }
      });
    });
  }
});
