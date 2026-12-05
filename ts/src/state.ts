/**
 * OVState: a checked model's facts as canonical JSON with a SHA-256.
 * Port of `state/hash.py` and `state/load.py`; the bytes match Python's exactly,
 * so a state written by either side loads on the other. Trusted code.
 */

import { createHash } from "node:crypto";
import { atomFromJson, atomToJson, type Json } from "./canon.ts";
import type { Atom, Fact, Span } from "./program.ts";
import { cmpStr, pyDumps } from "./pyjson.ts";

export const VERSION = 1;

export class StateError extends Error {
  override name = "StateError";
}

export interface StateBody {
  version: number;
  atoms: Json[];
}

function sortAtoms(rows: Json[]): Json[] {
  return rows
    .map((r) => [pyDumps(r), r] as const)
    .sort((a, b) => cmpStr(a[0], b[0]))
    .map(([, r]) => r);
}

export function body(atoms: Iterable<Atom>): StateBody {
  return { version: VERSION, atoms: sortAtoms([...atoms].map(atomToJson)) };
}

export function canonical(b: unknown): string {
  return pyDumps(b, true);
}

export function digest(b: unknown): string {
  return createHash("sha256").update(canonical(b)).digest("hex");
}

/** Verify the hash, then read the atoms. Throws `StateError` on any mismatch. */
export function loadAtoms(text: string): [string, Atom[]] {
  const d: unknown = JSON.parse(text);
  if (typeof d !== "object" || d === null || Array.isArray(d) || Object.keys(d).length !== 2 || !("sha256" in d) || !("body" in d)) {
    throw new StateError("an OVState has exactly: sha256, body");
  }
  const b = (d as { body: unknown }).body;
  if (typeof b !== "object" || b === null || Array.isArray(b) || Object.keys(b).length !== 2 || (b as { version?: unknown }).version !== VERSION || !("atoms" in b)) {
    throw new StateError("unknown OVState version or shape");
  }
  if (digest(b) !== (d as { sha256: unknown }).sha256) throw new StateError("the hash does not match the content");
  const rows = (b as { atoms: unknown }).atoms;
  if (!Array.isArray(rows)) throw new StateError("atoms must be a list");
  const atoms = rows.map(atomFromJson);
  if (atoms.some((a) => !a.ground) || canonical(b) !== canonical({ version: VERSION, atoms: sortAtoms(rows as Json[]) })) {
    throw new StateError("atoms must be ground and sorted");
  }
  return [(d as { sha256: string }).sha256, atoms];
}

/** The atoms as stated facts of the importing scenario, origin `import:<name>`. */
export function facts(name: string, text: string, span: Span | null = null): Fact[] {
  const [, atoms] = loadAtoms(text);
  return atoms.map((atom, i) => ({ id: `state:${name}#${i}`, atom, origin: `import:${name}`, span }));
}
