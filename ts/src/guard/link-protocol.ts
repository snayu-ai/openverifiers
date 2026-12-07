/**
 * The link between Guard and Snayu Cloud (CONTRACT section 2; docs/LINK.md): the wire types,
 * and the pure half of Guard's approval acceptance rules. Browser-safe (no file IO, no
 * runtime APIs), so the cloud imports the same types and builds the same passkey challenge.
 */

import type { Decision, GuardRequest } from "./derive.ts";
import type { Receipt } from "./receipt.ts";
import { keyId, verify } from "./sign.ts";
import { b64url, canonical, isRecord, sha256, unb64, unb64url } from "./util.ts";
import { EDDSA, ES256, type RelyingParty, verifyAssertion } from "./webauthn.ts";

export type LinkMode = "shadow" | "enforce";

export interface LinkDecision {
  /** Guard's own id for the decision; the cloud is idempotent on (guardId, localId). */
  localId: string;
  at: string;
  action: string;
  kind: string;
  type: string;
  target: string;
  actor: string;
  /** What Guard told the agent (allow, in shadow mode). */
  decision: Decision;
  mode: LinkMode;
  /** The real decision; equals `decision` in enforce mode. */
  wouldBe: Decision;
  /** The real decision's reasons and missing evidence. */
  reasons: string[];
  missing: string[];
  approvalId: string | null;
  receiptId: string | null;
  ms: number;
}

export interface LinkApprovalRequest {
  id: string;
  action: string;
  request: GuardRequest;
  reasons: string[];
  createdAt: string;
}

export interface LinkItem {
  decision: LinkDecision;
  receipt?: Receipt;
  approval?: LinkApprovalRequest;
}

export interface HelloRequest {
  guardKeyId: string;
  guardPublicKey: string;
  version: string;
  bundle: { name: string; version: string; policyHash: string } | null;
  adapters: string[];
  routes: Record<string, LinkMode>;
  /** What this Guard will apply from the cloud (CONTRACT 8.14). */
  capabilities: { remoteModes: boolean; remoteBundles: boolean; requirePasskey: string[] };
}

/** An approval decided locally with the approver token, reported so the cloud closes it (CONTRACT 8.15). */
export interface ApprovalStateItem {
  approvalId: string;
  action: string;
  state: "approved" | "denied";
  decidedAt: string;
  approver: string;
  source: "local";
}

export interface HelloAnswer {
  guardId: string;
  projectId: string;
  routes: Record<string, LinkMode>;
  approvalKey: string;
  approvalKeyId: string;
  pollSeconds: number;
}

export interface AdapterHealth {
  name: string;
  lastOkAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  /** Facts the adapter reported on its last successful call. */
  facts: number;
}

export interface Approver {
  id: string;
  name: string;
  email: string;
}

export interface WebAuthnProof {
  /** base64url */
  credentialId: string;
  /** SPKI DER, base64 */
  publicKey: string;
  /** -7 (ES256) or -8 (EdDSA) */
  alg: number;
  /** base64url */
  authenticatorData: string;
  /** base64url */
  clientDataJSON: string;
  /** base64url (DER for ES256) */
  signature: string;
}

export interface SignedApproval {
  approvalId: string;
  action: string;
  approve: boolean;
  approver: Approver;
  reason: string | null;
  decidedAt: string;
  keyId: string;
  /** The key id of the Guard this approval is for (CONTRACT 8.2): binds it to one Guard. */
  guardKeyId: string;
  /** Ed25519 by the cloud's approval key over canonical(signedFields(this)), base64. */
  signature: string;
  webauthn?: WebAuthnProof;
}

/** A passkey an approver registered, as exported by the cloud into the customer's approverKeysFile. */
export interface ApproverKey {
  credentialId: string;
  publicKey: string;
  alg: number;
  /** When given, the approval's approver.id must be this. */
  userId?: string;
  name?: string;
  email?: string;
}

/** The fields the cloud's signature (and the passkey challenge) cover. */
export function signedFields(a: Omit<SignedApproval, "signature" | "webauthn">): Record<string, unknown> {
  return { approvalId: a.approvalId, action: a.action, approve: a.approve, approver: a.approver, reason: a.reason, decidedAt: a.decidedAt, keyId: a.keyId, guardKeyId: a.guardKeyId };
}

/** The bytes the cloud signs: canonical JSON of the signed fields. */
export function approvalMessage(a: Omit<SignedApproval, "signature" | "webauthn">): string {
  return canonical(signedFields(a));
}

/** The WebAuthn challenge for an approval: base64url(sha256(canonical(signed fields))). */
export function approvalChallenge(a: Omit<SignedApproval, "signature" | "webauthn">): string {
  return b64url(sha256(approvalMessage(a)));
}

const APPROVAL_KEYS = ["action", "approvalId", "approve", "approver", "decidedAt", "guardKeyId", "keyId", "reason", "signature"];
const WEBAUTHN_KEYS = ["alg", "authenticatorData", "clientDataJSON", "credentialId", "publicKey", "signature"];

/** Shape check of a SignedApproval from the network. Returns the problem, or null. */
export function approvalShapeProblem(x: unknown): string | null {
  if (!isRecord(x)) return "not an object";
  const keys = Object.keys(x).filter((k) => k !== "webauthn").sort();
  if (keys.join() !== APPROVAL_KEYS.join()) return `need exactly the fields ${APPROVAL_KEYS.join(", ")} (and webauthn)`;
  if (typeof x.approvalId !== "string" || !/^apr_[0-9a-f]{16}$/.test(x.approvalId)) return "bad approvalId";
  if (typeof x.action !== "string" || !/^a_[0-9a-f]{16}$/.test(x.action)) return "bad action";
  if (typeof x.approve !== "boolean") return "approve must be true or false";
  const p = x.approver;
  if (!isRecord(p) || Object.keys(p).sort().join() !== "email,id,name" || typeof p.id !== "string" || !p.id || typeof p.name !== "string" || typeof p.email !== "string") return "approver must be { id, name, email }";
  if (x.reason !== null && typeof x.reason !== "string") return "reason must be a string or null";
  if (typeof x.decidedAt !== "string" || Number.isNaN(Date.parse(x.decidedAt))) return "bad decidedAt";
  if (typeof x.keyId !== "string" || typeof x.signature !== "string") return "bad keyId or signature";
  if (typeof x.guardKeyId !== "string" || !/^[0-9a-f]{16}$/.test(x.guardKeyId)) return "bad guardKeyId";
  if (x.webauthn !== undefined) {
    const w = x.webauthn;
    if (!isRecord(w) || Object.keys(w).sort().join() !== WEBAUTHN_KEYS.join()) return `webauthn needs exactly ${WEBAUTHN_KEYS.join(", ")}`;
    if (w.alg !== ES256 && w.alg !== EDDSA) return "webauthn.alg must be -7 or -8";
    for (const k of WEBAUTHN_KEYS) if (k !== "alg" && typeof w[k] !== "string") return `webauthn.${k} must be a string`;
  }
  return null;
}

/** The pending approval an incoming one must match, as Guard stores it. */
export interface PendingApproval {
  action: string;
  state: string;
  /** The request type (route), for requirePasskey. */
  type: string;
  /** When Guard held the action (an approval cannot be decided before it). */
  createdAt: string;
}

export interface AcceptOptions {
  /** The cloud's Ed25519 approval key, pinned in Guard's config (never learned from the network). */
  cloudApprovalKey: string;
  /** This Guard's own key id: an approval for another Guard is refused. */
  guardKeyId: string;
  pending: (approvalId: string) => PendingApproval | null;
  /** Route types whose approvals need a passkey assertion. */
  requirePasskey: readonly string[];
  /** The customer-owned approver keys (read when needed). Throwing refuses the approval. */
  approverKeys: () => readonly ApproverKey[];
  /** The console's WebAuthn RP id and origins (from Guard's config); required for passkey routes. */
  relyingParty: RelyingParty | null;
}

/**
 * `label`: on a passkey route, who approved according to the customer's keys file
 * (`email ?? name ?? userId`), never the cloud's word (CONTRACT 8.5).
 */
export type AcceptResult = { ok: true; approval: SignedApproval; label?: string } | { ok: false; reason: string };

/**
 * Guard's rules for an approval from the cloud (CONTRACT section 2): the signature verifies
 * with the pinned key; the action matches a pending approval; for a route type in
 * `requirePasskey`, the WebAuthn assertion verifies against a key in the approver keys file
 * and signs the challenge of these exact fields. Anything else is refused.
 */
export async function acceptApproval(x: unknown, o: AcceptOptions): Promise<AcceptResult> {
  const refuse = (reason: string): AcceptResult => ({ ok: false, reason });
  const shape = approvalShapeProblem(x);
  if (shape) return refuse(`malformed approval: ${shape}`);
  const a = x as unknown as SignedApproval;
  const pinnedId = keyId(o.cloudApprovalKey);
  if (a.keyId !== pinnedId) return refuse(`signed with key ${a.keyId}, not the pinned cloud approval key ${pinnedId}`);
  if (!(await verify(o.cloudApprovalKey, approvalMessage(a), a.signature))) return refuse("bad signature (not by the pinned cloud approval key)");
  if (a.guardKeyId !== o.guardKeyId) return refuse(`approval is for Guard ${a.guardKeyId}, not this Guard (${o.guardKeyId})`);
  const p = o.pending(a.approvalId);
  if (!p) return refuse(`no approval ${a.approvalId} is known to this Guard`);
  if (p.action !== a.action) return refuse(`approval ${a.approvalId} is for action ${p.action}, not ${a.action}`);
  if (p.state !== "pending") return refuse(`approval ${a.approvalId} is not pending (${p.state})`);
  if (Date.parse(a.decidedAt) < Date.parse(p.createdAt)) return refuse(`approval ${a.approvalId} says it was decided before it was requested (${a.decidedAt} < ${p.createdAt})`);
  if (o.requirePasskey.includes(p.type)) {
    const w = a.webauthn;
    if (!w) return refuse(`route ${p.type} requires a passkey assertion and there is none`);
    if (!o.relyingParty) return refuse("no link.rpId and link.origins configured: passkey assertions cannot be checked");
    let keys: readonly ApproverKey[];
    try {
      keys = o.approverKeys();
    } catch (e) {
      return refuse(`cannot read the approver keys file: ${e instanceof Error ? e.message : String(e)}`);
    }
    const k = keys.find((x) => x.credentialId === w.credentialId);
    if (!k) return refuse(`passkey ${w.credentialId} is not in the approver keys file`);
    if (k.publicKey !== w.publicKey || k.alg !== w.alg) return refuse("the assertion names a different public key than the approver keys file");
    if (k.userId !== undefined && k.userId !== a.approver.id) return refuse(`passkey ${w.credentialId} belongs to ${k.userId}, not ${a.approver.id}`);
    let problem: string | null;
    try {
      problem = await verifyAssertion({ authenticatorData: unb64url(w.authenticatorData), clientDataJSON: unb64url(w.clientDataJSON), signature: unb64url(w.signature) }, unb64(k.publicKey), k.alg, approvalChallenge(a), o.relyingParty);
    } catch (e) {
      problem = `bad assertion encoding: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (problem) return refuse(`passkey assertion refused: ${problem}`);
    return { ok: true, approval: a, label: k.email ?? k.name ?? k.userId ?? `passkey_${k.credentialId.slice(0, 16)}` };
  }
  return { ok: true, approval: a };
}

/** Parse an approver keys file's JSON: `{ "keys": [ ApproverKey, ... ] }`. Throws on anything else. */
export function parseApproverKeys(x: unknown): ApproverKey[] {
  if (!isRecord(x) || !Array.isArray(x.keys)) throw new Error('approver keys file must be { "keys": [ ... ] }');
  return x.keys.map((k, i) => {
    if (!isRecord(k) || typeof k.credentialId !== "string" || typeof k.publicKey !== "string" || (k.alg !== ES256 && k.alg !== EDDSA)) throw new Error(`keys[${i}] needs credentialId, publicKey (SPKI base64) and alg (-7 or -8)`);
    if (k.userId !== undefined && typeof k.userId !== "string") throw new Error(`keys[${i}].userId must be a string`);
    const out: ApproverKey = { credentialId: k.credentialId, publicKey: k.publicKey, alg: k.alg };
    if (typeof k.userId === "string") out.userId = k.userId;
    if (typeof k.name === "string") out.name = k.name;
    if (typeof k.email === "string") out.email = k.email;
    return out;
  });
}
