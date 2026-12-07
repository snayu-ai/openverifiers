/**
 * Ed25519 key files (the crypto itself is in sign.ts). A key directory holds `ed25519.key` (PKCS#8, base64,
 * mode 0600) and `ed25519.pub` (the 32-byte raw public key, base64). A key id is the first
 * 16 hex of the SHA-256 of the raw public key.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateKeys, type KeyPair, keyId, sign, verify } from "./sign.ts";
import { unb64 } from "./util.ts";

export { generateKeys, type KeyPair, keyId, sign, verify } from "./sign.ts";

export const PRIVATE_FILE = "ed25519.key";
export const PUBLIC_FILE = "ed25519.pub";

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

/** A public key given on the command line: a file holding base64, or the base64 itself. */
export function readPublicKey(arg: string): string {
  const s = existsSync(arg) ? readFileSync(arg, "utf8").trim() : arg.trim();
  if (unb64(s).length !== 32) throw new Error("not a base64 raw Ed25519 public key (32 bytes)");
  return s;
}
