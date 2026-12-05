/**
 * ledger adapter: payment history for one order from a CSV or JSON file.
 *
 * Expected columns (CSV header row, or keys of each JSON object; JSON is an array of rows or
 * { "rows": [...] }):
 *   order         the order id, matched exactly
 *   kind          paid | refund | store_credit
 *   amount_cents  a non-negative integer (refunds are positive amounts)
 * Emits ledger_paid_cents, ledger_refunded_cents and store_credit_cents (sums over the rows of the
 * order). An order with no rows gives an error and no facts. A malformed row of the order gives
 * an error and no facts (fail closed); rows of other orders are ignored. contentHash is the
 * SHA-256 of the rows used, as canonical JSON, in file order.
 */

import { sha256 } from "./kernel.ts";
import type { Adapter, AdapterResult } from "./types.ts";
import { ADAPTER_VERSION, absPath, fail, isRecord, message, readBytes, recorder, text, type NowInput } from "./util.ts";

export interface LedgerInput {
  file: string;
  order: string;
  now?: NowInput;
}

export function parseCsv(src: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  let any = false;
  const s = src.charCodeAt(0) === 0xfeff ? src.slice(1) : src;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (q) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += ch;
    } else if (ch === '"') {
      q = true;
      any = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
      any = true;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      if (any || cell !== "") {
        row.push(cell);
        rows.push(row);
      }
      row = [];
      cell = "";
      any = false;
    } else {
      cell += ch;
      any = true;
    }
  }
  if (q) throw new Error("unterminated quote in CSV");
  if (any || cell !== "") {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

type Raw = { order: unknown; kind: unknown; amount_cents: unknown };

function loadRows(src: string, file: string): Raw[] {
  const trimmed = src.trimStart();
  if (file.toLowerCase().endsWith(".json") || trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const v: unknown = JSON.parse(src);
    const list = Array.isArray(v) ? v : isRecord(v) && Array.isArray(v.rows) ? v.rows : undefined;
    if (!list) throw new Error("JSON ledger must be an array of rows or { rows: [...] }");
    return list.map((r) => {
      if (!isRecord(r)) throw new Error("JSON ledger row is not an object");
      return { order: r.order, kind: r.kind, amount_cents: r.amount_cents };
    });
  }
  const table = parseCsv(src);
  const header = (table[0] ?? []).map((h) => h.trim());
  const idx = (n: string) => header.indexOf(n);
  const [io, ik, ia] = [idx("order"), idx("kind"), idx("amount_cents")];
  if (io < 0 || ik < 0 || ia < 0) throw new Error("ledger CSV needs the columns order, kind, amount_cents");
  return table.slice(1).map((r) => ({ order: r[io]?.trim(), kind: r[ik]?.trim(), amount_cents: r[ia]?.trim() }));
}

const KINDS = { paid: "ledger_paid_cents", refund: "ledger_refunded_cents", store_credit: "store_credit_cents" } as const;

export const ledgerAdapter: Adapter<LedgerInput> = {
  name: "ledger",
  version: ADAPTER_VERSION,
  async collect(input): Promise<AdapterResult> {
    if (!input || typeof input.file !== "string" || !input.file) return fail("ledger", "input.file must be a non-empty string");
    if (typeof input.order !== "string" || !input.order) return fail("ledger", "input.order must be a non-empty string");
    const read = await readBytes(input.file);
    if ("error" in read) return fail("ledger", read.error);
    try {
      const rows = loadRows(text(read.bytes), input.file);
      const used: { order: string; kind: string; amount_cents: number }[] = [];
      const sums = { paid: 0, refund: 0, store_credit: 0 };
      for (const [i, r] of rows.entries()) {
        if (r.order !== input.order) continue;
        const kind = r.kind;
        if (kind !== "paid" && kind !== "refund" && kind !== "store_credit") throw new Error(`row ${i + 1}: unknown kind ${JSON.stringify(kind)}`);
        const a = r.amount_cents;
        const n = typeof a === "number" ? a : typeof a === "string" && /^\d+$/.test(a) ? Number(a) : NaN;
        if (!Number.isSafeInteger(n) || n < 0) throw new Error(`row ${i + 1}: amount_cents must be a non-negative integer, got ${JSON.stringify(a)}`);
        sums[kind] += n;
        used.push({ order: input.order, kind, amount_cents: n });
        if (!Number.isSafeInteger(sums[kind])) throw new Error("amount overflow");
      }
      if (used.length === 0) return fail("ledger", `no ledger rows for order ${input.order}`);
      const hash = sha256(JSON.stringify(used));
      const uri = `file:${absPath(input.file)}#order=${input.order}`;
      const rec = recorder("ledger", input.now);
      return {
        facts: (Object.keys(KINDS) as (keyof typeof KINDS)[]).map((k) => rec(KINDS[k], [input.order, sums[k]], uri, hash)),
        errors: [],
      };
    } catch (e) {
      return fail("ledger", message(e));
    }
  },
};
