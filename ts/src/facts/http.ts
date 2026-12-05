/**
 * http adapter: does a page answer, and does it contain given markers?
 *
 * One GET to an http(s) URL, redirects not followed (a 3xx is reported as it is), body read up to
 * 2 MiB. Emits page_status({str url}, code), page_ok({str url}) for 2xx, and
 * page_contains({str url}, {str marker}) for each marker found in the body (case-sensitive). A
 * network failure or timeout is a retriable error and no facts. contentHash is over the body read.
 */

import { sha256 } from "./kernel.ts";
import type { Adapter, AdapterResult } from "./types.ts";
import { ADAPTER_VERSION, err, fail, message, recorder, type NowInput } from "./util.ts";

export interface HttpInput {
  url: string;
  contains?: string[];
  timeoutMs: number;
  now?: NowInput;
}

const MAX_BODY = 2 * 1024 * 1024;

export const httpAdapter: Adapter<HttpInput> = {
  name: "http",
  version: ADAPTER_VERSION,
  async collect(input, signal): Promise<AdapterResult> {
    if (!input || typeof input.url !== "string") return fail("http", "input.url must be a string");
    let u: URL;
    try {
      u = new URL(input.url);
    } catch {
      return fail("http", `bad URL: ${JSON.stringify(input.url)}`);
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") return fail("http", "only http and https URLs are read");
    if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs <= 0) return fail("http", "input.timeoutMs must be a positive integer");
    const markers = input.contains ?? [];
    if (!Array.isArray(markers) || markers.some((m) => typeof m !== "string" || m === "")) return fail("http", "input.contains must be an array of non-empty strings");
    try {
      const timeout = AbortSignal.timeout(input.timeoutMs);
      const res = await fetch(u, { method: "GET", redirect: "manual", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      const chunks: Uint8Array[] = [];
      let n = 0;
      if (res.body) {
        for await (const ch of res.body as unknown as AsyncIterable<Uint8Array>) {
          chunks.push(ch);
          n += ch.length;
          if (n >= MAX_BODY) break;
        }
      }
      const body = new Uint8Array(Math.min(n, MAX_BODY));
      let at = 0;
      for (const ch of chunks) {
        const take = Math.min(ch.length, body.length - at);
        body.set(ch.subarray(0, take), at);
        at += take;
      }
      const html = new TextDecoder().decode(body);
      const rec = recorder("http", input.now);
      const hash = sha256(body);
      const uri = `http:${u.href}`;
      const url = { str: input.url };
      const facts = [rec("page_status", [url, res.status], uri, hash)];
      if (res.status >= 200 && res.status < 300) facts.push(rec("page_ok", [url], uri, hash));
      for (const m of markers) if (html.includes(m)) facts.push(rec("page_contains", [url, { str: m }], uri, hash));
      return { facts, errors: [] };
    } catch (e) {
      return { facts: [], errors: [err("http", `request failed: ${message(e)}`, true)] };
    }
  },
};
