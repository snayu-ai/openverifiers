/**
 * Small shared helpers for Guard: canonical JSON, hashes, base64, errors.
 * Untrusted glue; nothing here decides anything.
 */

import { pyDumps } from "../pyjson.ts";

/** Canonical JSON: sorted keys, no spaces, integers only (Python `json.dumps(sort_keys=True, separators=(",", ":"))`). */
export function canonical(v: unknown): string {
  return pyDumps(v, true);
}

export function sha256Hex(data: string | Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

export function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function unb64(s: string): Uint8Array {
  if (typeof s !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new Error("not base64");
  return new Uint8Array(Buffer.from(s, "base64"));
}

/** A request the caller got wrong (HTTP 400). */
export class BadRequest extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadRequest";
  }
}

/** Nesting depth of a parsed JSON value. */
export function jsonDepth(v: unknown, limit = 64): number {
  let max = 0;
  const stack: [unknown, number][] = [[v, 1]];
  while (stack.length) {
    const [x, d] = stack.pop()!;
    if (d > max) max = d;
    if (max > limit) return max;
    if (x && typeof x === "object") for (const y of Object.values(x as object)) stack.push([y, d + 1]);
  }
  return max;
}

export const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
