/**
 * Policy bundles (GUARD.md section 5): `{ manifest, program, signature }`, their signing and
 * their checks. No file IO and no runtime APIs: browser-safe (see src/verify.ts). Compiling a
 * policy with the Python front end is in bundle.ts.
 */

import { type Json, programFromJson, programText, programToJson } from "../canon.ts";
import { Program } from "../program.ts";
import { type KeyPair, keyId, sign, verify } from "./sign.ts";
import { canonical, isRecord, sha256Hex } from "./util.ts";

export const DEFAULT_DAYS = 7;

export interface Manifest {
  name: string;
  version: string;
  /** "sha256:<hex>" of the canonical program JSON. */
  policyHash: string;
  compiledBy: string;
  issuedAt: string;
  expiresAt: string;
  keyId: string;
}

export interface Bundle {
  manifest: Manifest;
  /** The RawOV program, as the kernel's canonical JSON object. Bundles made by makeBundle carry no
   * source spans (older bundles may, and still verify). */
  program: unknown;
  /** Base64 Ed25519 signature over the canonical manifest. */
  signature: string;
}

export function policyHash(program: Program): string {
  return `sha256:${sha256Hex(programText(program))}`;
}

/** The bundle's hash, as named in a deny list: SHA-256 of the canonical manifest. */
export function bundleHash(b: Bundle): string {
  return `sha256:${sha256Hex(canonical(b.manifest))}`;
}

/**
 * The program as a bundle publishes it: every source span (file path, line, column) set to null,
 * so a receipt and its public link show only the rules. Spans do not change any decision.
 */
export function withoutSpans(program: unknown): Json {
  const p = programFromJson(program);
  return programToJson(
    new Program(
      p.worlds,
      p.facts.map((f) => ({ ...f, span: null })),
      p.rules.map((r) => ({ ...r, span: null })),
      p.domains.map((d) => ({ ...d, span: null })),
    ),
  );
}

export interface BundleOptions {
  name: string;
  version: string;
  days?: number;
  now?: Date;
  compiledBy?: string;
}

/** Sign a bundle for `program`, with its source spans removed first (withoutSpans). */
export async function makeBundle(program: unknown, opts: BundleOptions, key: KeyPair): Promise<Bundle> {
  const published = withoutSpans(program);
  const now = opts.now ?? new Date();
  const days = opts.days ?? DEFAULT_DAYS;
  if (!(days > 0)) throw new Error("--days must be positive");
  const manifest: Manifest = {
    name: opts.name,
    version: opts.version,
    policyHash: policyHash(programFromJson(published)),
    compiledBy: opts.compiledBy ?? "ovb guard bundle via scripts/ov2raw.py (Python front end, untrusted lowering)",
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + days * 86_400_000).toISOString(),
    keyId: key.keyId,
  };
  return { manifest, program: published, signature: await sign(key.privateKey, canonical(manifest)) };
}

export interface TrustOptions {
  /** Base64 raw Ed25519 public keys allowed to sign bundles. */
  trustedKeys: readonly string[];
  /** Bundle hashes (or policy hashes) refused locally. */
  deny?: readonly string[];
  now?: Date;
  /** Skip the expiry and issued-in-the-future checks (to check an old receipt's bundle). */
  ignoreExpiry?: boolean;
}

export type BundleCheck = { ok: true; program: Program; hash: string } | { ok: false; problems: string[] };

const parsed = new WeakMap<object, { program: Program; hash: string } | Error>();

function parseProgram(b: Bundle): { program: Program; hash: string } {
  const key = b as object;
  let hit = parsed.get(key);
  if (!hit) {
    try {
      const program = programFromJson(b.program);
      hit = { program, hash: policyHash(program) };
    } catch (e) {
      hit = e instanceof Error ? e : new Error(String(e));
    }
    parsed.set(key, hit);
  }
  if (hit instanceof Error) throw hit;
  return hit;
}

const MANIFEST_KEYS = ["compiledBy", "expiresAt", "issuedAt", "keyId", "name", "policyHash", "version"];

/**
 * Check a bundle: well formed, signed by a trusted key, not expired, its program matching
 * `policyHash`, and not on the deny list. Every problem found is listed. A bundle object is
 * treated as immutable once checked (its parsed program is cached by identity).
 */
export async function verifyBundle(b: unknown, trust: TrustOptions): Promise<BundleCheck> {
  const problems: string[] = [];
  if (!isRecord(b) || !isRecord(b.manifest) || typeof b.signature !== "string" || !("program" in b)) return { ok: false, problems: ["not a bundle: need manifest, program, signature"] };
  const m = b.manifest;
  const keys = Object.keys(m).sort();
  if (keys.join() !== MANIFEST_KEYS.join() || !MANIFEST_KEYS.every((k) => typeof m[k] === "string")) return { ok: false, problems: [`manifest must have exactly the string fields ${MANIFEST_KEYS.join(", ")}`] };
  const bundle = b as unknown as Bundle;
  const now = trust.now ?? new Date();
  const signer = trust.trustedKeys.find((k) => keyId(k) === bundle.manifest.keyId);
  if (!signer) problems.push(`bundle signed by key ${bundle.manifest.keyId}, which is not trusted`);
  else if (!(await verify(signer, canonical(bundle.manifest), bundle.signature))) problems.push("bad bundle signature");
  const exp = Date.parse(bundle.manifest.expiresAt);
  const iss = Date.parse(bundle.manifest.issuedAt);
  if (Number.isNaN(exp) || Number.isNaN(iss)) problems.push("bad issuedAt or expiresAt");
  else if (trust.ignoreExpiry) {
    // a receipt's bundle stays checkable after it expires
  } else if (now.getTime() >= exp) problems.push(`bundle expired at ${bundle.manifest.expiresAt}`);
  else if (now.getTime() + 300_000 < iss) problems.push(`bundle issued in the future (${bundle.manifest.issuedAt})`);
  const hash = bundleHash(bundle);
  const deny = trust.deny ?? [];
  if (deny.includes(hash) || deny.includes(bundle.manifest.policyHash)) problems.push(`bundle ${hash} is on the local deny list`);
  let program: Program | null = null;
  try {
    const p = parseProgram(bundle);
    if (p.hash !== bundle.manifest.policyHash) problems.push(`program does not match policyHash (got ${p.hash})`);
    else program = p.program;
  } catch (e) {
    problems.push(`bad program: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (problems.length || !program) return { ok: false, problems };
  return { ok: true, program, hash };
}
