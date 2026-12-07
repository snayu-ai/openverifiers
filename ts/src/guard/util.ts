/**
 * Small shared helpers for Guard: canonical JSON, hashes, base64, errors.
 * Untrusted glue; nothing here decides anything.
 */

import { pyDumps } from "../pyjson.ts";

export { sha256, sha256Hex } from "../sha256.ts";

/** Canonical JSON: sorted keys, no spaces, integers only (Python `json.dumps(sort_keys=True, separators=(",", ":"))`). */
export function canonical(v: unknown): string {
  return pyDumps(v, true);
}

export function b64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function unb64(s: string): Uint8Array {
  if (typeof s !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new Error("not base64");
  let bin: string;
  try {
    bin = atob(s);
  } catch {
    throw new Error("not base64");
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Base64url without padding (WebAuthn, link tokens). */
export function b64url(bytes: Uint8Array): string {
  return b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64url(s: string): Uint8Array {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("not base64url");
  return unb64(s.replace(/-/g, "+").replace(/_/g, "/"));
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
