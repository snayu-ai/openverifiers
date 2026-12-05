/**
 * json adapter: a generic adapter for custom systems. Maps a JSON file to facts.
 *
 * mapping: a list of { pred, args, forEach?, neg? }. Each arg is one of
 *   "/a/b/0"                    an RFC 6901 JSON pointer (also "" for the whole value)
 *   { pointer, as? }            the same, with a type: "sym" | "str" | "int" | "dec"
 *   { literal }                 a constant: a symbol (string), a safe integer, { str } or { num }
 * Without forEach, pointers resolve against the document root and the mapping makes one fact.
 * With forEach (a pointer to an array), the mapping makes one fact per element and the pointers
 * resolve against that element.
 * Pointer values: an integer becomes a number, a non-integer number an exact decimal, and a
 * string becomes a symbol when it looks like one ([A-Za-z_][A-Za-z0-9_.-]*) and a string literal
 * otherwise (as: "sym" or "str" forces one). Booleans, null, objects and missing values are
 * errors: the fact is skipped and the error reported (fail closed, never a guess). Order: mapping
 * order, then array order. contentHash is the SHA-256 of the file.
 */

import { sha256 } from "./kernel.ts";
import type { Adapter, AdapterError, AdapterResult, FactArg, FactRecord } from "./types.ts";
import { ADAPTER_VERSION, absPath, err, fail, isRecord, message, readBytes, recorder, text, type NowInput } from "./util.ts";

export type JsonArgSpec = string | { pointer: string; as?: "sym" | "str" | "int" | "dec" } | { literal: FactArg };
export interface JsonMapping {
  pred: string;
  args: JsonArgSpec[];
  forEach?: string;
  neg?: boolean;
}
export interface JsonInput {
  file: string;
  mapping: JsonMapping[];
  now?: NowInput;
}

const PRED = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const SYMBOL = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const DECIMAL = /^-?(0|[1-9]\d*)(\.\d+)?$/;

function checkPointer(p: unknown): string {
  if (typeof p !== "string" || (p !== "" && !p.startsWith("/"))) throw new Error(`bad JSON pointer ${JSON.stringify(p)}: must be "" or start with "/"`);
  if (/~(?![01])/.test(p)) throw new Error(`bad JSON pointer ${JSON.stringify(p)}: "~" must be ~0 or ~1`);
  return p;
}

/** RFC 6901 evaluation. Throws when the pointer does not lead to a value. */
export function resolvePointer(doc: unknown, pointer: string): unknown {
  checkPointer(pointer);
  let cur = doc;
  if (pointer === "") return cur;
  for (const raw of pointer.slice(1).split("/")) {
    const tok = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9]\d*)$/.test(tok) || Number(tok) >= cur.length) throw new Error(`pointer ${pointer}: no index ${tok}`);
      cur = cur[Number(tok)];
    } else if (isRecord(cur) && Object.hasOwn(cur, tok)) {
      cur = cur[tok];
    } else {
      throw new Error(`pointer ${pointer}: no member ${JSON.stringify(tok)}`);
    }
  }
  return cur;
}

function toArg(v: unknown, as: string | undefined, where: string): FactArg {
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`${where}: not a finite number`);
    if (as === "str" || as === "sym") throw new Error(`${where}: a number cannot be as: ${as}`);
    if (Number.isInteger(v) && as !== "dec") {
      if (!Number.isSafeInteger(v)) throw new Error(`${where}: integer too large`);
      return v;
    }
    const s = String(v);
    if (!DECIMAL.test(s)) throw new Error(`${where}: number ${s} has no exact decimal form`);
    return { num: s };
  }
  if (typeof v === "string") {
    if (as === "int") {
      if (!/^-?\d+$/.test(v) || !Number.isSafeInteger(Number(v))) throw new Error(`${where}: not an integer string`);
      return Number(v);
    }
    if (as === "dec") {
      if (!DECIMAL.test(v)) throw new Error(`${where}: not an exact decimal string`);
      return { num: v };
    }
    if (as === "str") return { str: v };
    if (as === "sym" || SYMBOL.test(v)) {
      if (!SYMBOL.test(v)) throw new Error(`${where}: not usable as a symbol`);
      return v;
    }
    return { str: v };
  }
  throw new Error(`${where}: ${v === null ? "null" : typeof v === "object" ? "an object or array" : typeof v} cannot be a fact argument`);
}

function validateLiteral(l: unknown): FactArg {
  if (typeof l === "string" && l) return l;
  if (typeof l === "number" && Number.isSafeInteger(l)) return l;
  if (isRecord(l) && typeof l.str === "string") return { str: l.str };
  if (isRecord(l) && typeof l.num === "string" && DECIMAL.test(l.num)) return { num: l.num };
  throw new Error(`bad literal ${JSON.stringify(l)}`);
}

export const jsonAdapter: Adapter<JsonInput> = {
  name: "json",
  version: ADAPTER_VERSION,
  async collect(input): Promise<AdapterResult> {
    if (!input || typeof input.file !== "string" || !input.file) return fail("json", "input.file must be a non-empty string");
    if (!Array.isArray(input.mapping) || input.mapping.length === 0) return fail("json", "input.mapping must be a non-empty array");
    try {
      for (const m of input.mapping) {
        if (!isRecord(m) || typeof m.pred !== "string" || !PRED.test(m.pred) || !Array.isArray(m.args)) throw new Error("each mapping needs a valid pred and an args array");
        if (m.forEach !== undefined) checkPointer(m.forEach);
        for (const a of m.args) {
          if (typeof a === "string") checkPointer(a);
          else if (isRecord(a) && "pointer" in a) {
            checkPointer(a.pointer);
            if (a.as !== undefined && !["sym", "str", "int", "dec"].includes(a.as as string)) throw new Error(`bad "as": ${String(a.as)}`);
          } else if (isRecord(a) && "literal" in a) validateLiteral(a.literal);
          else throw new Error(`bad arg spec ${JSON.stringify(a)}`);
        }
      }
    } catch (e) {
      return fail("json", message(e));
    }
    const read = await readBytes(input.file);
    if ("error" in read) return fail("json", read.error);
    let doc: unknown;
    try {
      doc = JSON.parse(text(read.bytes));
    } catch (e) {
      return fail("json", `not valid JSON: ${message(e)}`);
    }
    const rec = recorder("json", input.now);
    const hash = sha256(read.bytes);
    const base = `file:${absPath(input.file)}`;
    const facts: FactRecord[] = [];
    const errors: AdapterError[] = [];
    for (const m of input.mapping) {
      const scopes: { value: unknown; at: string }[] = [];
      if (m.forEach !== undefined) {
        try {
          const arr = resolvePointer(doc, m.forEach);
          if (!Array.isArray(arr)) throw new Error(`forEach ${m.forEach}: not an array`);
          arr.forEach((value, i) => scopes.push({ value, at: `${m.forEach}/${i}` }));
        } catch (e) {
          errors.push(err("json", message(e)));
          continue;
        }
      } else scopes.push({ value: doc, at: "" });
      for (const s of scopes) {
        try {
          const args = m.args.map((a, i): FactArg => {
            const where = `${m.pred} arg ${i + 1} at ${s.at || "/"}`;
            if (typeof a === "string") return toArg(resolvePointer(s.value, a), undefined, where);
            if ("literal" in a) return validateLiteral(a.literal);
            return toArg(resolvePointer(s.value, a.pointer), a.as, where);
          });
          facts.push(rec(m.pred, args, `${base}#${s.at}`, hash, m.neg === true));
        } catch (e) {
          errors.push(err("json", message(e)));
        }
      }
    }
    return { facts, errors };
  },
};
