/**
 * The browser-safe verification entry point (src/verify.ts): it bundles for the browser
 * without Node built-ins or Bun APIs, its SHA-256 matches Bun's, and it verifies receipts and
 * bundles.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decide } from "../src/guard/decide.ts";
import { parseRequest } from "../src/guard/derive.ts";
import { fixtureAdapter } from "../src/guard/fixture.ts";
import { verifyBundle as guardVerifyBundle } from "../src/guard/manifest.ts";
import { generateKeys } from "../src/guard/sign.ts";
import { b64, b64url, unb64, unb64url } from "../src/guard/util.ts";
import { sha256Hex } from "../src/sha256.ts";
import { statement, verifyBundle, verifyReceipt } from "../src/verify.ts";

const TS = join(import.meta.dir, "..");

describe("browser builds", () => {
  for (const [entry, marker] of [["src/verify.ts", "verifyReceipt"], ["src/guard/report.ts", "buildReport"], ["src/guard/link-protocol.ts", "approvalChallenge"]] as const) {
    test(`${entry} bundles for the browser with no Node built-ins, Bun APIs or require`, async () => {
      const r = await Bun.build({ entrypoints: [join(TS, entry)], target: "browser" });
      expect(r.logs.filter((l) => l.level === "error")).toEqual([]);
      expect(r.success).toBe(true);
      const code = (await Promise.all(r.outputs.map((o) => o.text()))).join("\n");
      expect(code).toContain(marker);
      const bad = [/\bnode:/, /\bBun\./, /\bBuffer\b/, /\brequire\(/, /\bprocess\./, /from\s*["'](fs|path|os|crypto|child_process)["']/, /import\.meta\.dir/];
      for (const re of bad) expect({ re: String(re), hit: re.exec(code)?.[0] ?? null }).toEqual({ re: String(re), hit: null });
    });
  }
});

describe("pure helpers", () => {
  test("sha256 matches Bun's on edge lengths and random data", () => {
    const bun = (x: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(x).digest("hex");
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    for (const n of [1, 55, 56, 57, 63, 64, 65, 119, 120, 1000, 100_000]) {
      const bytes = crypto.getRandomValues(new Uint8Array(n));
      expect(sha256Hex(bytes)).toBe(bun(bytes));
    }
    expect(sha256Hex("héllo ✓ 𝔘")).toBe(bun("héllo ✓ 𝔘"));
  });

  test("base64 and base64url round-trip and refuse junk", () => {
    for (const n of [0, 1, 2, 3, 31, 32, 33, 70_000]) {
      const bytes = crypto.getRandomValues(new Uint8Array(n));
      expect(b64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
      expect(unb64(b64(bytes))).toEqual(bytes);
      expect(b64url(bytes)).toBe(Buffer.from(bytes).toString("base64url"));
      expect(unb64url(b64url(bytes))).toEqual(bytes);
    }
    expect(() => unb64("not base64!")).toThrow();
    expect(() => unb64url("a+b")).toThrow();
  });
});

describe("verify.ts on the demo bundle", () => {
  const DEMO = join(TS, "test", "fixtures", "guard", "demo");
  const bundle = JSON.parse(readFileSync(join(DEMO, "bundle.json"), "utf8"));
  const config = JSON.parse(readFileSync(join(DEMO, "guard.config.json"), "utf8"));
  const signer: string = config.trustedKeys[0];

  test("verifyBundle checks the signature and policyHash, not expiry", async () => {
    expect((await verifyBundle(bundle, [signer])).ok).toBe(true);
    const later = new Date(Date.parse(bundle.manifest.expiresAt) + 86_400_000);
    const g = await guardVerifyBundle(bundle, { trustedKeys: [signer], now: later });
    expect(g.ok).toBe(false);
    const other = (await generateKeys()).pair.publicKey;
    expect((await verifyBundle(bundle, [other])).ok).toBe(false);
    const bad = structuredClone(bundle);
    bad.manifest.version = "9.9.9";
    expect(await verifyBundle(bad, [signer])).toEqual({ ok: false, problems: ["bad bundle signature"] });
  });

  test("verifyReceipt replays a receipt Guard signed", async () => {
    const key = (await generateKeys()).pair;
    const d = await decide(
      { bundle, trust: { trustedKeys: [signer] }, adapters: config.adapters, registry: new Map([["fixture", fixtureAdapter]]), baseDir: DEMO, key },
      parseRequest(JSON.parse(readFileSync(join(DEMO, "request-hero.json"), "utf8"))),
    );
    expect(d.decision).toBe("block");
    const r = await verifyReceipt(d.receipt, bundle, key.publicKey);
    expect(r.problems).toEqual([]);
    expect(r.statement).toBe(statement(d.receipt!));
  });
});
