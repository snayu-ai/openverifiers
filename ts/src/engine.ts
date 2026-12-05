/**
 * Glue: evaluate (untrusted) -> check (trusted) -> verdicts (trusted). Port of `engine.py`.
 *
 * The program and the evaluator's trace reach the checker only as canonical JSON
 * text, so what it checks is exactly what a stored trace file would say. Nothing
 * reaches a caller unless the checker accepted the trace. The only untrusted thing
 * added afterwards is UNKNOWN's `missing` frontier, each atom of which is re-confirmed
 * against the checked model.
 */

import { compare, evaluate as evalExpr } from "./builtins.ts";
import { type CheckedModel, checkJson } from "./checker.ts";
import { programText } from "./canon.ts";
import { type Blocked, type EvalOptions, evaluateFull } from "./evaluate.ts";
import * as L from "./labels.ts";
import { Atom, effectiveBody, type Literal, Program } from "./program.ts";
import { matchArgs, substitute, type Term } from "./terms.ts";
import { dumps, type Trace } from "./trace.ts";
import { defaultContext, find, type Verdict, verdict } from "./verdict.ts";

export interface Run {
  readonly trace: Trace;
  readonly model: CheckedModel;
  readonly blocked: readonly Blocked[];
}

export function run(program: Program, opts: EvalOptions = {}): Run {
  const [trace, blocked] = evaluateFull(program, opts);
  const model = checkJson(programText(program), dumps(trace));
  return { trace, model, blocked };
}

export function ask(r: Run, q: Atom, context?: ReadonlySet<string>): Verdict {
  const v = verdict(r.model, q, context);
  if (v.kind === "UNKNOWN" && v.reason === "open_world") {
    const frontier = missingFrontier(r.model, q, context);
    if (frontier.length) return { ...v, missing: frontier, reason: "missing_facts" };
  }
  return v;
}

export function findAll(r: Run, pattern: Atom, context?: ReadonlySet<string>): [Map<string, Term>, Verdict][] {
  return find(r.model, pattern, context);
}

/** The program with some facts/rules/domains retracted (for WHAT IF RETRACT). */
export function without(program: Program, ids: ReadonlySet<string>): Program {
  return new Program(
    program.worlds,
    program.facts.filter((f) => !ids.has(f.id)),
    program.rules.filter((x) => !ids.has(x.id)),
    program.domains.filter((d) => !ids.has(d.id)),
  );
}

/** For each rule chain that could conclude `q`, a missing premise (untrusted heuristic). */
export function missingFrontier(m: CheckedModel, q: Atom, context?: ReadonlySet<string>): Atom[][] {
  const c = context ?? defaultContext(m);
  const holds = new Map<string, Atom>();
  for (const a of m.atoms()) if (L.holds(m.label(a), c)) holds.set(a.ident, a);
  return frontier(m, q, holds, []).filter((xs) => xs.every((x) => !x.ground || !holds.has(x.ident)));
}

function frontier(m: CheckedModel, q: Atom, holds: ReadonlyMap<string, Atom>, chain: readonly Atom[]): Atom[][] {
  if (chain.some((a) => a.ident === q.ident)) return [[q]];
  const out: Atom[][] = [];
  const seen = new Set<string>();
  for (const rule of m.program.rules) {
    const s0 = new Map<string, Term>();
    if (rule.head.key !== q.key || !matchArgs(rule.head.args, q.args, s0)) continue;
    const missing = stuck(effectiveBody(rule, m.program), s0, holds);
    if (missing === null) continue;
    for (const cand of frontier(m, missing, holds, [...chain, q])) {
      const k = cand.map((a) => a.ident).join("\u0000");
      if (!seen.has(k)) {
        seen.add(k);
        out.push(cand);
      }
    }
  }
  if (out.length) return out;
  return chain.length ? [[q]] : [];
}

function stuck(body: readonly Literal[], s: Map<string, Term>, holds: ReadonlyMap<string, Atom>): Atom | null {
  const inst = (a: Atom, sub: ReadonlyMap<string, Term>) => new Atom(a.pred, a.args.map((t) => substitute(t, sub)), a.neg);
  const todo: [number, Map<string, Term>][] = [[0, s]];
  let deepest: [number, Atom] | null = null;
  while (todo.length) {
    const [i, sub] = todo.pop()!;
    if (i === body.length) return null; // satisfiable: not stuck
    const lit = body[i]!;
    if (lit.t === "pos") {
      const pat = inst(lit.atom, sub);
      const next: [number, Map<string, Term>][] = [];
      for (const a of holds.values()) {
        const s2 = new Map(sub);
        if (a.key === pat.key && matchArgs(pat.args, a.args, s2)) next.push([i + 1, s2]);
      }
      if (!next.length && (deepest === null || i >= deepest[0])) deepest = [i, pat];
      todo.push(...next);
    } else if (lit.t === "naf") {
      if (!holds.has(inst(lit.atom, sub).ident)) todo.push([i + 1, sub]);
    } else if (lit.t === "is") {
      const v = evalExpr(lit.expr, sub);
      if (v !== null) todo.push([i + 1, new Map(sub).set(lit.v.name, v)]);
    } else if (compare(lit.op, lit.left, lit.right, sub)) todo.push([i + 1, sub]);
  }
  return deepest === null ? null : deepest[1];
}
