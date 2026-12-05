/**
 * The `fixture` adapter: facts read from a local JSON file, for demos and dry runs before a
 * real adapter is wired in. Not one of GUARD.md's source adapters: every fact it emits says
 * `fixture.<source>` as its adapter, so the console and receipts never pass it off as Stripe.
 * Enabled only by `"fixtureAdapter": true` in guard.config.json.
 *
 * File: `{ "<key>": [ { "pred": "paid_cents", "args": ["order_1042", 60000] } ], "errors": { "<key>": "message" } }`
 * Input: `{ "file": "stripe.facts.json", "key": "${target}", "source": "stripe" }`
 */

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { Adapter, AdapterResult, FactRecord } from "../facts/types.ts";
import { canonical, isRecord, sha256Hex } from "./util.ts";

export interface FixtureInput {
  file: string;
  key: string;
  source?: string;
}

export const fixtureAdapter: Adapter<FixtureInput> = {
  name: "fixture",
  version: "0.1.0",
  async collect(input): Promise<AdapterResult> {
    const source = `fixture.${input.source ?? "file"}`;
    const err = (message: string): AdapterResult => ({ facts: [], errors: [{ adapter: source, message, retriable: false }] });
    if (!isRecord(input) || typeof input.file !== "string" || typeof input.key !== "string") return err("fixture input needs file and key");
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(input.file, "utf8"));
    } catch (e) {
      return err(`cannot read ${input.file}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!isRecord(data)) return err(`${input.file} is not a JSON object`);
    const errors = isRecord(data.errors) ? data.errors : {};
    if (typeof errors[input.key] === "string") return { facts: [], errors: [{ adapter: source, message: errors[input.key] as string, retriable: true }] };
    const rows = data[input.key];
    if (rows === undefined) return { facts: [], errors: [] };
    if (!Array.isArray(rows)) return err(`${input.file}#${input.key} is not a list`);
    const fetchedAt = new Date().toISOString();
    const facts: FactRecord[] = rows.map((row, i) => ({
      pred: String(isRecord(row) ? row.pred : ""),
      args: isRecord(row) && Array.isArray(row.args) ? row.args : [],
      source: { adapter: source, version: "0.1.0", uri: `fixture:${basename(input.file)}#${input.key}/${i}`, fetchedAt, contentHash: `sha256:${sha256Hex(canonical(row))}` },
    }));
    return { facts, errors: [] };
  },
};
