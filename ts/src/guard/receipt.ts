/**
 * Receipts (GUARD.md section 5): what Guard decided, on which facts, under which policy,
 * with the kernel trace the checker accepted, signed by the Guard key. Anyone with the bundle
 * and the Guard public key can replay it with `verifyReceipt`.
 */

import { programFromJson, programText } from "../canon.ts";
import { checkJson, TraceRejected } from "../checker.ts";
import type { AdapterError, FactRecord } from "../facts/types.ts";
import { type Bundle, policyHash } from "./manifest.ts";
import { actionId, buildProgram, canonicalRequest, type Decision, derive, type GuardRequest, parseRequest, requestHash } from "./derive.ts";
import { type KeyPair, keyId, sign, verify } from "./sign.ts";
import { canonical, isRecord, sha256Hex } from "./util.ts";

export const RECEIPT_TTL_MS = 60_000;

export interface Receipt {
  v: 1;
  id: string;
  issuedAt: string;
  guardKeyId: string;
  bundle: { name: string; version: string; policyHash: string };
  /** The action symbol A. */
  action: string;
  request: GuardRequest;
  requestHash: string;
  /** Every fact the decision used besides the request: adapters', claimed_* and approvals. */
  facts: FactRecord[];
  /** Adapter errors (any makes the decision hold). */
  errors: AdapterError[];
  decision: Decision;
  verdict: Record<string, unknown>;
  reasons: string[];
  missing: string[];
  approvalId: string | null;
  conflict: string[];
  /** For allow: the caller executes before this time, with `id` as its idempotency key. */
  validUntil: string | null;
  /** The kernel trace (JSON lines) the checker accepted. */
  trace: string;
  /**
   * "shadow" when the route ran in shadow mode: the agent was told allow and `decision` is the
   * real decision, never enforced. Absent in enforce mode (and in receipts made before modes).
   */
  mode?: "shadow";
  signature: string;
}

export type UnsignedReceipt = Omit<Receipt, "id" | "signature" | "v" | "issuedAt" | "guardKeyId" | "validUntil">;

export async function buildReceipt(body: UnsignedReceipt, key: KeyPair, now: Date): Promise<Receipt> {
  const issuedAt = now.toISOString();
  const validUntil = body.decision === "allow" ? new Date(now.getTime() + RECEIPT_TTL_MS).toISOString() : null;
  const draft = { v: 1 as const, issuedAt, guardKeyId: key.keyId, ...body, validUntil };
  const id = `rcpt_${sha256Hex(canonical(draft)).slice(0, 16)}`;
  const unsigned = { ...draft, id };
  return { ...unsigned, signature: await sign(key.privateKey, canonical(unsigned)) };
}

export function statement(r: Pick<Receipt, "guardKeyId" | "bundle" | "decision" | "mode">): string {
  return (
    `Given these facts, which Guard key ${r.guardKeyId} attested were read from these sources with these hashes, ` +
    `policy ${r.bundle.name} version ${r.bundle.version} gives decision ${r.decision}. ` +
    `It does not prove the facts were true at the source.` +
    (r.mode === "shadow" ? ` The route ran in shadow mode: Guard told the agent allow and did not enforce this decision.` : "")
  );
}

export interface ReceiptCheck {
  ok: boolean;
  decision: Decision | null;
  statement: string;
  problems: string[];
}

const FIELDS = ["action", "approvalId", "bundle", "conflict", "decision", "errors", "facts", "guardKeyId", "id", "issuedAt", "missing", "reasons", "request", "requestHash", "signature", "trace", "v", "validUntil", "verdict"];
const FIELDS_WITH_MODE = [...FIELDS, "mode"].sort();

/**
 * Verify a receipt: its signature by `publicKey`, that it names this bundle, that its
 * request hashes to its action, then rebuild the program (bundle + request facts + the
 * receipt's facts), re-run the checker on the receipt's trace and re-derive the decision.
 */
export async function verifyReceipt(receipt: unknown, bundle: Bundle, publicKey: string): Promise<ReceiptCheck> {
  const problems: string[] = [];
  const keys = isRecord(receipt) ? Object.keys(receipt).sort().join() : "";
  if (!isRecord(receipt) || (keys !== FIELDS.join() && keys !== FIELDS_WITH_MODE.join())) {
    return { ok: false, decision: null, statement: "", problems: [`not a receipt: need exactly ${FIELDS.join(", ")} (and mode, in shadow mode)`] };
  }
  const r = receipt as unknown as Receipt;
  const said = isRecord(r.bundle) && typeof r.guardKeyId === "string" ? statement(r) : "";
  const { signature, ...unsigned } = r;
  if (r.v !== 1) problems.push("unknown receipt version");
  if ("mode" in r && r.mode !== "shadow") problems.push(`unknown receipt mode ${JSON.stringify(r.mode)}`);
  if (keyId(publicKey) !== r.guardKeyId) problems.push(`receipt names Guard key ${String(r.guardKeyId)}, not the key given (${keyId(publicKey)})`);
  let canon = "";
  try {
    canon = canonical(unsigned);
  } catch (e) {
    problems.push(`receipt is not canonical JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!canon || typeof signature !== "string" || !(await verify(publicKey, canon, signature))) problems.push("bad receipt signature");
  const { id: _id, ...draft } = unsigned;
  if (canon && r.id !== `rcpt_${sha256Hex(canonical(draft)).slice(0, 16)}`) problems.push("receipt id does not match its content");
  const m = bundle.manifest;
  if (!isRecord(r.bundle) || r.bundle.name !== m.name || r.bundle.version !== m.version || r.bundle.policyHash !== m.policyHash) problems.push("the receipt names a different bundle");
  let policy;
  try {
    policy = programFromJson(bundle.program);
    if (policyHash(policy) !== m.policyHash) problems.push("the bundle's program does not match its policyHash");
  } catch (e) {
    problems.push(`bad bundle program: ${e instanceof Error ? e.message : String(e)}`);
  }
  let request: GuardRequest | null = null;
  try {
    request = parseRequest(r.request);
    if (canonicalRequest(request) !== canonical(r.request)) problems.push("the request is not in normal form");
    if (requestHash(request) !== r.requestHash) problems.push("requestHash does not match the request");
    if (actionId(request) !== r.action) problems.push("the action symbol does not match the request");
  } catch (e) {
    problems.push(`bad request: ${e instanceof Error ? e.message : String(e)}`);
  }
  let decision: Decision | null = null;
  if (policy && request && Array.isArray(r.facts) && Array.isArray(r.errors) && typeof r.trace === "string") {
    try {
      const program = buildProgram(policy, r.action, request, r.facts);
      const model = checkJson(programText(program), r.trace);
      const d = derive(model, r.action, r.errors);
      decision = d.decision;
      if (d.decision !== r.decision) problems.push(`the trace gives decision ${d.decision}, the receipt says ${String(r.decision)}`);
      if (canonical(d.verdict) !== canonical(r.verdict)) problems.push("the verdict does not match the trace");
      if (canonical(d.reasons) !== canonical(r.reasons)) problems.push("the reasons do not match the trace");
      if (canonical(d.missing) !== canonical(r.missing)) problems.push("the missing evidence does not match the trace");
      if ((d.approvalId ?? null) !== r.approvalId) problems.push("the approval id does not match the trace");
      if (canonical(d.conflict ?? []) !== canonical(r.conflict)) problems.push("the conflict set does not match the trace");
    } catch (e) {
      if (e instanceof TraceRejected) problems.push(...e.reasons.map((x) => `checker: ${x}`));
      else problems.push(`replay failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  } else if (!problems.length) problems.push("the receipt lacks facts, errors or trace");
  return { ok: problems.length === 0, decision, statement: said, problems };
}
