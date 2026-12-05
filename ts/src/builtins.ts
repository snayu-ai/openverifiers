/**
 * Builtins: exact rational arithmetic with dimensions, and comparisons.
 * Port of `raw/builtins.py`. `null` means "no result" (dimension mismatch, division
 * by zero, non-integer exponent...): the builtin fails. Trusted code.
 */

import { Frac } from "./fraction.ts";
import { Compound, type Dims, makeDims, Num, type Subst, type Term, compareTerms } from "./terms.ts";

export const ARITH: ReadonlySet<string> = new Set(["+", "-", "*", "/", "^", "abs", "min", "max", "sort_args"]);
export const COMPARISONS: ReadonlySet<string> = new Set(["=", "!=", "<", "<=", ">", ">="]);

const MINUS_ONE = Frac.int(-1);

function dimsScale(d: Dims, k: Frac): Dims {
  return makeDims(d.map(([n, e]) => [n, e.mul(k)] as const));
}

function dimsAdd(a: Dims, b: Dims): Dims {
  const out = new Map<string, Frac>(a.map(([n, e]) => [n, e]));
  for (const [n, e] of b) out.set(n, (out.get(n) ?? Frac.ZERO).add(e));
  return makeDims(out);
}

function dimsEq(a: Dims, b: Dims): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i]![0] !== b[i]![0] || !a[i]![1].eq(b[i]![1])) return false;
  return true;
}

/** Apply one arithmetic builtin to evaluated arguments (`null`: it fails). */
export function applyOp(op: string, args: readonly Term[]): Term | null {
  if (op === "sort_args") {
    // Python unpacks `(t,) = args`, which raises on any other arity.
    if (args.length !== 1) throw new Error(`sort_args takes one argument, got ${args.length}`);
    const t = args[0]!;
    if (t.tag !== "app") return null;
    return new Compound(t.functor, [...t.args].sort(compareTerms));
  }
  const nums: Num[] = [];
  for (const a of args) {
    if (a.tag !== "num") return null;
    nums.push(a);
  }
  if (op === "-" && nums.length === 1) return new Num(nums[0]!.value.neg(), nums[0]!.dims);
  if (op === "abs" && nums.length === 1) return new Num(nums[0]!.value.abs(), nums[0]!.dims);
  if (nums.length !== 2) return null;
  const [x, y] = nums as [Num, Num];
  switch (op) {
    case "+":
    case "-":
    case "min":
    case "max": {
      if (!dimsEq(x.dims, y.dims)) return null;
      if (op === "+") return new Num(x.value.add(y.value), x.dims);
      if (op === "-") return new Num(x.value.sub(y.value), x.dims);
      const c = x.value.cmp(y.value);
      // Python's min/max return the first argument on a tie; equal values are equal terms.
      return new Num(op === "min" ? (c <= 0 ? x.value : y.value) : c >= 0 ? x.value : y.value, x.dims);
    }
    case "*":
      return new Num(x.value.mul(y.value), dimsAdd(x.dims, y.dims));
    case "/":
      if (y.value.isZero()) return null;
      return new Num(x.value.div(y.value), dimsAdd(x.dims, dimsScale(y.dims, MINUS_ONE)));
    case "^":
      if (y.dims.length || !y.value.isInt() || (x.value.isZero() && y.value.n < 0n)) return null;
      return new Num(x.value.pow(y.value.n), dimsScale(x.dims, y.value));
  }
  return null;
}

function evalT(t: Term, s: Subst | null): Term | null {
  if (t.tag === "var") {
    const b = s?.get(t.name);
    return b === undefined ? null : evalT(b, null);
  }
  if (t.tag !== "app") return t;
  const args: Term[] = [];
  for (const a of t.args) {
    const v = evalT(a, s);
    if (v === null) return null;
    args.push(v);
  }
  if (ARITH.has(t.functor)) return applyOp(t.functor, args);
  return new Compound(t.functor, args);
}

/** Evaluate an expression under a substitution; `null` if it fails or is not ground. */
export function evaluate(expr: Term, s: Subst): Term | null {
  return evalT(expr, s);
}

/** Evaluate a comparison literal. Ordering needs numbers of equal dimension. */
export function compare(op: string, left: Term, right: Term, s: Subst): boolean {
  const a = evaluate(left, s);
  const b = evaluate(right, s);
  if (a === null || b === null) return false;
  if (op === "=") return a.key === b.key;
  if (op === "!=") return a.key !== b.key;
  if (a.tag !== "num" || b.tag !== "num" || !dimsEq(a.dims, b.dims)) return false;
  const c = a.value.cmp(b.value);
  switch (op) {
    case "<":
      return c < 0;
    case "<=":
      return c <= 0;
    case ">":
      return c > 0;
    case ">=":
      return c >= 0;
  }
  return false;
}
