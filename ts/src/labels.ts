/**
 * Assumption labels over signed environments (ATMS-style). Port of `raw/labels.py`.
 *
 * A literal is `(name, true)` (assumption active) or `(name, false)` (not active).
 * An environment is a set of literals; a label is a set of environments (an
 * antichain once minimised): the atom holds in every context satisfying one of them.
 * `TRUE` is `{{}}`, `FALSE` is `{}`. Trusted code.
 */

import { cmpStr } from "./pyjson.ts";

export interface Lit {
  readonly n: string;
  readonly s: boolean;
}

const tok = (n: string, s: boolean) => (s ? "+" : "-") + n;
const cmpLit = (a: Lit, b: Lit) => cmpStr(a.n, b.n) || (a.s === b.s ? 0 : a.s ? 1 : -1);

/** An environment: literals in Python's `env_key` order, deduplicated. */
export class Env {
  readonly key: string;
  private readonly toks: Set<string>;
  private constructor(readonly lits: readonly Lit[]) {
    this.toks = new Set(lits.map((l) => tok(l.n, l.s)));
    let k = "";
    for (const t of this.toks) k += t.length + ":" + t;
    this.key = k;
  }

  static of(lits: Iterable<Lit>): Env {
    const seen = new Map<string, Lit>();
    for (const l of lits) seen.set(tok(l.n, l.s), l);
    return new Env([...seen.values()].sort(cmpLit));
  }

  get size(): number {
    return this.lits.length;
  }

  has(n: string, s: boolean): boolean {
    return this.toks.has(tok(n, s));
  }

  /** `this <= other` as sets. */
  subsetOf(other: Env): boolean {
    if (this.lits.length > other.lits.length) return false;
    for (const t of this.toks) if (!other.toks.has(t)) return false;
    return true;
  }

  union(other: Env): Env {
    if (other.lits.length === 0) return this;
    if (this.lits.length === 0) return other;
    return Env.of([...this.lits, ...other.lits]);
  }
}

/** Python's `(len(e), env_key(e))` order. */
export function cmpEnv(a: Env, b: Env): number {
  if (a.size !== b.size) return a.size - b.size;
  for (let i = 0; i < a.size; i++) {
    const c = cmpLit(a.lits[i]!, b.lits[i]!);
    if (c) return c;
  }
  return 0;
}

/** Python's `env_key` order alone (literals, shorter prefix first). */
export function cmpEnvKey(a: Env, b: Env): number {
  const n = Math.min(a.size, b.size);
  for (let i = 0; i < n; i++) {
    const c = cmpLit(a.lits[i]!, b.lits[i]!);
    if (c) return c;
  }
  return a.size - b.size;
}

/**
 * A set of environments, kept in `label_key` order. Not necessarily minimal:
 * `minimal` is true only for labels built by `minimize` (or known constants), never
 * for labels read from a trace, so the checker re-minimises whatever it is given.
 */
export class Label {
  readonly key: string;
  private readonly keys: Set<string>;
  private constructor(readonly envs: readonly Env[], readonly minimal: boolean) {
    this.keys = new Set(envs.map((e) => e.key));
    this.key = envs.length + ":" + envs.map((e) => e.key).join("|");
  }

  static of(envs: Iterable<Env>): Label {
    const seen = new Map<string, Env>();
    for (const e of envs) if (!seen.has(e.key)) seen.set(e.key, e);
    return new Label([...seen.values()].sort(cmpEnv), false);
  }

  /** Only for an antichain of consistent environments (what `minimize` returns). */
  static minimalOf(envs: Env[]): Label {
    return new Label(envs.sort(cmpEnv), true);
  }

  get size(): number {
    return this.envs.length;
  }

  get empty(): boolean {
    return this.envs.length === 0;
  }

  hasEnv(e: Env): boolean {
    return this.keys.has(e.key);
  }

  eq(o: Label): boolean {
    return this.key === o.key;
  }

  /** `this <= other` as sets of environments. */
  subsetOf(o: Label): boolean {
    for (const k of this.keys) if (!o.keys.has(k)) return false;
    return true;
  }
}

export const EMPTY_ENV = Env.of([]);
export const TRUE = Label.minimalOf([EMPTY_ENV]);
export const FALSE = Label.minimalOf([]);

export function assumption(name: string): Label {
  return Label.minimalOf([Env.of([{ n: name, s: true }])]);
}

export function consistent(env: Env): boolean {
  const ls = env.lits;
  for (let i = 1; i < ls.length; i++) if (ls[i]!.n === ls[i - 1]!.n) return false;
  return true;
}

/** Drop inconsistent environments and every proper superset of another one. */
export function minimize(envs: Iterable<Env>): Label {
  const uniq = new Map<string, Env>();
  for (const e of envs) if (!uniq.has(e.key) && consistent(e)) uniq.set(e.key, e);
  const sorted = [...uniq.values()].sort((a, b) => a.size - b.size);
  const kept: Env[] = [];
  for (const env of sorted) if (!kept.some((k) => k.subsetOf(env))) kept.push(env);
  return Label.minimalOf(kept);
}

export function disjoin(a: Label, b: Label): Label {
  return minimize([...a.envs, ...b.envs]);
}

const isTrue = (l: Label) => l.size === 1 && l.envs[0]!.size === 0;

export function conjoin(a: Label, b: Label): Label {
  if (isTrue(a)) return b.minimal ? b : minimize(b.envs);
  if (isTrue(b)) return a.minimal ? a : minimize(a.envs);
  const out: Env[] = [];
  for (const x of a.envs) for (const y of b.envs) out.push(x.union(y));
  return minimize(out);
}

/** Label of a conjunction: minimised unions over the cross product. */
export function combine(labels: Iterable<Label>): Label {
  let out = TRUE;
  for (const lab of labels) {
    out = conjoin(out, lab);
    if (out.empty) break;
  }
  return out;
}

/** Label of `not p` given the complete label of `p`: minimal hitting sets, flipped. */
export function negate(label: Label): Label {
  let out = TRUE;
  for (const env of label.envs) {
    out = conjoin(out, Label.of(env.lits.map((l) => Env.of([{ n: l.n, s: !l.s }]))));
    if (out.empty) break;
  }
  return out;
}

/** Does the context (set of active assumptions) satisfy the environment? */
export function satisfied(env: Env, context: ReadonlySet<string>): boolean {
  for (const l of env.lits) if (context.has(l.n) !== l.s) return false;
  return true;
}

export function holds(label: Label, context: ReadonlySet<string>): boolean {
  return label.envs.some((e) => satisfied(e, context));
}

/** Is `env` implied by the label (some environment of it is a subset)? */
export function subsumed(env: Env, label: Label): boolean {
  return label.envs.some((e) => e.subsetOf(env));
}

/** Does `big` hold wherever `small` holds? */
export function covers(big: Label, small: Label): boolean {
  return small.envs.every((e) => subsumed(e, big));
}

/** Remove environments that contain a nogood. */
export function prune(label: Label, nogoods: Label): Label {
  return Label.of(label.envs.filter((e) => !subsumed(e, nogoods)));
}
