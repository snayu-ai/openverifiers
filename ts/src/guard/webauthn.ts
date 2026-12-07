/**
 * WebAuthn assertion verification with WebCrypto only (no library, browser-safe), for approvals
 * that need a passkey (docs/LINK.md). Checks, in order: clientDataJSON is JSON with type
 * "webauthn.get" and the expected challenge; authenticatorData has the user-present flag; the
 * signature over authenticatorData || SHA-256(clientDataJSON) verifies under the approver's
 * public key (SPKI). Algorithms: ES256 (COSE -7, ECDSA P-256 with SHA-256; the authenticator's
 * DER signature is converted to raw r||s for WebCrypto) and EdDSA (COSE -8, Ed25519).
 * The relying party is pinned too: authenticatorData's rpIdHash must be SHA-256 of the expected RP
 * id, and clientDataJSON's origin one of the expected origins (both from Guard's config).
 * Not checked: the signature counter.
 */

export const ES256 = -7;
export const EDDSA = -8;

/** The relying party the assertion must be for (the cloud console's RP id and origins). */
export interface RelyingParty {
  rpId: string;
  origins: readonly string[];
}

export interface Assertion {
  authenticatorData: Uint8Array;
  clientDataJSON: Uint8Array;
  /** ES256: DER-encoded ECDSA signature. EdDSA: the 64-byte signature. */
  signature: Uint8Array;
}

/** DER `SEQUENCE { INTEGER r, INTEGER s }` to the 64-byte r||s WebCrypto wants (P-256). Throws on anything else. */
export function derToRaw(der: Uint8Array, size = 32): Uint8Array {
  let i = 0;
  const byte = () => {
    if (i >= der.length) throw new Error("DER signature truncated");
    return der[i++]!;
  };
  const len = () => {
    const n = byte();
    if (n & 0x80) throw new Error("DER signature: long-form length");
    return n;
  };
  if (byte() !== 0x30) throw new Error("DER signature: not a SEQUENCE");
  if (len() !== der.length - 2) throw new Error("DER signature: bad SEQUENCE length");
  const out = new Uint8Array(size * 2);
  for (const at of [0, size]) {
    if (byte() !== 0x02) throw new Error("DER signature: not an INTEGER");
    const n = len();
    if (n < 1 || i + n > der.length) throw new Error("DER signature: bad INTEGER length");
    let v = der.subarray(i, i + n);
    i += n;
    if (v[0]! & 0x80) throw new Error("DER signature: negative INTEGER");
    while (v.length > 1 && v[0] === 0) v = v.subarray(1);
    if (v.length > size) throw new Error("DER signature: INTEGER too large");
    out.set(v, at + size - v.length);
  }
  if (i !== der.length) throw new Error("DER signature: trailing bytes");
  return out;
}

/** The 64-byte r||s signature as DER (what an authenticator sends); for tests and fakes. */
export function rawToDer(raw: Uint8Array): Uint8Array {
  const size = raw.length / 2;
  const int = (b: Uint8Array) => {
    let v = b;
    while (v.length > 1 && v[0] === 0) v = v.subarray(1);
    if (v[0]! & 0x80) v = Uint8Array.of(0, ...v);
    return Uint8Array.of(0x02, v.length, ...v);
  };
  const body = Uint8Array.of(...int(raw.subarray(0, size)), ...int(raw.subarray(size)));
  return Uint8Array.of(0x30, body.length, ...body);
}

async function importKey(spki: Uint8Array, alg: number): Promise<CryptoKey> {
  if (alg === ES256) return crypto.subtle.importKey("spki", spki, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  if (alg === EDDSA) return crypto.subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
  throw new Error(`unsupported algorithm ${alg} (want -7 ES256 or -8 EdDSA)`);
}

/**
 * Verify an assertion against a public key (SPKI DER bytes), the challenge the signer had to
 * sign (base64url) and the relying party. Returns null if it verifies, else the problem. Never throws.
 */
export async function verifyAssertion(a: Assertion, publicKey: Uint8Array, alg: number, challenge: string, rp: RelyingParty): Promise<string | null> {
  try {
    let client: unknown;
    try {
      client = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(a.clientDataJSON));
    } catch {
      return "clientDataJSON is not JSON";
    }
    if (typeof client !== "object" || client === null) return "clientDataJSON is not an object";
    const c = client as Record<string, unknown>;
    if (c.type !== "webauthn.get") return `clientDataJSON type is ${JSON.stringify(c.type)}, not "webauthn.get"`;
    if (c.challenge !== challenge) return "the assertion signs a different challenge";
    if (typeof c.origin !== "string" || !rp.origins.includes(c.origin)) return `the assertion's origin ${JSON.stringify(c.origin)} is not one of the configured origins`;
    if (a.authenticatorData.length < 37) return "authenticatorData too short";
    const rpIdHash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rp.rpId)));
    if (!rpIdHash.every((b, i) => a.authenticatorData[i] === b)) return `the assertion is for another relying party (rpIdHash is not SHA-256 of ${JSON.stringify(rp.rpId)})`;
    if (!(a.authenticatorData[32]! & 0x01)) return "the user-present flag is not set";
    const key = await importKey(publicKey, alg);
    const clientHash = new Uint8Array(await crypto.subtle.digest("SHA-256", a.clientDataJSON));
    const signed = new Uint8Array(a.authenticatorData.length + 32);
    signed.set(a.authenticatorData);
    signed.set(clientHash, a.authenticatorData.length);
    const ok =
      alg === ES256
        ? await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, derToRaw(a.signature), signed)
        : a.signature.length === 64 && (await crypto.subtle.verify({ name: "Ed25519" }, key, a.signature, signed));
    return ok ? null : "bad assertion signature";
  } catch (e) {
    return `assertion not verifiable: ${e instanceof Error ? e.message : String(e)}`;
  }
}
