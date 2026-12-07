/**
 * Guard's HTTP API (GUARD.md section 4), on Bun.serve, bound to 127.0.0.1 only.
 *
 *   POST /v1/check                 decide a request
 *   POST /v1/approvals/:id         { "approve": true|false, "approver": "maria" }
 *   GET  /v1/approvals?state=pending
 *   GET  /v1/receipts/:id          the signed receipt
 *   GET  /v1/receipts/:id/verify   Guard's own replay of it (extension)
 *   GET  /v1/receipts/:id/graph    its answer graph as SVG (extension)
 *   GET  /v1/decisions?limit=50
 *   POST /v1/decisions/:id/override  { "reason": "...", "by": "maria" }  (approver token only)
 *   GET  /v1/health
 *   GET  /v1/link                  the link to Snayu Cloud: status, outbox size, refusals
 *   GET  /                         the console (no data; it calls /v1 with the token you enter)
 *
 * Two credentials (finding R1: one token would let a prompt-injected agent approve its own held
 * request). The agent token may check and read; the approver token may read and is the only
 * one that may approve or deny; it may not check. Requests whose Host is not loopback get 421 (the agent token gets 403). Tokens are compared in constant
 * time. The approver name in an approval body is a label, not an identity. Bodies are limited
 * to 256 KB and 32 levels of nesting. No CORS headers are sent.
 */

import { timingSafeEqual } from "node:crypto";
import type { Server } from "bun";
import { programFromJson, programText } from "../canon.ts";
import { checkJson } from "../checker.ts";
import { answerGraph, svg } from "../graph/index.ts";
import { Atom } from "../program.ts";
import { Sym } from "../terms.ts";
import { loads } from "../trace.ts";
import { consolePage } from "./console.ts";
import { buildProgram, parseRequest } from "./derive.ts";
import type { Guard } from "./guard.ts";
import { type Receipt, verifyReceipt } from "./receipt.ts";
import { BadRequest, isRecord, jsonDepth } from "./util.ts";

export const MAX_BODY = 256 * 1024;
export const MAX_DEPTH = 32;
export const DEFAULT_PORT = 7341;

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
const error = (status: number, message: string) => json({ error: message }, status);

const digest = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest();

export function tokenMatches(given: string | null, token: string): boolean {
  if (given === null || !token) return false;
  return timingSafeEqual(digest(given), digest(token));
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function readJson(req: Request): Promise<unknown> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > MAX_BODY) throw new HttpError(413, `body larger than ${MAX_BODY} bytes`);
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MAX_BODY) throw new HttpError(413, `body larger than ${MAX_BODY} bytes`);
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buf));
  } catch {
    throw new HttpError(400, "body is not valid JSON");
  }
  if (jsonDepth(v, MAX_DEPTH) > MAX_DEPTH) throw new HttpError(400, `JSON nested deeper than ${MAX_DEPTH}`);
  return v;
}

/** The atom that explains a decision: the first forbidding or approval reason, else `allowed(A)`. */
export function graphQuestion(r: Receipt): Atom {
  const a = new Sym(r.action);
  const reason = r.reasons.find((x) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(x) && !["inconsistent", "not_allowed", "approval_denied", "budget"].includes(x));
  if (r.decision === "block" && reason) return new Atom("forbidden", [a, new Sym(reason)]);
  if (r.decision === "hold" && r.approvalId && reason) return new Atom("needs_approval", [a, new Sym(reason)]);
  return new Atom("allowed", [a]);
}

/** The answer graph explaining a stored receipt's decision, replayed through the checker. */
function receiptGraph(guard: Guard, id: string): string | null {
  const r = guard.store.receipt(id);
  if (!r) return null;
  const policy = programFromJson(guard.bundle.program);
  const program = buildProgram(policy, r.action, parseRequest(r.request), r.facts);
  const model = checkJson(programText(program), r.trace);
  const run = { trace: loads(r.trace), model, blocked: [] };
  return svg(answerGraph(run, graphQuestion(r)).graph);
}

export interface Tokens {
  /** The agent's token: check and read. */
  agent: string;
  /** The approver's token: read, approve and deny. */
  approver: string;
}

/** Refuse a token pair that would let one credential do both jobs. */
export function checkTokens(t: Tokens): string | null {
  if (!t.agent) return "the agent token is empty";
  if (!t.approver) return "the approver token is empty";
  if (t.agent === t.approver) return "the agent and approver tokens are the same";
  return null;
}

/** A person's name as recorded with an approval or an override: a label, not an identity. */
const NAME = /^[A-Za-z0-9_.@-]{1,100}$/;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function handler(guard: Guard, tokens: Tokens) {
  const bad = checkTokens(tokens);
  if (bad) throw new Error(`refusing to serve: ${bad}`);
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const path = url.pathname;
    // DNS rebinding: a page on another name that resolves to 127.0.0.1 must not reach Guard
    const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "").toLowerCase();
    if (!LOOPBACK_HOSTS.has(host)) return error(421, "Host must be 127.0.0.1, localhost or [::1]");
    try {
      if (path === "/" && req.method === "GET") {
        const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
        return new Response(consolePage(nonce), {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
            "x-frame-options": "DENY",
            "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src blob:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
          },
        });
      }
      if (!path.startsWith("/v1/")) return error(404, "not found");
      const auth = req.headers.get("authorization");
      const given = auth?.startsWith("Bearer ") ? auth.slice(7) : null;
      const isApprover = tokenMatches(given, tokens.approver);
      const isAgent = tokenMatches(given, tokens.agent);
      if (!isApprover && !isAgent) return new Response(JSON.stringify({ error: "missing or wrong bearer token" }), { status: 401, headers: { ...JSON_HEADERS, "www-authenticate": "Bearer" } });

      if (path === "/v1/check") {
        if (req.method !== "POST") return error(405, "POST only");
        // least privilege: a person's approver token is for approving, not for agent requests
        if (!isAgent) return error(403, "checking needs the agent token, not the approver token");
        const body = await readJson(req);
        const d = await guard.check(body);
        const { request: _r, wouldBe: _w, ...out } = d;
        return json(out);
      }
      if (path === "/v1/health" && req.method === "GET") {
        const problems = await guard.bundleProblems();
        const m = guard.bundle.manifest;
        return json({ ok: problems.length === 0, bundle: { name: m?.name, version: m?.version, policyHash: m?.policyHash, expiresAt: m?.expiresAt, problems }, guardKeyId: guard.key.keyId, guardPublicKey: guard.key.publicKey });
      }
      if (path === "/v1/link" && req.method === "GET") {
        return json(guard.linkStatus ? guard.linkStatus() : { enabled: false });
      }
      if (path === "/v1/decisions" && req.method === "GET") {
        const limit = Number(url.searchParams.get("limit") ?? "50");
        return json({ decisions: guard.store.decisions(Number.isInteger(limit) ? limit : 50) });
      }
      if (path === "/v1/approvals" && req.method === "GET") {
        const state = url.searchParams.get("state");
        if (state !== null && !["pending", "approved", "denied"].includes(state)) return error(400, "state must be pending, approved or denied");
        return json({ approvals: guard.store.approvals((state ?? undefined) as "pending" | undefined) });
      }
      const apr = /^\/v1\/approvals\/(apr_[0-9a-f]{16})$/.exec(path);
      if (apr) {
        if (req.method === "GET") {
          const row = guard.store.approval(apr[1]!);
          return row ? json({ approval: row }) : error(404, "no such approval");
        }
        if (req.method !== "POST") return error(405, "GET or POST");
        if (!isApprover) return error(403, "approving or denying needs the approver token, not the agent token");
        const body = await readJson(req);
        if (!isRecord(body) || typeof body.approve !== "boolean" || typeof body.approver !== "string" || !NAME.test(body.approver)) {
          return error(400, 'body must be { "approve": true|false, "approver": "name" } (name: letters, digits, _ . @ -)');
        }
        const pending = guard.store.approval(apr[1]!);
        if (!pending) return error(404, "no such approval");
        // CONTRACT 8.11: on a passkey route only a passkey approval through Snayu Cloud counts
        if (guard.config.link?.requirePasskey.includes(pending.request.type)) return error(403, `route ${pending.request.type} requires a passkey approval in Snayu Cloud; the approver token cannot approve or deny it`);
        const { row, changed } = guard.store.decideApproval(apr[1]!, body.approve, body.approver);
        return changed ? json({ approval: row }) : json({ error: `already ${row!.state}`, approval: row }, 409);
      }
      const ov = /^\/v1\/decisions\/([1-9][0-9]{0,15})\/override$/.exec(path);
      if (ov) {
        if (req.method !== "POST") return error(405, "POST only");
        if (!isApprover) return error(403, "overriding needs the approver token, not the agent token");
        const body = await readJson(req);
        if (!isRecord(body) || typeof body.reason !== "string" || !body.reason.trim() || body.reason.length > 1000 || typeof body.by !== "string" || !NAME.test(body.by)) {
          return error(400, 'body must be { "reason": "why the decision was wrong" (1-1000 characters), "by": "name" } (name: letters, digits, _ . @ -)');
        }
        const r = guard.store.addOverride(Number(ov[1]), body.reason.trim(), body.by);
        if (!r.row) return error(404, "no such decision");
        return r.changed ? json({ decision: r.row }) : json({ error: r.error, decision: r.row }, 409);
      }
      const rc = /^\/v1\/receipts\/(rcpt_[0-9a-f]{16})(\/verify|\/graph)?$/.exec(path);
      if (rc && req.method === "GET") {
        const r = guard.store.receipt(rc[1]!);
        if (!r) return error(404, "no such receipt");
        if (!rc[2]) return json(r);
        if (rc[2] === "/verify") return json(await verifyReceipt(r, guard.bundle, guard.key.publicKey));
        const s = receiptGraph(guard, rc[1]!);
        return new Response(s, { headers: { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" } });
      }
      return error(404, "not found");
    } catch (e) {
      if (e instanceof HttpError) return error(e.status, e.message);
      if (e instanceof BadRequest) return error(400, e.message);
      return error(500, e instanceof Error ? e.message : String(e));
    }
  };
}

/**
 * Serve on 127.0.0.1 (default). `hostname` "0.0.0.0" is for a container whose port is published
 * on the host's loopback only (docker run -p 127.0.0.1:7341:7341); the Host check above still
 * refuses any name but 127.0.0.1, localhost and [::1].
 */
export function serve(guard: Guard, tokens: Tokens, port = DEFAULT_PORT, hostname = "127.0.0.1"): Server<undefined> {
  const fetch = handler(guard, tokens);
  return Bun.serve({
    hostname,
    port,
    maxRequestBodySize: MAX_BODY + 1024,
    fetch,
    error: (e) => error(500, e.message),
  });
}
