/**
 * `guard.config.json` (GUARD.md section 3a). Relative paths are relative to the config file.
 * Beyond the contract's fields: `approverTokenEnv` (default SNAYU_GUARD_APPROVER_TOKEN: the
 * approver's token, separate from the agent's), `deny` (bundle or policy hashes refused
 * locally) and `fixtureAdapter` (enable the demo `fixture` adapter).
 * `routes` (CONTRACT section 3): request type -> "shadow" | "enforce" (default enforce).
 * `link` (CONTRACT section 2, docs/LINK.md): the outbound link to Snayu Cloud.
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
  link: LinkConfig | null;
}

export interface LinkConfig {
  /** The cloud's base URL: https, or http to a loopback host (tests, local dev). */
  url: string;
  /** The variable holding the link token (default SNAYU_LINK_TOKEN). */
  tokenEnv: string;
  /** The cloud's Ed25519 approval public key (base64 raw), pinned here, never learned from the network. */
  cloudApprovalKey: string;
  /** Use route modes set in the cloud (default false: the config's routes win). */
  remoteModes: boolean;
  /** Use the project's active bundle from the cloud, if signed by a trusted key (default false). */
  remoteBundles: boolean;
  /** Route types whose approvals need a passkey assertion verified against approverKeysFile. */
  requirePasskey: string[];
  /** Customer-owned file of approver passkeys (absolute path), or null. */
  approverKeysFile: string | null;
  /** The console's WebAuthn RP id (passkey assertions must be for it), or null. */
  rpId: string | null;
  /** The console's origins (an assertion's clientData.origin must be one), empty if unset. */
  origins: string[];
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

function parseLink(x: unknown, where: string, dir: string): LinkConfig | null {
  if (x === undefined || x === null) return null;
  if (!isRecord(x)) throw new Error(`${where} must be an object`);
  const extra = Object.keys(x).filter((k) => !["url", "tokenEnv", "cloudApprovalKey", "remoteModes", "remoteBundles", "requirePasskey", "approverKeysFile", "rpId", "origins"].includes(k));
  if (extra.length) throw new Error(`${where}: unknown fields ${extra.join(", ")}`);
  let url: URL;
  try {
    url = new URL(String(x.url));
  } catch {
    throw new Error(`${where}.url must be a URL`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) throw new Error(`${where}.url must be https (http only to 127.0.0.1 or localhost)`);
  const tokenEnv = x.tokenEnv ?? "SNAYU_LINK_TOKEN";
  if (typeof tokenEnv !== "string" || !tokenEnv) throw new Error(`${where}.tokenEnv must be a variable name`);
  let keyOk = false;
  try {
    keyOk = typeof x.cloudApprovalKey === "string" && unb64(x.cloudApprovalKey).length === 32;
  } catch {
    keyOk = false;
  }
  if (!keyOk) throw new Error(`${where}.cloudApprovalKey must be the cloud's base64 raw Ed25519 public key (copy it from the console)`);
  for (const k of ["remoteModes", "remoteBundles"] as const) if (x[k] !== undefined && typeof x[k] !== "boolean") throw new Error(`${where}.${k} must be true or false`);
  const req = x.requirePasskey ?? [];
  if (!Array.isArray(req) || !req.every((t) => typeof t === "string" && TYPE.test(t))) throw new Error(`${where}.requirePasskey must be a list of request types`);
  const file = x.approverKeysFile ?? null;
  if (file !== null && (typeof file !== "string" || !file)) throw new Error(`${where}.approverKeysFile must be a path`);
  if (req.length && file === null) throw new Error(`${where}: requirePasskey needs approverKeysFile (the approvers' passkeys, exported from the console)`);
  const rpId = x.rpId ?? null;
  if (rpId !== null && (typeof rpId !== "string" || !/^[a-z0-9.-]{1,253}$/i.test(rpId))) throw new Error(`${where}.rpId must be a host name (the console's WebAuthn RP id)`);
  const origins = x.origins ?? [];
  if (!Array.isArray(origins) || !origins.every((o) => typeof o === "string" && /^https?:\/\/[^/\s]+$/.test(o))) throw new Error(`${where}.origins must be a list of origins such as "https://console.snayu.ai"`);
  if (req.length && (rpId === null || !origins.length)) throw new Error(`${where}: requirePasskey needs rpId and origins (the console's WebAuthn RP id and origins, shown on the Guard setup page)`);
  return {
    url: url.toString().replace(/\/+$/, ""),
    tokenEnv,
    cloudApprovalKey: x.cloudApprovalKey as string,
    remoteModes: x.remoteModes === true,
    remoteBundles: x.remoteBundles === true,
    requirePasskey: req as string[],
    approverKeysFile: file === null ? null : resolve(dir, file),
    rpId,
    origins: origins as string[],
  };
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
    link: parseLink(raw.link, `${path}: link`, dir),
  };
}
