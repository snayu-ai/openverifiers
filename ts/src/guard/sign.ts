/**
 * Ed25519 through WebCrypto, with no file IO: key ids, key generation, signing and
 * verification. Browser-safe (see src/verify.ts); `keys.ts` adds the key files.
 * A key id is the first 16 hex of the SHA-256 of the raw 32-byte public key.
 */

import { b64, sha256Hex, unb64 } from "./util.ts";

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
