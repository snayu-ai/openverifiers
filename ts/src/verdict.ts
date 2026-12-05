/**
 * Verdicts computed from a checked model: exactly four outcomes, never a score.
 * Port of `checker/verdict.py`.
 *
 * For a ground query q in context C (the set of active assumptions):
 * INCONSISTENT if C satisfies a nogood (or both of the next two hold);
 * PROVEN if some environment of label(q) is satisfied by C;
 * REFUTED if some environment of label(neg q) is, or q's predicate is closed-world,
 * its stratum complete, and q is not PROVEN;
 * UNKNOWN otherwise, with a reason. Trusted code.
 */

import { atomToJson, type Json } from "./canon.ts";
import type { CheckedModel } from "./checker.ts";
import * as L from "./labels.ts";
import { Env, type Label } from "./labels.ts";
import { Atom } from "./program.ts";
import { cmpStr } from "./pyjson.ts";
import { matchArgs, Sym, type Term } from "./terms.ts";

export const UNKNOWN_REASONS = ["missing_facts", "budget", "plugin_unknown", "open_world"] as const;

export type Verdict =
  | { readonly kind: "PROVEN"; readonly atom: Atom; readonly proof: readonly number[]; readonly assumptions: Env }
  | { readonly kind: "REFUTED"; readonly atom: Atom; readonly proof: readonly number[]; readonly assumptions: Env; readonly closedWorld: boolean }
  | { readonly kind: "UNKNOWN"; readonly atom: Atom; readonly missing: readonly (readonly Atom[])[]; readonly reason: string }
  | { readonly kind: "INCONSISTENT"; readonly atom: Atom; readonly conflictSet: readonly string[]; readonly nogood: Env };

function best(label: Label, context: ReadonlySet<string>): Env | null {
  let out: Env | null = null;
  for (const e of label.envs) if (L.satisfied(e, context) && (out === null || L.cmpEnv(e, out) < 0)) out = e;
  return out;
}

/** Step ids of a derivation of `atom` valid in every context satisfying `env`. */
export function proof(m: CheckedModel, atom: Atom, env: Env): number[] {
  const out = new Set<number>();
  const todo = [m.latestStep(atom)!];
  while (todo.length) {
    let sid = todo.pop()!;
    let st = m.steps[sid]!;
    while (st.prev !== null && L.subsumed(env, m.steps[st.prev]!.label)) {
      sid = st.prev;
      st = m.steps[sid]!;
    }
    if (out.has(sid)) continue;
    out.add(sid);
    todo.push(...st.premises);
  }
  return [...out].sort((a, b) => a - b);
}

/** The facts (by id) a proof rests on. */
export function leaves(m: CheckedModel, steps: readonly number[]): string[] {
  const ids = new Set<string>();
  for (const f of m.program.allFacts()) ids.add(f.id);
  const out = new Set<string>();
  for (const i of steps) if (ids.has(m.steps[i]!.ruleId)) out.add(m.steps[i]!.ruleId);
  return [...out].sort(cmpStr);
}

function conflict(m: CheckedModel, nogood: Env): string[] {
  const { atom, env1, env2 } = m.nogoods.get(nogood.key)!;
  const used = [...proof(m, atom, env1), ...proof(m, atom.complement(), env2)];
  const names = new Set(leaves(m, used));
  for (const l of nogood.lits) if (l.s) names.add(l.n);
  return [...names].sort(cmpStr);
}

/** All declared assumptions are active unless a query says otherwise. */
export function defaultContext(m: CheckedModel): Set<string> {
  return m.program.assumptions();
}

export function verdict(m: CheckedModel, q: Atom, context?: ReadonlySet<string>): Verdict {
  if (!q.ground) throw new Error("verdict needs a ground atom; use find() for patterns");
  const c = context ?? defaultContext(m);
  for (const ng of m.nogoods.values()) {
    if (L.satisfied(ng.env, c)) return { kind: "INCONSISTENT", atom: q, conflictSet: conflict(m, ng.env), nogood: ng.env };
  }
  const neg = q.complement();
  const p = best(m.label(q), c);
  const n = best(m.label(neg), c);
  if (p !== null && n !== null) return { kind: "INCONSISTENT", atom: q, conflictSet: [], nogood: p.union(n) };
  if (p !== null) return { kind: "PROVEN", atom: q, proof: proof(m, q, p), assumptions: p };
  if (n !== null) return { kind: "REFUTED", atom: q, proof: proof(m, neg, n), assumptions: n, closedWorld: false };
  const budget = !m.stratumComplete(q.key) || !m.stratumComplete(neg.key) || m.truncated.has(q.ident) || m.truncated.has(neg.ident);
  if (m.program.closed(q.pred) && !budget) {
    const env = best(L.negate(m.label(q)), c);
    if (env === null) throw new Error("internal: q is not proven in c, so its negation must hold in c");
    return { kind: "REFUTED", atom: q, proof: [], assumptions: env, closedWorld: true };
  }
  if (budget) return { kind: "UNKNOWN", atom: q, missing: [], reason: "budget" };
  const elsewhere = m.label(q).envs; // already in (len, env_key) order
  if (elsewhere.length) return { kind: "UNKNOWN", atom: q, missing: elsewhere.map((e) => changes(e, c)), reason: "missing_facts" };
  return { kind: "UNKNOWN", atom: q, missing: [], reason: "open_world" };
}

/** What would have to change in C for `env` to hold: assume / retract atoms. */
function changes(env: Env, c: ReadonlySet<string>): Atom[] {
  const out: Atom[] = [];
  for (const l of env.lits) if (l.s && !c.has(l.n)) out.push(new Atom("assume", [new Sym(l.n)]));
  for (const l of env.lits) if (!l.s && c.has(l.n)) out.push(new Atom("retract", [new Sym(l.n)]));
  return out;
}

/** Every grounding of `pattern` the model knows (as q or neg q), with its verdict. */
export function find(m: CheckedModel, pattern: Atom, context?: ReadonlySet<string>): [Map<string, Term>, Verdict][] {
  const seen = new Map<string, [Atom, Map<string, Term>]>();
  const atoms = [...m.atoms()].sort((a, b) => m.latestStep(a)! - m.latestStep(b)!);
  for (const a of atoms) {
    const cand = a.key !== pattern.key ? a.complement() : a;
    if (cand.key !== pattern.key || seen.has(cand.ident) || cand.args.length !== pattern.args.length) continue;
    const s = new Map<string, Term>();
    if (matchArgs(pattern.args, cand.args, s)) seen.set(cand.ident, [cand, s]);
  }
  return [...seen.values()].map(([a, s]) => [s, verdict(m, a, context)]);
}

const envToJson = (e: Env) => e.lits.map((l) => [l.n, l.s]);

/** A plain JSON form of a verdict (the same shape `scripts/corpus.py` writes for Python's). */
export function verdictToJson(v: Verdict): Record<string, Json> {
  const atom = atomToJson(v.atom);
  switch (v.kind) {
    case "PROVEN":
      return { verdict: v.kind, atom, proof: [...v.proof], assumptions: envToJson(v.assumptions) };
    case "REFUTED":
      return { verdict: v.kind, atom, proof: [...v.proof], assumptions: envToJson(v.assumptions), closed_world: v.closedWorld };
    case "UNKNOWN":
      return { verdict: v.kind, atom, reason: v.reason, missing: v.missing.map((xs) => xs.map(atomToJson)) };
    case "INCONSISTENT":
      return { verdict: v.kind, atom, conflict_set: [...v.conflictSet], nogood: envToJson(v.nogood) };
  }
}
