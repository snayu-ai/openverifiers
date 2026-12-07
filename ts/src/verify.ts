/**
 * Browser-safe verification of Guard receipts and policy bundles: `import { verifyReceipt,
 * verifyBundle } from "openverifiers/verify"`. Nothing in this module's import graph touches
 * the file system, Node built-ins or Bun APIs (test/verify.test.ts builds it for the browser
 * and checks); SHA-256 is a pure implementation and Ed25519 is WebCrypto.
 *
 * To check a receipt: verifyBundle(bundle, trustedKeys) says who signed the policy and that the
 * program matches its policyHash; verifyReceipt(receipt, bundle, guardPublicKey) checks the
 * Guard's signature, replays the trace through the independent checker and re-derives the
 * decision. statement(receipt) is exactly what a valid receipt proves.
 */

import { type BundleCheck, verifyBundle as checkBundle } from "./guard/manifest.ts";

export { canonical, sha256Hex } from "./guard/util.ts";
export { keyId } from "./guard/sign.ts";
export { bundleHash, policyHash, type Bundle, type BundleCheck, type Manifest } from "./guard/manifest.ts";
export { statement, verifyReceipt, type Receipt, type ReceiptCheck } from "./guard/receipt.ts";
export type { Decision, GuardRequest } from "./guard/derive.ts";
export type { AdapterError, FactRecord, FactSource } from "./facts/types.ts";

/**
 * Check a bundle's signature against `trustedKeys` (base64 raw Ed25519 public keys) and that
 * its program matches its policyHash. Expiry is not checked: a receipt stays verifiable after
 * its bundle expires. Guard itself also refuses expired and denied bundles.
 */
export function verifyBundle(bundle: unknown, trustedKeys: readonly string[]): Promise<BundleCheck> {
  return checkBundle(bundle, { trustedKeys, ignoreExpiry: true });
}
