/**
 * Fact records to kernel facts (GUARD.md section 3). Untrusted glue: it only builds the
 * program the checker then re-checks.
 */

import { Frac } from "../fraction.ts";
import { Atom, type Fact } from "../program.ts";
import { Num, Str, Sym, type Term } from "../terms.ts";
import type { FactArg, FactRecord } from "./types.ts";

const DECIMAL = /^-?(0|[1-9]\d*)(\.\d+)?$/;

/** An exact decimal string ("12.50", "-3") as a fraction; anything else throws. */
export function decimal(s: string): Frac {
  if (!DECIMAL.test(s)) throw new Error(`not an exact decimal: ${JSON.stringify(s)}`);
  const neg = s.startsWith("-");
  const [whole, part = ""] = (neg ? s.slice(1) : s).split(".");
  const n = BigInt(whole! + part) * (neg ? -1n : 1n);
  return Frac.of(n, 10n ** BigInt(part.length));
}

export function argTerm(a: FactArg): Term {
  if (typeof a === "string") {
    if (!a) throw new Error("an empty symbol");
    return new Sym(a);
  }
  if (typeof a === "number") {
    if (!Number.isSafeInteger(a)) throw new Error(`not a safe integer (use { num: "..." }): ${a}`);
    return new Num(Frac.int(a));
  }
  if ("str" in a) return new Str(a.str);
  return new Num(decimal(a.num));
}

export function recordAtom(r: FactRecord): Atom {
  if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(r.pred)) throw new Error(`bad predicate name: ${JSON.stringify(r.pred)}`);
  return new Atom(r.pred, r.args.map(argTerm), r.neg ?? false);
}

/** A stable id: the adapter and a hash of the atom and its source hash. */
export function factId(r: FactRecord): string {
  const h = new Bun.CryptoHasher("sha256").update(`${recordAtom(r).ident}\u0000${r.source.contentHash}`).digest("hex");
  return `f:${r.source.adapter}:${h.slice(0, 16)}`;
}

/** The kernel fact for a record; its origin names the adapter. */
export function toKernelFact(r: FactRecord): Fact {
  return { id: factId(r), atom: recordAtom(r), origin: `fact:adapter.${r.source.adapter}`, span: null };
}

/** An agent-supplied record, renamed so a policy can never mistake it for evidence. */
export function claimed(r: FactRecord): FactRecord {
  return { ...r, pred: `claimed_${r.pred}`, source: { ...r.source, adapter: "caller" } };
}

export function sha256(bytes: string | Uint8Array): string {
  return `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`;
}
