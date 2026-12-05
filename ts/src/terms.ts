/**
 * RawOV terms: constants, variables, compounds, plus matching and ordering.
 *
 * Port of `raw/terms.py`. Every term carries `key`, a string equal for exactly the
 * terms Python's dataclass equality calls equal, so maps and sets can key on it.
 * Trusted code: small, total, no side effects.
 */

import { Frac } from "./fraction.ts";
import { cmpStr } from "./pyjson.ts";

/** A dimension vector: sorted `[base, exponent]` pairs, no zero exponents. */
export type Dims = ReadonlyArray<readonly [string, Frac]>;

/** An unambiguous, cheap encoding of a name inside a key: its length, then the name. */
export const q = (s: string): string => s.length + ":" + s;

export class Sym {
  readonly tag = "sym";
  readonly key: string;
  readonly ground = true;
  constructor(readonly name: string) {
    this.key = "y" + q(name);
  }
}

export class Str {
  readonly tag = "str";
  readonly key: string;
  readonly ground = true;
  constructor(readonly value: string) {
    this.key = "s" + q(value);
  }
}

export class Num {
  readonly tag = "num";
  readonly key: string;
  readonly ground = true;
  /** Values are stored in base units, so equal quantities are equal terms. */
  constructor(readonly value: Frac, readonly dims: Dims = []) {
    this.key = "n" + value.toString() + (dims.length ? "[" + dims.map(([k, e]) => q(k) + ":" + e.toString()).join(",") + "]" : "");
  }
}

export class Var {
  readonly tag = "var";
  readonly key: string;
  readonly ground = false;
  constructor(readonly name: string) {
    this.key = "v" + q(name);
  }
}

export class Compound {
  readonly tag = "app";
  readonly key: string;
  readonly ground: boolean;
  constructor(readonly functor: string, readonly args: readonly Term[]) {
    let k = "a" + q(functor) + "(";
    let g = true;
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (i) k += ",";
      k += a.key;
      if (!a.ground) g = false;
    }
    this.key = k + ")";
    this.ground = g;
  }
}

export type Term = Sym | Str | Num | Var | Compound;
export type Subst = ReadonlyMap<string, Term>;

export function makeDims(pairs: Iterable<readonly [string, Frac]>): Dims {
  const out: [string, Frac][] = [];
  for (const [k, v] of pairs) if (!v.isZero()) out.push([k, v]);
  return out.sort((a, b) => cmpStr(a[0], b[0]) || a[1].cmp(b[1]));
}

export const isGround = (t: Term): boolean => t.ground;

export function depth(t: Term): number {
  if (t.tag !== "app") return 0;
  let d = 0;
  for (const a of t.args) d = Math.max(d, depth(a));
  return 1 + d;
}

export function* variables(t: Term): Generator<string> {
  if (t.tag === "var") yield t.name;
  else if (t.tag === "app") for (const a of t.args) yield* variables(a);
}

export function addVariables(t: Term, out: Set<string>): Set<string> {
  if (t.tag === "var") out.add(t.name);
  else if (t.tag === "app" && !t.ground) for (const a of t.args) addVariables(a, out);
  return out;
}

export function substitute(t: Term, s: Subst): Term {
  if (t.tag === "var") return s.get(t.name) ?? t;
  if (t.tag === "app" && !t.ground) return new Compound(t.functor, t.args.map((a) => substitute(a, s)));
  return t;
}

/**
 * One-way matching of `pattern` against a ground term, extending `s` in place.
 * On failure `s` may hold partial bindings; callers pass a copy.
 */
export function match(pattern: Term, ground: Term, s: Map<string, Term>): boolean {
  if (pattern.tag === "var") {
    const bound = s.get(pattern.name);
    if (bound === undefined) {
      s.set(pattern.name, ground);
      return true;
    }
    return bound.key === ground.key;
  }
  if (pattern.tag === "app") {
    if (pattern.ground) return pattern.key === ground.key;
    if (ground.tag !== "app" || ground.functor !== pattern.functor || ground.args.length !== pattern.args.length) {
      return false;
    }
    for (let i = 0; i < pattern.args.length; i++) if (!match(pattern.args[i]!, ground.args[i]!, s)) return false;
    return true;
  }
  return pattern.key === ground.key;
}

/** Match argument lists of equal length. */
export function matchArgs(pattern: readonly Term[], ground: readonly Term[], s: Map<string, Term>): boolean {
  if (pattern.length !== ground.length) return false;
  for (let i = 0; i < pattern.length; i++) if (!match(pattern[i]!, ground[i]!, s)) return false;
  return true;
}

const RANK = { var: 0, num: 1, str: 2, sym: 3, app: 4 } as const;

function cmpDims(a: Dims, b: Dims): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const c = cmpStr(a[i]![0], b[i]![0]) || a[i]![1].cmp(b[i]![1]);
    if (c) return c;
  }
  return a.length - b.length;
}

/**
 * Standard term order: variables < numbers < strings < symbols < compounds.
 * Numbers order by dimension vector, then value. Compounds by arity, functor, arguments.
 */
export function compareTerms(a: Term, b: Term): number {
  const ra = RANK[a.tag];
  const rb = RANK[b.tag];
  if (ra !== rb) return ra - rb;
  switch (a.tag) {
    case "var":
      return cmpStr(a.name, (b as Var).name);
    case "num": {
      const y = b as Num;
      return cmpDims(a.dims, y.dims) || a.value.cmp(y.value);
    }
    case "str":
      return cmpStr(a.value, (b as Str).value);
    case "sym":
      return cmpStr(a.name, (b as Sym).name);
    case "app": {
      const y = b as Compound;
      if (a.args.length !== y.args.length) return a.args.length - y.args.length;
      const c = cmpStr(a.functor, y.functor);
      if (c) return c;
      for (let i = 0; i < a.args.length; i++) {
        const d = compareTerms(a.args[i]!, y.args[i]!);
        if (d) return d;
      }
      return 0;
    }
  }
}
