/**
 * Fake adapters for Guard tests and the local demo. They read the JSON fixtures in this
 * folder and emit exactly the fact names of GUARD.md section 3, with sources and content
 * hashes, so the decision procedure sees what the real adapters (branch guard/facts) emit.
 * They are not the real adapters.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Adapter, AdapterResult, FactArg, FactRecord } from "../../../src/facts/types.ts";

export const FIXTURES = import.meta.dir;
const FETCHED = "2026-12-05T10:00:00Z";

function sha(s: string): string {
  return `sha256:${new Bun.CryptoHasher("sha256").update(s).digest("hex")}`;
}

function rec(adapter: string, uri: string, raw: string, pred: string, ...args: FactArg[]): FactRecord {
  return { pred, args, source: { adapter, version: "0.0.0-fake", uri, fetchedAt: FETCHED, contentHash: sha(raw) } };
}

const fixture = (input: { fixture?: string; file?: string }, fallback: string) => JSON.parse(readFileSync(input.fixture ?? input.file ?? join(FIXTURES, fallback), "utf8"));

export const fakeStripe: Adapter<{ order: string; fixture?: string }> = {
  name: "stripe",
  version: "0.0.0-fake",
  async collect(input): Promise<AdapterResult> {
    const data = fixture(input, "stripe.json");
    const err = data.errors?.[input.order];
    if (err) return { facts: [], errors: [{ adapter: "stripe", message: err, retriable: true }] };
    const o = data.orders[input.order];
    if (!o) return { facts: [], errors: [] };
    const raw = JSON.stringify(o);
    const uri = `stripe:charge/${o.charge}`;
    const facts = [
      rec("stripe", uri, raw, "paid_cents", input.order, o.paid_cents),
      rec("stripe", uri, raw, "charge_age_days", input.order, o.age_days),
      rec("stripe", uri, raw, "currency", input.order, o.currency),
    ];
    if (o.refunded_cents) facts.push(rec("stripe", uri, raw, "stripe_refunded_cents", input.order, o.refunded_cents));
    if (o.dispute_open) facts.push(rec("stripe", uri, raw, "dispute_open", input.order));
    return { facts, errors: [] };
  },
};

export const fakeLedger: Adapter<{ order: string; file?: string }> = {
  name: "ledger",
  version: "0.0.0-fake",
  async collect(input): Promise<AdapterResult> {
    const o = fixture(input, "ledger.json").orders[input.order];
    if (!o) return { facts: [], errors: [] };
    const raw = JSON.stringify(o);
    const uri = `file:ledger.json#row${o.row}`;
    const facts = [rec("ledger", uri, raw, "ledger_paid_cents", input.order, o.paid_cents), rec("ledger", uri, raw, "ledger_refunded_cents", input.order, o.refunded_cents)];
    if (o.store_credit_cents !== undefined) facts.push(rec("ledger", uri, raw, "store_credit_cents", input.order, o.store_credit_cents));
    return { facts, errors: [] };
  },
};

/** The tests adapter's facts, from a fixture of past runs (the real one runs the command). */
export const fakeTests: Adapter<{ repo: string; rev: string; command: string[]; fixture?: string }> = {
  name: "tests",
  version: "0.0.0-fake",
  async collect(input): Promise<AdapterResult> {
    const run = fixture(input, "tests.json").runs[input.rev];
    if (!run) return { facts: [], errors: [] };
    const c = `c_${input.rev.slice(0, 12)}`;
    const raw = JSON.stringify(run);
    const uri = `git:${input.repo}@${input.rev}`;
    const facts = [rec("tests", uri, raw, "tests_ran", c), rec("tests", uri, raw, run.result === "passed" ? "tests_passed" : "tests_failed", c)];
    for (const n of run.failed_cases ?? []) facts.push(rec("tests", uri, raw, "test_case_failed", c, { str: n }));
    if (run.dirty) facts.push(rec("git", `git:${input.repo}`, raw, "dirty", c));
    return { facts, errors: [] };
  },
};

/** Never answers: for the timeout test. */
export const hangingAdapter: Adapter<unknown> = {
  name: "hang",
  version: "0.0.0-fake",
  collect: () => new Promise(() => {}),
};

export const fakeRegistry = () =>
  new Map<string, Adapter<any>>([
    ["stripe", fakeStripe],
    ["ledger", fakeLedger],
    ["tests", fakeTests],
    ["hang", hangingAdapter],
  ]);
