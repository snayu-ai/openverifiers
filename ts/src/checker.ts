/**
 * Independent re-verification of an OVTrace against its RawOV program.
 * Port of `checker/check.py`. A trace is accepted only if:
 *
 * 1. the program is well formed and the claimed strata are valid;
 * 2. every fired step is locally justified, in trace order (facts and rules exist,
 *    the substitution binds exactly the rule's variables, builtins hold, premises
 *    are earlier fired steps, `prev` is the atom's previous step, and the label is
 *    exactly `minimize(label(prev) | combine(premise labels, negations))`, or a
 *    non-empty subset of it for atoms the trace declares truncated);
 * 3. every closed-world `not p` points at p's final step in a complete stratum;
 * 4. closure: for every stratum claimed complete, no rule match on the final model
 *    yields an environment the model is missing.
 *
 * The checker does not import the evaluator; its input crosses the trust boundary
 * as canonical JSON (`checkJson`). Trusted code.
 */

import { compare, evaluate } from "./builtins.ts";
import { programFromJson } from "./canon.ts";
import * as L from "./labels.ts";
import { Env, Label } from "./labels.ts";
import { assumptionOf, Atom, effectiveBody, type Fact, type Literal, Program, type Rule, strataViolations, validate } from "./program.ts";
import { cmpStr, pyRepr } from "./pyjson.ts";
import { addVariables, matchArgs, substitute, type Term } from "./terms.ts";
import { loads, type NafRef, STEP_KINDS, type Step, type Trace } from "./trace.ts";

export class TraceRejected extends Error {
  constructor(readonly reasons: string[]) {
    super(`trace rejected: ${reasons[0]}` + (reasons.length > 1 ? ` (+${reasons.length - 1} more)` : ""));
    this.name = "TraceRejected";
  }
}

export interface Nogood {
  readonly atom: Atom;
  readonly env1: Env;
  readonly env2: Env;
}

/** A trace the checker accepted, with the facts derived from it. */
export class CheckedModel {
  constructor(
    readonly program: Program,
    readonly steps: readonly Step[],
    /** Atom identity -> its final step id, in first-derivation order. */
    readonly latest: ReadonlyMap<string, number>,
    readonly strata: ReadonlyMap<string, number>,
    /** Verified completeness per stratum. */
    readonly complete: readonly boolean[],
    readonly truncated: ReadonlyMap<string, Atom>,
    /** Minimal nogoods in `(len, env_key)` order, keyed by environment key. */
    readonly nogoods: ReadonlyMap<string, { env: Env } & Nogood>,
  ) {}

  label(a: Atom): Label {
    const sid = this.latest.get(a.ident);
    return sid === undefined ? L.FALSE : this.steps[sid]!.label;
  }

  latestStep(a: Atom): number | undefined {
    return this.latest.get(a.ident);
  }

  stratumComplete(key: string): boolean {
    const s = this.strata.get(key) ?? 0;
    return s < this.complete.length && this.complete[s]!;
  }

  /** Atoms of the model, in first-derivation order. */
  *atoms(): Generator<Atom> {
    for (const sid of this.latest.values()) yield this.steps[sid]!.conclusion;
  }
}

const inst = (a: Atom, s: ReadonlyMap<string, Term>) => (a.ground ? a : new Atom(a.pred, a.args.map((t) => substitute(t, s)), a.neg));

function ruleVars(r: Rule): Set<string> {
  const out = new Set<string>();
  for (const t of r.head.args) addVariables(t, out);
  for (const lit of r.body) {
    if (lit.t === "pos" || lit.t === "naf") for (const t of lit.atom.args) addVariables(t, out);
    else if (lit.t === "is") {
      out.add(lit.v.name);
      addVariables(lit.expr, out);
    } else {
      addVariables(lit.left, out);
      addVariables(lit.right, out);
    }
  }
  return out;
}

/** The trusted entry point: a program and its trace, both as canonical JSON. */
export function checkJson(programJson: string, traceJsonl: string): CheckedModel {
  return checkTrace(programFromJson(JSON.parse(programJson)), loads(traceJsonl));
}

type Rules = Map<string, readonly [Rule, Literal[]]>;

/** Return the checked model, or throw `TraceRejected` with every reason found. */
export function checkTrace(program: Program, trace: Trace): CheckedModel {
  let errs = validate(program);
  if (errs.length) throw new TraceRejected(errs);
  const strata = new Map(trace.strata);
  const n = trace.complete.length;
  const keys = new Set<string>();
  for (const f of program.allFacts()) keys.add(f.atom.key);
  for (const r of program.rules) keys.add(r.head.key);
  for (const k of [...keys].filter((k) => !strata.has(k)).sort(cmpStr)) errs.push(`no stratum for ${pyRepr(k)}`);
  for (const [k, v] of strata) if (!(0 <= v && v < n)) errs.push(`stratum of ${pyRepr(k)} out of range`);
  errs.push(...strataViolations(program, strata));
  if (errs.length) throw new TraceRejected(errs);

  const facts = new Map<string, Fact>();
  for (const f of program.allFacts()) facts.set(f.id, f);
  const rules: Rules = new Map(program.rules.map((r) => [r.id, [r, effectiveBody(r, program)] as const]));
  const latest = new Map<string, number>();
  const pending: [number, NafRef][] = [];
  const steps = trace.steps;

  for (let i = 0; i < steps.length; i++) {
    const st = steps[i]!;
    const where = `step ${i}`;
    if (st.id !== i) {
      errs.push(`${where}: id ${st.id} out of sequence`);
      break;
    }
    if (!STEP_KINDS.has(st.kind)) {
      errs.push(`${where}: unknown kind ${pyRepr(st.kind)}`);
      continue;
    }
    if (st.kind === "blocked") continue; // informational only; it claims nothing
    for (const e of checkStep(st, steps, facts, rules, strata, latest, trace.truncated, pending)) errs.push(`${where}: ${e}`);
    latest.set(st.conclusion.ident, i);
  }

  const eff = effectiveComplete(trace, strata);
  for (const [sid, ref] of pending) {
    const final = latest.get(ref.atom.ident) ?? null;
    if (final !== ref.step) errs.push(`step ${sid}: 'not' uses step ${ref.step ?? "None"} of ${ref.atom.key}, but its final step is ${final ?? "None"}`);
    if (!complete(eff, strata, ref.atom.key) || trace.truncated.has(ref.atom.ident)) {
      errs.push(`step ${sid}: 'not ${ref.atom.key}' relies on an incomplete stratum`);
    }
  }
  if (!errs.length) errs = closure(program, rules, steps, latest, strata, eff);
  if (errs.length) throw new TraceRejected(errs);
  return new CheckedModel(program, steps, latest, strata, eff, trace.truncated, nogoods(steps, latest));
}

/** A stratum counts as complete only if it and every lower one are, untruncated. */
function effectiveComplete(trace: Trace, strata: ReadonlyMap<string, number>): boolean[] {
  const trunc = new Set<number>();
  for (const a of trace.truncated.values()) trunc.add(strata.get(a.key) ?? 0);
  const out: boolean[] = [];
  let all = true;
  trace.complete.forEach((claimed, s) => {
    const ok = claimed && !trunc.has(s) && all;
    out.push(ok);
    all &&= ok;
  });
  return out;
}

function complete(eff: readonly boolean[], strata: ReadonlyMap<string, number>, key: string): boolean {
  const s = strata.get(key) ?? 0;
  return s < eff.length && eff[s]!;
}

function* checkStep(
  st: Step,
  steps: readonly Step[],
  facts: ReadonlyMap<string, Fact>,
  rules: Rules,
  strata: ReadonlyMap<string, number>,
  latest: ReadonlyMap<string, number>,
  truncated: ReadonlyMap<string, Atom>,
  pending: [number, NafRef][],
): Generator<string> {
  const c = st.conclusion;
  if (!c.ground) {
    yield "conclusion is not ground";
    return;
  }
  const cs = strata.get(c.key) ?? 0;
  if (st.stratum !== cs) yield `stratum ${st.stratum} but ${pyRepr(c.key)} is in stratum ${cs}`;
  const last = latest.get(c.ident) ?? null;
  if (st.prev !== last) {
    yield `prev is ${st.prev ?? "None"}, expected ${last ?? "None"}`;
    return;
  }
  const parts: Label[] = [];
  const fact = facts.get(st.ruleId);
  const ruleEntry = rules.get(st.ruleId);
  if (fact !== undefined) {
    if (fact.atom.ident !== c.ident) {
      yield `fact ${pyRepr(fact.id)} states ${fact.atom}, not the conclusion`;
      return;
    }
    if (st.premises.length || st.naf.length || st.subst.length) {
      yield "a fact step has premises or a substitution";
      return;
    }
    const a = assumptionOf(fact);
    parts.push(a ? L.assumption(a) : L.TRUE);
  } else if (ruleEntry !== undefined) {
    const [rule, body] = ruleEntry;
    const s = new Map(st.subst);
    const vars = ruleVars(rule);
    if (s.size !== st.subst.length || s.size !== vars.size || ![...vars].every((v) => s.has(v))) {
      yield `substitution must bind exactly [${[...vars].sort(cmpStr).map(pyRepr).join(", ")}]`;
      return;
    }
    if (![...s.values()].every((v) => v.ground)) {
      yield "substitution is not ground";
      return;
    }
    if (inst(rule.head, s).ident !== c.ident) {
      yield "head under the substitution is not the conclusion";
      return;
    }
    let pi = 0;
    let ni = 0;
    for (let k = 1; k <= body.length; k++) {
      const lit = body[k - 1]!;
      if (lit.t === "pos") {
        if (pi >= st.premises.length) {
          yield `literal ${k}: missing premise`;
          return;
        }
        const pid = st.premises[pi++]!;
        if (!(0 <= pid && pid < st.id) || steps[pid]!.kind !== "fired") {
          yield `literal ${k}: premise ${pid} is not an earlier fired step`;
          return;
        }
        if (steps[pid]!.conclusion.ident !== inst(lit.atom, s).ident) {
          yield `literal ${k}: premise ${pid} proves a different atom`;
          return;
        }
        parts.push(steps[pid]!.label);
      } else if (lit.t === "naf") {
        if (ni >= st.naf.length) {
          yield `literal ${k}: missing negation reference`;
          return;
        }
        const ref = st.naf[ni++]!;
        if (ref.atom.ident !== inst(lit.atom, s).ident) {
          yield `literal ${k}: negation reference is for a different atom`;
          return;
        }
        if (ref.step === null) parts.push(L.TRUE);
        else {
          const target = steps[ref.step];
          if (!(0 <= ref.step && ref.step < steps.length) || target === undefined || target.kind !== "fired" || target.conclusion.ident !== ref.atom.ident) {
            yield `literal ${k}: negation reference ${ref.step} is not a step of it`;
            return;
          }
          parts.push(L.negate(target.label));
        }
        pending.push([st.id, ref]);
      } else if (lit.t === "is") {
        const v = evaluate(lit.expr, s);
        const bound = s.get(lit.v.name);
        if (v === null ? bound !== undefined : bound === undefined || v.key !== bound.key) {
          yield `literal ${k}: ${lit.v.name} is not the value of the expression`;
          return;
        }
      } else if (!compare(lit.op, lit.left, lit.right, s)) {
        yield `literal ${k}: comparison does not hold`;
        return;
      }
    }
    if (pi < st.premises.length || ni < st.naf.length) {
      yield "more premises than the rule body has literals";
      return;
    }
  } else {
    yield `no fact or rule ${pyRepr(st.ruleId)}`;
    return;
  }
  const prev = st.prev === null ? L.FALSE : steps[st.prev]!.label;
  const expected = L.minimize([...prev.envs, ...L.combine(parts).envs]);
  if (truncated.has(c.ident)) {
    if (st.label.empty || !st.label.subsetOf(expected)) yield "truncated label is not a non-empty subset of the justified label";
  } else if (!st.label.eq(expected)) yield "label does not follow from the premises";
}

/** Predicate key -> first-argument key ("" for none) -> atoms. */
export type Index = Map<string, Map<string, Atom[]>>;

export function indexAdd(index: Index, a: Atom): void {
  let byFirst = index.get(a.key);
  if (!byFirst) index.set(a.key, (byFirst = new Map()));
  const f = a.args.length ? a.args[0]!.key : "";
  const xs = byFirst.get(f);
  if (xs) xs.push(a);
  else byFirst.set(f, [a]);
}

function candidates(index: Index, pattern: Atom, s: ReadonlyMap<string, Term>): Atom[] {
  const byFirst = index.get(pattern.key);
  if (!byFirst) return [];
  if (pattern.args.length) {
    const first = substitute(pattern.args[0]!, s);
    if (first.ground) return byFirst.get(first.key) ?? [];
  }
  const out: Atom[] = [];
  for (const xs of byFirst.values()) out.push(...xs);
  return out;
}

function forEachMatch(
  body: readonly Literal[],
  index: Index,
  labelOf: ReadonlyMap<string, Label>,
  visit: (s: Map<string, Term>, labs: Label[]) => boolean,
): void {
  let stop = false;
  const go = (i: number, s: Map<string, Term>, labs: Label[]): void => {
    if (stop) return;
    if (i === body.length) {
      stop = visit(s, labs);
      return;
    }
    const lit = body[i]!;
    if (lit.t === "pos") {
      for (const cand of candidates(index, lit.atom, s)) {
        const s2 = new Map(s);
        if (matchArgs(lit.atom.args, cand.args, s2)) go(i + 1, s2, [...labs, labelOf.get(cand.ident)!]);
        if (stop) return;
      }
    } else if (lit.t === "naf") {
      const lab = L.negate(labelOf.get(inst(lit.atom, s).ident) ?? L.FALSE);
      if (!lab.empty) go(i + 1, s, [...labs, lab]);
    } else if (lit.t === "is") {
      const v = evaluate(lit.expr, s);
      if (v !== null) go(i + 1, new Map(s).set(lit.v.name, v), labs);
    } else if (compare(lit.op, lit.left, lit.right, s)) go(i + 1, s, labs);
  };
  go(0, new Map(), []);
}

function closure(
  program: Program,
  rules: Rules,
  steps: readonly Step[],
  latest: ReadonlyMap<string, number>,
  strata: ReadonlyMap<string, number>,
  eff: readonly boolean[],
): string[] {
  const labelOf = new Map<string, Label>();
  const index: Index = new Map();
  for (const [ident, i] of latest) {
    labelOf.set(ident, steps[i]!.label);
    indexAdd(index, steps[i]!.conclusion);
  }
  const errs: string[] = [];
  for (const f of program.allFacts()) {
    if (complete(eff, strata, f.atom.key)) {
      const name = assumptionOf(f);
      const base = name ? L.assumption(name) : L.TRUE;
      if (!L.covers(labelOf.get(f.atom.ident) ?? L.FALSE, base)) errs.push(`closure: fact ${pyRepr(f.id)} is missing from the model`);
    }
  }
  for (const [rule, body] of rules.values()) {
    if (!complete(eff, strata, rule.head.key)) continue;
    let full = false;
    forEachMatch(body, index, labelOf, (s, labs) => {
      const combo = L.combine(labs);
      const head = inst(rule.head, s);
      if (!combo.empty && !L.covers(labelOf.get(head.ident) ?? L.FALSE, combo)) {
        errs.push(`closure: rule ${pyRepr(rule.id)} derives ${head} in a context the model does not record`);
        if (errs.length > 20) full = true;
      }
      return full;
    });
    if (full) return errs;
  }
  return errs;
}

function nogoods(steps: readonly Step[], latest: ReadonlyMap<string, number>): Map<string, { env: Env } & Nogood> {
  const found = new Map<string, { env: Env } & Nogood>();
  for (const [, i] of latest) {
    const a = steps[i]!.conclusion;
    if (a.neg) continue;
    const ci = latest.get(a.complement().ident);
    if (ci === undefined) continue;
    const l1 = [...steps[i]!.label.envs].sort(L.cmpEnvKey);
    const l2 = [...steps[ci]!.label.envs].sort(L.cmpEnvKey);
    for (const e1 of l1) {
      for (const e2 of l2) {
        const u = e1.union(e2);
        if (L.consistent(u) && !found.has(u.key)) found.set(u.key, { env: u, atom: a, env1: e1, env2: e2 });
      }
    }
  }
  const minimal = L.minimize([...found.values()].map((x) => x.env));
  const out = new Map<string, { env: Env } & Nogood>();
  for (const e of minimal.envs) out.set(e.key, found.get(e.key)!); // label order is (len, env_key)
  return out;
}
