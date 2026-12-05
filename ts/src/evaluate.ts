/**
 * Semi-naive bottom-up evaluation with assumption labels and stratified negation.
 * Port of `kernel/evaluate.py` and `kernel/strata.py`.
 *
 * Untrusted: everything it produces is a trace the checker re-verifies. Budgets
 * never produce a guess: exceeding one marks the stratum incomplete and stops there.
 */

import { compare, evaluate as evalExpr } from "./builtins.ts";
import { type Index, indexAdd } from "./checker.ts";
import * as L from "./labels.ts";
import type { Label } from "./labels.ts";
import { assumptionOf, Atom, effectiveBody, type Literal, type Program, type Rule, type Span, validate } from "./program.ts";
import { cmpStr } from "./pyjson.ts";
import { depth, matchArgs, substitute, type Term } from "./terms.ts";
import type { NafRef, Step, Trace } from "./trace.ts";

export class InvalidProgram extends Error {
  constructor(readonly errors: string[]) {
    super(errors.join("; "));
    this.name = "InvalidProgram";
  }
}

export class NotStratifiable extends Error {
  constructor(readonly cycle: string[], readonly ruleId: string) {
    super(`program is not stratifiable: 'not' in rule '${ruleId}' sits on the dependency cycle ${cycle.join(" -> ")}`);
    this.name = "NotStratifiable";
  }
}

export interface Budget {
  maxSteps: number;
  maxAtoms: number;
  maxDepth: number;
  maxLabel: number;
  timeoutMs: number;
}

export const DEFAULT_BUDGET: Budget = { maxSteps: 200_000, maxAtoms: 200_000, maxDepth: 12, maxLabel: 64, timeoutMs: 60_000 };

/** A derivation the evaluator could not complete (informational, untrusted). */
export interface Blocked {
  ruleId: string;
  reason: string;
  atom: Atom;
  detail: string;
}

/** Smallest strata with s(head) >= s(pos body) and s(head) > s(closed 'not' body). */
export function stratify(program: Program): Map<string, number> {
  const edges: [string, string, number, string][] = [];
  const strata = new Map<string, number>();
  for (const f of program.allFacts()) strata.set(f.atom.key, 0);
  for (const r of program.rules) {
    strata.set(r.head.key, 0);
    for (const lit of effectiveBody(r, program)) {
      if (lit.t === "pos" || lit.t === "naf") {
        strata.set(lit.atom.key, 0);
        edges.push([lit.atom.key, r.head.key, lit.t === "naf" ? 1 : 0, r.id]);
      }
    }
  }
  const limit = strata.size;
  let changed = true;
  while (changed) {
    changed = false;
    for (const [src, dst, w] of edges) {
      const v = strata.get(src)! + w;
      if (v > strata.get(dst)!) {
        strata.set(dst, v);
        changed = true;
        if (v > limit) throw new NotStratifiable(...negativeCycle(edges, dst));
      }
    }
  }
  return strata;
}

function negativeCycle(edges: [string, string, number, string][], start: string): [string[], string] {
  const succ = new Map<string, string[]>();
  for (const [src, dst] of edges) {
    const xs = succ.get(src);
    if (xs) xs.push(dst);
    else succ.set(src, [dst]);
  }
  for (const [src, dst, w, rid] of edges) {
    if (w !== 1) continue;
    const parent = new Map<string, string | null>([[dst, null]]);
    const queue = [dst];
    while (queue.length) {
      const node = queue.shift()!;
      if (node === src) {
        const path = [src];
        for (let p = parent.get(src); p !== null && p !== undefined; p = parent.get(p)) path.push(p);
        return [[...path.reverse(), dst], rid];
      }
      for (const nxt of succ.get(node) ?? []) {
        if (!parent.has(nxt)) {
          parent.set(nxt, node);
          queue.push(nxt);
        }
      }
    }
  }
  return [[start], ""];
}

class Exhausted extends Error {}

interface Match {
  subst: Map<string, Term>;
  premises: number[];
  naf: NafRef[];
  labels: Label[];
  trunc: boolean;
}

class State {
  readonly steps: Step[] = [];
  readonly latest = new Map<string, number>();
  readonly index: Index = new Map();
  readonly truncated = new Map<string, Atom>();
  readonly blocked: Blocked[] = [];
  readonly incomplete = new Set<number>();

  constructor(readonly program: Program, readonly budget: Budget, readonly strata: Map<string, number>, readonly deadline: number) {}

  label(a: Atom): Label {
    const sid = this.latest.get(a.ident);
    return sid === undefined ? L.FALSE : this.steps[sid]!.label;
  }

  add(head: Atom, combo: Label, stratum: number, ruleId: string, subst: (readonly [string, Term])[], premises: number[], naf: NafRef[], span: Span | null, trunc: boolean): boolean {
    const old = this.label(head);
    let next = L.minimize([...old.envs, ...combo.envs]);
    if (next.size > this.budget.maxLabel) {
      next = L.Label.of(next.envs.slice(0, this.budget.maxLabel)); // envs are in (len, env_key) order
      trunc = true;
    }
    if (trunc) {
      // A truncated label may be missing environments: stop before anything negates over it.
      this.truncated.set(head.ident, head);
      this.incomplete.add(stratum);
    }
    if (next.eq(old)) return false;
    const prev = this.latest.get(head.ident);
    if (this.steps.length >= this.budget.maxSteps || (prev === undefined && this.latest.size >= this.budget.maxAtoms)) {
      this.blocked.push({ ruleId, reason: "budget", atom: head, detail: "step or atom budget" });
      throw new Exhausted();
    }
    if (performance.now() > this.deadline) {
      this.blocked.push({ ruleId, reason: "budget", atom: head, detail: "time budget" });
      throw new Exhausted();
    }
    const id = this.steps.length;
    this.steps.push({ id, kind: "fired", ruleId, conclusion: head, label: next, stratum, subst, premises, naf, prev: prev ?? null, span, reason: "" });
    if (prev === undefined) indexAdd(this.index, head);
    this.latest.set(head.ident, id);
    return true;
  }
}

/**
 * Call `visit` for every body match. Literal `deltaPos` (if not null) ranges over
 * `delta` only. Candidate lists are copied when a literal is reached, as Python's
 * generator does, so atoms added meanwhile are seen exactly when Python sees them.
 */
function forEachMatch(st: State, rule: Rule, body: readonly Literal[], deltaPos: number | null, delta: Index, visit: (p: Match) => void): void {
  const go = (i: number, p: Match): void => {
    if (i === body.length) {
      visit(p);
      return;
    }
    const lit = body[i]!;
    if (lit.t === "pos") {
      const source = i === deltaPos ? delta : st.index;
      const byFirst = source.get(lit.atom.key);
      if (!byFirst) return;
      const each = (cand: Atom) => {
        const s2 = new Map(p.subst);
        if (!matchArgs(lit.atom.args, cand.args, s2)) return;
        const sid = st.latest.get(cand.ident)!;
        go(i + 1, {
          subst: s2,
          premises: [...p.premises, sid],
          naf: p.naf,
          labels: [...p.labels, st.steps[sid]!.label],
          trunc: p.trunc || st.truncated.has(cand.ident),
        });
      };
      if (lit.atom.args.length) {
        const f = substitute(lit.atom.args[0]!, p.subst);
        if (f.ground) {
          for (const cand of [...(byFirst.get(f.key) ?? [])]) each(cand);
          return;
        }
      }
      for (const atoms of [...byFirst.values()]) for (const cand of [...atoms]) each(cand);
    } else if (lit.t === "naf") {
      const target = new Atom(lit.atom.pred, lit.atom.args.map((t) => substitute(t, p.subst)), lit.atom.neg);
      if (st.truncated.has(target.ident)) {
        st.blocked.push({ ruleId: rule.id, reason: "budget", atom: target, detail: "negation of truncated label" });
        st.incomplete.add(st.strata.get(rule.head.key) ?? 0);
        return;
      }
      const ref = st.latest.get(target.ident);
      const lab = ref === undefined ? L.TRUE : L.negate(st.steps[ref]!.label);
      if (lab.empty) return;
      go(i + 1, { ...p, naf: [...p.naf, { atom: target, step: ref ?? null }], labels: [...p.labels, lab] });
    } else if (lit.t === "is") {
      const v = evalExpr(lit.expr, p.subst);
      if (v === null) return;
      go(i + 1, { ...p, subst: new Map(p.subst).set(lit.v.name, v) });
    } else if (compare(lit.op, lit.left, lit.right, p.subst)) go(i + 1, p);
  };
  go(0, { subst: new Map(), premises: [], naf: [], labels: [], trunc: false });
}

function fire(st: State, rule: Rule, body: readonly Literal[], stratum: number, deltaPos: number | null, delta: Index, changed: Map<string, Atom>): void {
  forEachMatch(st, rule, body, deltaPos, delta, (p) => {
    const head = new Atom(rule.head.pred, rule.head.args.map((t) => substitute(t, p.subst)), rule.head.neg);
    if (head.args.some((t) => depth(t) > st.budget.maxDepth)) {
      st.blocked.push({ ruleId: rule.id, reason: "budget", atom: head, detail: "term depth budget" });
      st.incomplete.add(stratum);
      return;
    }
    const combo = L.combine(p.labels);
    if (combo.empty) return;
    const subst = [...p.subst].sort((a, b) => cmpStr(a[0], b[0]));
    if (st.add(head, combo, stratum, rule.id, subst, p.premises, p.naf, rule.span, p.trunc)) changed.set(head.ident, head);
  });
}

function runStratum(st: State, s: number, rules: (readonly [Rule, Literal[]])[], naive: boolean): void {
  const heads = new Set(rules.map(([r]) => r.head.key));
  let changed = new Map<string, Atom>();
  for (const [rule, body] of rules) fire(st, rule, body, s, null, st.index, changed);
  while (changed.size) {
    const delta: Index = new Map();
    for (const a of changed.values()) indexAdd(delta, a);
    changed = new Map();
    for (const [rule, body] of rules) {
      if (naive) {
        fire(st, rule, body, s, null, st.index, changed);
        continue;
      }
      body.forEach((lit, i) => {
        if (lit.t === "pos" && heads.has(lit.atom.key) && delta.has(lit.atom.key)) fire(st, rule, body, s, i, delta, changed);
      });
    }
  }
}

export interface EvalOptions {
  budget?: Partial<Budget>;
  naive?: boolean;
}

/** Evaluate a RawOV program: its (unchecked) trace, and what could not be derived. */
export function evaluateFull(program: Program, opts: EvalOptions = {}): [Trace, Blocked[]] {
  const errors = validate(program);
  if (errors.length) throw new InvalidProgram(errors);
  const budget = { ...DEFAULT_BUDGET, ...opts.budget };
  const strata = stratify(program);
  const st = new State(program, budget, strata, performance.now() + budget.timeoutMs);
  let nStrata = 1;
  for (const v of strata.values()) nStrata = Math.max(nStrata, v + 1);
  const rulesBy = new Map<number, (readonly [Rule, Literal[]])[]>();
  for (const r of program.rules) {
    const k = strata.get(r.head.key)!;
    const xs = rulesBy.get(k);
    const entry = [r, effectiveBody(r, program)] as const;
    if (xs) xs.push(entry);
    else rulesBy.set(k, [entry]);
  }
  for (const pred of program.incompletePreds()) {
    st.incomplete.add(strata.get(pred) ?? 0);
    st.blocked.push({ ruleId: "", reason: "budget", atom: new Atom(pred), detail: "generator domain is partial" });
  }
  let evaluated = -1;
  try {
    for (const f of program.allFacts()) {
      const a = assumptionOf(f);
      st.add(f.atom, a ? L.assumption(a) : L.TRUE, strata.get(f.atom.key) ?? 0, f.id, [], [], [], f.span, false);
    }
    for (let s = 0; s < nStrata; s++) {
      if (st.incomplete.has(s)) break;
      runStratum(st, s, rulesBy.get(s) ?? [], opts.naive ?? false);
      evaluated = s;
      if (st.incomplete.has(s)) break;
    }
  } catch (e) {
    if (!(e instanceof Exhausted)) throw e;
  }
  const complete = Array.from({ length: nStrata }, (_, i) => i <= evaluated && !st.incomplete.has(i));
  const sortedStrata = [...strata].sort((a, b) => cmpStr(a[0], b[0]));
  return [{ steps: st.steps, strata: sortedStrata, complete, truncated: st.truncated }, st.blocked];
}

export function evaluate(program: Program, opts: EvalOptions = {}): Trace {
  return evaluateFull(program, opts)[0];
}
