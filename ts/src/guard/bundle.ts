/**
 * Policy bundles (GUARD.md section 5): `{ manifest, program, signature }`.
 *
 * A policy `.ov` file is lowered to the kernel's RawOV JSON by the Python front end
 * (`scripts/ov2raw.py`). The front end needs one scenario to lower, so a policy file holds a
 * scenario named `policy` with no request facts; Guard adds those per request.
 *
 * The lowering is untrusted (backlog T0: it has given false PROVEN answers on equation
 * solving with division). Guard policies use comparisons and arithmetic on known values,
 * which the kernel evaluates and its checker re-checks; nothing is solved.
 */

import { isAbsolute, join, relative, resolve } from "node:path";
import { programFromJson, programText } from "../canon.ts";
import type { Program } from "../program.ts";
import { type KeyPair, keyId, sign, verify } from "./keys.ts";
import { canonical, isRecord, sha256Hex } from "./util.ts";

export const TS_DIR = resolve(import.meta.dir, "..", "..");
export const POLICY_SCENARIO = "policy";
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
  /** The RawOV program, as the kernel's canonical JSON object. */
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
 * Lower a policy `.ov` file with the Python front end. Runs, from `ts/`:
 * `uv run --project .. python scripts/ov2raw.py FILE.ov --scenario policy` (no shell).
 * The path is passed relative to `ts/` when it lies inside it, so spans (and the policy
 * hash) do not depend on where the repository is checked out.
 */
export async function compilePolicy(file: string, scenario = POLICY_SCENARIO): Promise<unknown> {
  const abs = resolve(file);
  const rel = relative(TS_DIR, abs);
  const arg = rel.startsWith("..") || isAbsolute(rel) ? abs : rel;
  const proc = Bun.spawn(["uv", "run", "--project", "..", "python", join("scripts", "ov2raw.py"), arg, "--scenario", scenario], {
    cwd: TS_DIR,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`ov2raw failed on ${file} (exit ${code}):\n${err.trim()}`);
  const json = JSON.parse(out);
  programFromJson(json); // refuse anything that is not a canonical program
  return json;
}

export interface BundleOptions {
  name: string;
  version: string;
  days?: number;
  now?: Date;
  compiledBy?: string;
}

export async function makeBundle(program: unknown, opts: BundleOptions, key: KeyPair): Promise<Bundle> {
  const now = opts.now ?? new Date();
  const days = opts.days ?? DEFAULT_DAYS;
  if (!(days > 0)) throw new Error("--days must be positive");
  const manifest: Manifest = {
    name: opts.name,
    version: opts.version,
    policyHash: policyHash(programFromJson(program)),
    compiledBy: opts.compiledBy ?? "ovb guard bundle via scripts/ov2raw.py (Python front end, untrusted lowering)",
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + days * 86_400_000).toISOString(),
    keyId: key.keyId,
  };
  return { manifest, program, signature: await sign(key.privateKey, canonical(manifest)) };
}

export interface TrustOptions {
  /** Base64 raw Ed25519 public keys allowed to sign bundles. */
  trustedKeys: readonly string[];
  /** Bundle hashes (or policy hashes) refused locally. */
  deny?: readonly string[];
  now?: Date;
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
  else if (now.getTime() >= exp) problems.push(`bundle expired at ${bundle.manifest.expiresAt}`);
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
