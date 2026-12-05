/**
 * Ed25519 keys through WebCrypto. A key directory holds `ed25519.key` (PKCS#8, base64,
 * mode 0600) and `ed25519.pub` (the 32-byte raw public key, base64). A key id is the first
 * 16 hex of the SHA-256 of the raw public key.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { b64, sha256Hex, unb64 } from "./util.ts";

export const PRIVATE_FILE = "ed25519.key";
export const PUBLIC_FILE = "ed25519.pub";

export interface KeyPair {
  privateKey: CryptoKey;
  /** Base64 of the raw 32-byte public key. */
  publicKey: string;
  keyId: string;
}

export function keyId(publicKeyB64: string): string {
  return sha256Hex(unb64(publicKeyB64)).slice(0, 16);
}

export async function generateKeys(): Promise<{ pair: KeyPair; pkcs8: string }> {
  const k = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = b64(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey)));
  const pkcs8 = b64(new Uint8Array(await crypto.subtle.exportKey("pkcs8", k.privateKey)));
  const privateKey = await crypto.subtle.importKey("pkcs8", unb64(pkcs8), { name: "Ed25519" }, false, ["sign"]);
  return { pair: { privateKey, publicKey: raw, keyId: keyId(raw) }, pkcs8 };
}

/** Write a new key pair into `dir` (created 0700). Refuses to overwrite an existing key. */
export async function keygen(dir: string): Promise<KeyPair> {
  const priv = join(dir, PRIVATE_FILE);
  if (existsSync(priv)) throw new Error(`a key already exists at ${priv}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { pair, pkcs8 } = await generateKeys();
  writeFileSync(priv, pkcs8 + "\n", { mode: 0o600 });
  chmodSync(priv, 0o600);
  writeFileSync(join(dir, PUBLIC_FILE), pair.publicKey + "\n", { mode: 0o600 });
  chmodSync(join(dir, PUBLIC_FILE), 0o600);
  return pair;
}

export async function loadKeys(dir: string): Promise<KeyPair> {
  const priv = join(dir, PRIVATE_FILE);
  const pkcs8 = readFileSync(priv, "utf8").trim();
  const publicKey = readFileSync(join(dir, PUBLIC_FILE), "utf8").trim();
  const privateKey = await crypto.subtle.importKey("pkcs8", unb64(pkcs8), { name: "Ed25519" }, false, ["sign"]);
  // The pair must match: sign and verify a probe.
  const probe = new TextEncoder().encode("snayu-guard-key-probe");
  if (!(await verify(publicKey, probe, await sign(privateKey, probe)))) throw new Error(`${dir}: the public key does not match the private key`);
  return { privateKey, publicKey, keyId: keyId(publicKey) };
}

/** Load the key pair in `dir`, creating one first if there is none. */
export async function loadOrCreateKeys(dir: string): Promise<KeyPair> {
  return existsSync(join(dir, PRIVATE_FILE)) ? loadKeys(dir) : keygen(dir);
}

export async function sign(privateKey: CryptoKey, data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return b64(new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, bytes)));
}

const pubCache = new Map<string, Promise<CryptoKey>>();

/** True iff `sigB64` is a valid Ed25519 signature of `data` by `publicKeyB64`. Never throws. */
export async function verify(publicKeyB64: string, data: string | Uint8Array, sigB64: string): Promise<boolean> {
  try {
    const raw = unb64(publicKeyB64);
    const sig = unb64(sigB64);
    if (raw.length !== 32 || sig.length !== 64) return false;
    let key = pubCache.get(publicKeyB64);
    if (!key) {
      key = crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
      pubCache.set(publicKeyB64, key);
    }
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
    return await crypto.subtle.verify("Ed25519", await key, sig, bytes);
  } catch {
    return false;
  }
}

/** A public key given on the command line: a file holding base64, or the base64 itself. */
export function readPublicKey(arg: string): string {
  const s = existsSync(arg) ? readFileSync(arg, "utf8").trim() : arg.trim();
  if (unb64(s).length !== 32) throw new Error("not a base64 raw Ed25519 public key (32 bytes)");
  return s;
}
