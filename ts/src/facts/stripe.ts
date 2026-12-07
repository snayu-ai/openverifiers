/**
 * stripe adapter: facts about the charge behind an order. Read-only.
 *
 * Source, in order: `fixture` (a JSON file: a charge, a list { data: [...] }, or an array), else
 * a GET to https://api.stripe.com when `apiKey` is given, or `apiKeyEnv`: the name of an environment
 * variable holding the key, so a hosted Guard never writes a key to disk (give one, not both).
 * Only test-mode keys (sk_test_, rk_test_) are accepted; a live key (sk_live_, rk_live_) or any other key is refused with an error, and
 * keys never appear in errors or facts. With `chargeId` that charge is read
 * (GET /v1/charges/ID); without it the charge whose metadata.order_id equals `order` is searched
 * (GET /v1/charges/search). More than one matching charge is an error (v0 handles one charge
 * per order).
 *
 * Emits paid_cents (amount_captured when paid and succeeded, else 0), stripe_refunded_cents,
 * charge_age_days (whole days from `created` to `now`, never negative), currency(order, usd)
 * (lowercase code as a symbol), and dispute_open(order), or `not dispute_open(order)` when the
 * charge is not disputed or the dispute is closed (won, lost, warning_closed, charge_refunded).
 */

import { sha256 } from "./kernel.ts";
import type { Adapter, AdapterResult } from "./types.ts";
import { ADAPTER_VERSION, err, fail, isRecord, message, nowDate, readBytes, recorder, symbolize, text, type NowInput } from "./util.ts";

export interface StripeInput {
  order: string;
  chargeId?: string;
  fixture?: string;
  apiKey?: string;
  apiKeyEnv?: string;
  now?: NowInput;
}

const TEST_KEY = /^(sk|rk)_test_[A-Za-z0-9_]+$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The key from `apiKey` or from the environment variable `apiKeyEnv` names; undefined when neither is given. */
function apiKey(input: StripeInput): { key?: string; error?: string } {
  if (input.apiKeyEnv === undefined) return { key: input.apiKey || undefined };
  if (input.apiKey !== undefined) return { error: "give apiKey or apiKeyEnv, not both" };
  if (typeof input.apiKeyEnv !== "string" || !ENV_NAME.test(input.apiKeyEnv)) return { error: "apiKeyEnv must be an environment variable name" };
  const key = process.env[input.apiKeyEnv];
  return key ? { key } : { error: `environment variable ${input.apiKeyEnv} (apiKeyEnv) is not set` };
}
const CLOSED_DISPUTE = new Set(["won", "lost", "warning_closed", "charge_refunded"]);

function int(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw new Error(`charge.${what} must be a non-negative integer`);
  return v;
}

function charges(v: unknown): Record<string, unknown>[] {
  const list = Array.isArray(v) ? v : isRecord(v) && Array.isArray(v.data) ? v.data : [v];
  return list.map((c) => {
    if (!isRecord(c)) throw new Error("not a Stripe charge object");
    return c;
  });
}

export const stripeAdapter: Adapter<StripeInput> = {
  name: "stripe",
  version: ADAPTER_VERSION,
  async collect(input, signal): Promise<AdapterResult> {
    if (!input || typeof input.order !== "string" || !input.order) return fail("stripe", "input.order must be a non-empty string");
    if (input.chargeId !== undefined && !/^(ch|py)_[A-Za-z0-9]+$/.test(input.chargeId)) return fail("stripe", "input.chargeId must look like ch_...");
    let now: Date;
    try {
      now = nowDate(input.now);
    } catch (e) {
      return fail("stripe", message(e));
    }
    const k = apiKey(input);
    if (k.error) return fail("stripe", k.error);
    const key = k.key;
    let raw: Uint8Array;
    if (input.fixture) {
      const r = await readBytes(input.fixture);
      if ("error" in r) return fail("stripe", r.error);
      raw = r.bytes;
    } else if (key) {
      const what = input.apiKeyEnv ? `the key in ${input.apiKeyEnv}` : "apiKey";
      if (!TEST_KEY.test(key)) {
        return fail("stripe", /^[rs]k_live_/.test(key) ? "refusing a live Stripe key: Guard reads test mode only" : `${what} must be a Stripe test key (sk_test_ or rk_test_)`);
      }
      const url = input.chargeId
        ? `https://api.stripe.com/v1/charges/${input.chargeId}`
        : `https://api.stripe.com/v1/charges/search?query=${encodeURIComponent(`metadata['order_id']:'${input.order.replace(/['\\]/g, "")}'`)}`;
      try {
        const res = await fetch(url, { method: "GET", headers: { Authorization: `Bearer ${key}` }, signal: signal ?? AbortSignal.timeout(15_000), redirect: "error" });
        raw = new Uint8Array(await res.arrayBuffer());
        if (!res.ok) return { facts: [], errors: [err("stripe", `Stripe answered HTTP ${res.status}`, res.status === 429 || res.status >= 500)] };
      } catch (e) {
        return { facts: [], errors: [err("stripe", `Stripe request failed: ${message(e).split(key).join("***")}`, true)] };
      }
    } else {
      return fail("stripe", "give a fixture file, a test-mode apiKey, or apiKeyEnv");
    }
    try {
      let list = charges(JSON.parse(text(raw)));
      if (input.chargeId) list = list.filter((c) => c.id === input.chargeId);
      else if (list.length > 1 || list.some((c) => isRecord(c.metadata) && c.metadata.order_id !== undefined)) {
        list = list.filter((c) => isRecord(c.metadata) && c.metadata.order_id === input.order);
      }
      if (list.length === 0) return fail("stripe", `no charge found for order ${input.order}`);
      if (list.length > 1) return fail("stripe", `${list.length} charges match order ${input.order}; v0 reads one charge per order`);
      const c = list[0]!;
      const paid = c.paid === true && c.status === "succeeded";
      const created = int(c.created, "created");
      const cur = typeof c.currency === "string" && c.currency ? c.currency.toLowerCase() : undefined;
      if (!cur) throw new Error("charge.currency missing");
      const dispute = isRecord(c.dispute) ? c.dispute : undefined;
      const disputeOpen = c.disputed === true && !(dispute && typeof dispute.status === "string" && CLOSED_DISPUTE.has(dispute.status));
      const amount = paid ? int(c.amount_captured ?? c.amount, "amount_captured") : 0;
      const refunded = int(c.amount_refunded ?? 0, "amount_refunded");
      const age = Math.max(0, Math.floor((now.getTime() - created * 1000) / 86_400_000));
      const rec = recorder("stripe", input.now);
      const hash = sha256(raw);
      const uri = `stripe:charge/${typeof c.id === "string" ? c.id : "unknown"}`;
      const o = input.order;
      return {
        facts: [
          rec("paid_cents", [o, amount], uri, hash),
          rec("stripe_refunded_cents", [o, refunded], uri, hash),
          rec("charge_age_days", [o, age], uri, hash),
          rec("dispute_open", [o], uri, hash, !disputeOpen),
          rec("currency", [o, symbolize(cur)], uri, hash),
        ],
        errors: [],
      };
    } catch (e) {
      return fail("stripe", message(e));
    }
  },
};
