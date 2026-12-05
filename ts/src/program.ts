/**
 * RawOV programs: atoms, literals, rules, facts, domains, world policies.
 * Port of `raw/program.py`: the data model, `validate`, `effectiveBody` and
 * `strataViolations`. The evaluator and checker share these definitions. Trusted code.
 */

import { COMPARISONS } from "./builtins.ts";
import { pyRepr, cmpStr } from "./pyjson.ts";
import { addVariables, q, type Term, Var } from "./terms.ts";

/** Origin prefixes, in increasing order of how much they are taken on trust. */
export const ORIGIN_KINDS: readonly string[] = ["axiom", "fact", "import", "domain", "assume"];

/** `p(t1..tn)`, or the strong negation `neg p(t1..tn)` when `neg`. */
export class Atom {
  /** Predicate key: `p` or `neg p` (separate relations). Python's `Atom.key`. */
  readonly key: string;
  /** Identity: equal for exactly the atoms Python calls equal. */
  readonly ident: string;
  readonly ground: boolean;
  constructor(readonly pred: string, readonly args: readonly Term[] = [], readonly neg = false) {
    this.key = neg ? "neg " + pred : pred;
    let id = (neg ? "-" : "+") + q(pred) + "(";
    let g = true;
    for (let i = 0; i < args.length; i++) {
      if (i) id += ",";
      id += args[i]!.key;
      if (!args[i]!.ground) g = false;
    }
    this.ident = id + ")";
    this.ground = g;
  }

  complement(): Atom {
    return new Atom(this.pred, this.args, !this.neg);
  }

  toString(): string {
    return this.ident;
  }
}

export type Literal =
  | { readonly t: "pos"; readonly atom: Atom }
  /** `not atom`. Closed world: underivable. Open world: complement derived. */
  | { readonly t: "naf"; readonly atom: Atom }
  /** `X is expr`: bind X to the value of a ground arithmetic expression. */
  | { readonly t: "is"; readonly v: Var; readonly expr: Term }
  | { readonly t: "cmp"; readonly op: string; readonly left: Term; readonly right: Term };

export const Pos = (atom: Atom): Literal => ({ t: "pos", atom });
export const Naf = (atom: Atom): Literal => ({ t: "naf", atom });
export const Assign = (v: Var, expr: Term): Literal => ({ t: "is", v, expr });
export const Compare = (op: string, left: Term, right: Term): Literal => ({ t: "cmp", op, left, right });

/** Where an item came from in OV source (1-based, end exclusive). */
export interface Span {
  readonly file: string;
  readonly line: number;
  readonly col: number;
  readonly endLine: number;
  readonly endCol: number;
}

export interface Rule {
  readonly id: string;
  readonly head: Atom;
  readonly body: readonly Literal[];
  readonly span: Span | null;
}

/** A ground atom with an origin `kind:name`. */
export interface Fact {
  readonly id: string;
  readonly atom: Atom;
  readonly origin: string;
  readonly span: Span | null;
}

/** The assumption a fact stands for (`assume:name`), or null. May be the empty string. */
export function assumptionOf(f: Fact): string | null {
  const i = f.origin.indexOf(":");
  const kind = i < 0 ? f.origin : f.origin.slice(0, i);
  return kind === "assume" ? (i < 0 ? "" : f.origin.slice(i + 1)) : null;
}

export interface World {
  readonly pred: string;
  readonly closed: boolean;
}

/** A finite candidate set: facts `pred(...args, v)` for each value; `complete` false if cut off. */
export interface Domain {
  readonly id: string;
  readonly pred: string;
  readonly args: readonly Term[];
  readonly values: readonly Term[];
  readonly complete: boolean;
  readonly span: Span | null;
}

export function* domainFacts(d: Domain): Generator<Fact> {
  for (let i = 0; i < d.values.length; i++) {
    yield { id: `${d.id}#${i}`, atom: new Atom(d.pred, [...d.args, d.values[i]!]), origin: `domain:${d.id}`, span: d.span };
  }
}

export class Program {
  private readonly closedSet: ReadonlySet<string>;
  constructor(
    readonly worlds: readonly World[] = [],
    readonly facts: readonly Fact[] = [],
    readonly rules: readonly Rule[] = [],
    readonly domains: readonly Domain[] = [],
  ) {
    this.closedSet = new Set(worlds.filter((w) => w.closed).map((w) => w.pred));
  }

  /** World policy of a predicate name. Open is the default. */
  closed(pred: string): boolean {
    return this.closedSet.has(pred);
  }

  *allFacts(): Generator<Fact> {
    yield* this.facts;
    for (const d of this.domains) yield* domainFacts(d);
  }

  assumptions(): Set<string> {
    const out = new Set<string>();
    for (const f of this.facts) {
      const a = assumptionOf(f);
      if (a !== null) out.add(a);
    }
    return out;
  }

  incompletePreds(): Set<string> {
    return new Set(this.domains.filter((d) => !d.complete).map((d) => d.pred));
  }
}

/** Apply world policies: open-world `not p` becomes the literal `neg p` (and back). */
export function effectiveBody(rule: Rule, program: Program): Literal[] {
  return rule.body.map((lit) => (lit.t === "naf" && !program.closed(lit.atom.pred) ? Pos(lit.atom.complement()) : lit));
}

function atomVars(a: Atom, out = new Set<string>()): Set<string> {
  for (const t of a.args) addVariables(t, out);
  return out;
}

const sortedNames = (xs: Iterable<string>) => [...xs].sort(cmpStr);

/** Static well-formedness errors (empty = well formed). */
export function validate(program: Program): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  const ids = [...program.facts.map((f) => f.id), ...program.rules.map((r) => r.id), ...program.domains.map((d) => d.id)];
  for (const id of ids) {
    if (seen.has(id)) errors.push(`duplicate id ${pyRepr(id)}`);
    seen.add(id);
  }
  const counts = new Map<string, number>();
  for (const w of program.worlds) counts.set(w.pred, (counts.get(w.pred) ?? 0) + 1);
  for (const p of sortedNames([...counts].filter(([, c]) => c > 1).map(([p]) => p))) {
    errors.push(`world policy for ${pyRepr(p)} declared more than once`);
  }
  for (const f of program.facts) {
    if (!f.atom.ground) errors.push(`fact ${pyRepr(f.id)} is not ground`);
    const i = f.origin.indexOf(":");
    if (i < 0 || !ORIGIN_KINDS.includes(f.origin.slice(0, i))) {
      errors.push(`fact ${pyRepr(f.id)} has bad origin ${pyRepr(f.origin)}`);
    }
  }
  for (const d of program.domains) {
    if (![...d.args, ...d.values].every((t) => t.ground)) errors.push(`domain ${pyRepr(d.id)} is not ground`);
  }
  for (const r of program.rules) for (const e of safety(r)) errors.push(`rule ${pyRepr(r.id)}: ${e}`);
  return errors;
}

function safety(rule: Rule): string[] {
  const out: string[] = [];
  const bound = new Set<string>();
  rule.body.forEach((lit, idx) => {
    const i = idx + 1;
    if (lit.t === "pos") {
      atomVars(lit.atom, bound);
      return;
    }
    let reads: Set<string>;
    if (lit.t === "naf") reads = atomVars(lit.atom);
    else if (lit.t === "cmp") {
      if (!COMPARISONS.has(lit.op)) out.push(`literal ${i}: unknown comparison ${pyRepr(lit.op)}`);
      reads = addVariables(lit.right, addVariables(lit.left, new Set()));
    } else {
      reads = addVariables(lit.expr, new Set());
      if (bound.has(lit.v.name)) out.push(`literal ${i}: ${lit.v.name} is already bound (use =)`);
    }
    const unbound = sortedNames([...reads].filter((v) => !bound.has(v)));
    if (unbound.length) out.push(`literal ${i} reads unbound variable(s) ${unbound.join(", ")}`);
    if (lit.t === "is") bound.add(lit.v.name);
  });
  const free = sortedNames([...atomVars(rule.head)].filter((v) => !bound.has(v)));
  if (free.length) out.push(`head variable(s) ${free.join(", ")} not bound by the body`);
  return out;
}

/** Check a stratum assignment: >= for positive, > for closed-world negation. */
export function strataViolations(program: Program, strata: ReadonlyMap<string, number>): string[] {
  const s = (k: string) => strata.get(k) ?? 0;
  const out: string[] = [];
  for (const r of program.rules) {
    const h = s(r.head.key);
    for (const lit of effectiveBody(r, program)) {
      if (lit.t === "pos" && s(lit.atom.key) > h) out.push(`rule ${pyRepr(r.id)}: ${lit.atom.key} is in a higher stratum than its head`);
      if (lit.t === "naf" && s(lit.atom.key) >= h) out.push(`rule ${pyRepr(r.id)}: 'not ${lit.atom.key}' is not in a lower stratum`);
    }
  }
  return out;
}
