/**
 * `guard.config.json` (GUARD.md section 3a). Relative paths are relative to the config file.
 * Beyond the contract's fields: `approverTokenEnv` (default SNAYU_GUARD_APPROVER_TOKEN: the
 * approver's token, separate from the agent's), `deny` (bundle or policy hashes refused
 * locally) and `fixtureAdapter` (enable the demo `fixture` adapter).
 * `routes` (CONTRACT section 3): request type -> "shadow" | "enforce" (default enforce).
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AdapterCall } from "./adapters.ts";
import { DEFAULT_TIMEOUT_MS, type Mode, MODES } from "./decide.ts";
import { unb64, isRecord } from "./util.ts";

export interface GuardConfig {
  path: string;
  dir: string;
  bundle: string;
  trustedKeys: string[];
  keyDir: string;
  db: string;
  tokenEnv: string;
  /** The variable holding the approver token, a separate credential (finding R1). */
  approverTokenEnv: string;
  timeoutMs: number;
  adapters: Record<string, AdapterCall[]>;
  deny: string[];
  fixtureAdapter: boolean;
  /** Request type -> mode; a type not listed is enforced. */
  routes: Record<string, Mode>;
}

const TYPE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Validate a `{ type: mode }` map (from the config file or the cloud). Throws on anything else. */
export function parseRoutes(x: unknown, where: string): Record<string, Mode> {
  if (x === undefined) return {};
  if (!isRecord(x)) throw new Error(`${where} must be an object of type -> "shadow" | "enforce"`);
  const out: Record<string, Mode> = {};
  for (const [type, mode] of Object.entries(x)) {
    if (!TYPE.test(type)) throw new Error(`${where}: ${JSON.stringify(type)} is not a request type`);
    if (!MODES.includes(mode as Mode)) throw new Error(`${where}.${type} must be "shadow" or "enforce"`);
    out[type] = mode as Mode;
  }
  return out;
}

export function loadConfig(path: string): GuardConfig {
  const abs = resolve(path);
  const dir = dirname(abs);
  const raw: unknown = JSON.parse(readFileSync(abs, "utf8"));
  if (!isRecord(raw)) throw new Error(`${path}: not a JSON object`);
  const str = (k: string, d?: string): string => {
    const v = raw[k] ?? d;
    if (typeof v !== "string" || !v) throw new Error(`${path}: ${k} must be a non-empty string`);
    return v;
  };
  const keys = raw.trustedKeys;
  if (!Array.isArray(keys) || !keys.length || !keys.every((k) => typeof k === "string" && unb64(k).length === 32)) throw new Error(`${path}: trustedKeys must list base64 raw Ed25519 public keys`);
  const adapters: Record<string, AdapterCall[]> = {};
  if (raw.adapters !== undefined) {
    if (!isRecord(raw.adapters)) throw new Error(`${path}: adapters must be an object`);
    for (const [type, calls] of Object.entries(raw.adapters)) {
      if (!Array.isArray(calls) || !calls.every((c) => isRecord(c) && typeof c.adapter === "string")) throw new Error(`${path}: adapters.${type} must be a list of { adapter, input }`);
      adapters[type] = calls.map((c) => ({ adapter: c.adapter as string, input: c.input ?? {} }));
    }
  }
  const timeoutMs = raw.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new Error(`${path}: timeoutMs must be a positive integer`);
  const deny = raw.deny ?? [];
  if (!Array.isArray(deny) || !deny.every((d) => typeof d === "string")) throw new Error(`${path}: deny must be a list of hashes`);
  return {
    path: abs,
    dir,
    bundle: resolve(dir, str("bundle")),
    trustedKeys: keys as string[],
    keyDir: resolve(dir, str("keyDir", ".snayu/keys")),
    db: resolve(dir, str("db", ".snayu/guard.db")),
    tokenEnv: str("tokenEnv", "SNAYU_GUARD_TOKEN"),
    approverTokenEnv: str("approverTokenEnv", "SNAYU_GUARD_APPROVER_TOKEN"),
    timeoutMs,
    adapters,
    deny: deny as string[],
    fixtureAdapter: raw.fixtureAdapter === true,
    routes: parseRoutes(raw.routes, `${path}: routes`),
  };
}
