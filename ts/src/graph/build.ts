/**
 * OVGraphs computed from a Bun kernel run: why one atom got its verdict. A kernel-level
 * mirror of `rule_graph` in `graph/build.py`. It needs no `.ov` front end, so atoms are
 * shown in kernel form (`block.mass = 5`, `done(task_7)`).
 *
 * Untrusted: the graph is drawn after the checker accepted the trace and the verdict was
 * read from the checked model. It changes nothing.
 */

import { ask, type Run } from "../engine.ts";
import type { Atom, Fact } from "../program.ts";
import type { Term } from "../terms.ts";
import type { Step } from "../trace.ts";
import type { Verdict } from "../verdict.ts";
import { Graph } from "./model.ts";

export const LIMIT = 60; // nodes of a simple view
export const REASONS: Record<string, string> = {
  open_world: "nothing in the program proves it and nothing rules it out",
  missing_facts: "something it needs was not stated",
  budget: "the search stopped at its limit before it was settled",
  plugin_unknown: "the solver could not settle it, or its word alone is not accepted here",
};
/** Names the lowering invents for anonymous facts. */
const HIDDEN = "fact#";
const QUESTION = ["ov.query.", "ov.target."];

function num(t: Extract<Term, { tag: "num" }>): string {
  const v = t.value.d === 1n ? t.value.n.toString() : (() => {
    const f = String(Number(t.value.n) / Number(t.value.d));
    return f.length < 12 ? f : t.value.toString();
  })();
  return t.dims.length ? `${v} ${t.dims.map(([k, e]) => (e.toString() === "1" ? k : `${k}^${e.toString()}`)).join("·")}` : v;
}

export function showTerm(t: Term): string {
  switch (t.tag) {
    case "sym":
      return t.name;
    case "str":
      return JSON.stringify(t.value);
    case "var":
      return `?${t.name}`;
    case "num":
      return num(t);
    case "app":
      return `${t.functor}(${t.args.map(showTerm).join(", ")})`;
  }
}

export function showAtom(a: Atom): string {
  const neg = a.neg ? "not " : "";
  return a.args.length ? `${neg}${a.pred}(${a.args.map(showTerm).join(", ")})` : `${neg}${a.pred}`;
}

/** `Body.mass(block, 5)` reads better as `block.mass = 5`. */
export function factText(a: Atom): string {
  if (a.pred.includes(".") && a.args.length === 2 && !a.neg) return `${showTerm(a.args[0]!)}.${a.pred.slice(a.pred.lastIndexOf(".") + 1)} = ${showTerm(a.args[1]!)}`;
  return showAtom(a);
}

const place = (s: Step | Fact | null | undefined) => (s?.span ? { file: s.span.file, line: s.span.line } : {});

function origin(f: Fact): [string, string] {
  const i = f.origin.indexOf(":");
  return i < 0 ? [f.origin, ""] : [f.origin.slice(0, i), f.origin.slice(i + 1)];
}

function stepNode(g: Graph, s: Step, facts: Map<string, Fact>): string {
  const nid = `s${s.id}`;
  const text = factText(s.conclusion);
  const fact = facts.get(s.ruleId);
  if (fact) {
    const [kind, name] = origin(fact);
    if (kind === "assume" && !name.startsWith(HIDDEN)) return g.add(nid, "assumption", text, { by: name, ...place(s) });
    return g.add(nid, kind === "domain" ? "choice" : "fact", text, { by: ["fact", "assume", "domain"].includes(kind) ? "" : kind, ...place(s) });
  }
  const short = s.ruleId.slice(s.ruleId.lastIndexOf(".") + 1).split("#");
  const by = `rule ${short[0]}` + (short.length > 1 ? `, solved for ${short[1]}` : "");
  return g.add(nid, s.premises.length || s.naf.length ? "step" : "fact", text, { by, detail: s.ruleId, ...place(s) });
}

/** The proof's steps and premises. A premise may name a later step of the same atom; the
 * proof holds the step that counts in this context. */
function proofNodes(g: Graph, r: Run, proof: readonly number[], facts: Map<string, Fact>, names: readonly string[]): void {
  const steps = r.model.steps;
  const at = new Map(proof.map((i) => [steps[i]!.conclusion.ident, i]));
  for (const i of proof) {
    const s = steps[i]!;
    let nid: string;
    if (QUESTION.some((p) => s.conclusion.pred.startsWith(p))) {
      const args = s.conclusion.args;
      const vals = names.length ? names.slice(0, args.length).map((n, k) => `${n} = ${showTerm(args[k]!)}`).join(", ") : args.map(showTerm).join(", ");
      nid = g.add(`s${i}`, "value", vals || "every condition of the question holds");
    } else nid = stepNode(g, s, facts);
    for (const p of s.premises) {
      const j = at.get(steps[p]!.conclusion.ident);
      if (j !== undefined) g.link(`s${j}`, nid, "premise");
    }
    s.naf.forEach((n, k) => {
      const aid = g.add(`n${i}.${k}`, "absence", `never derived: ${factText(n.atom)}`, { detail: "the predicate is closed: what is not derived is false" });
      g.link(aid, nid, "premise");
    });
  }
}

/** The proof's ends go to the independent checker, which establishes the verdict. */
function replayed(g: Graph, r: Run): void {
  const sources = new Set(g.edges.map((e) => e.source));
  const total = r.model.steps.length;
  const ends = [...g.nodes.keys()].filter((n) => n.startsWith("s") && !sources.has(n));
  g.add("check", "check", `the independent checker replayed all ${total} step${total === 1 ? "" : "s"} of the trace`, { by: "checker.ts" });
  for (const e of ends) {
    const t = g.node(e).type;
    const derived = t === "step" || t === "value";
    g.link(e, "check", derived ? "submits" : "premise");
    if (derived) g.link("query", e, "asks");
  }
  if (!g.edges.some((e) => e.source === "query")) g.link("query", "check", "asks");
  g.link("check", "verdict", "establishes");
}

function missingText(a: Atom, facts: Map<string, Fact>): string {
  if ((a.pred === "assume" || a.pred === "retract") && a.args[0]?.tag === "sym") {
    const name = a.args[0].name;
    const f = [...facts.values()].find((x) => origin(x)[0] === "assume" && origin(x)[1] === name);
    if (f) return `${a.pred === "assume" ? "" : "not "}${factText(f.atom)}`;
  }
  return showAtom(a);
}

/** Keep the nodes nearest the conclusion; one `elided` node stands for the rest. */
export function simplify(g: Graph, limit = LIMIT): Graph {
  if (g.nodes.size <= limit) return g;
  const back = new Map<string, string[]>([...g.nodes.keys()].map((k) => [k, []]));
  const sources = new Set(g.edges.map((e) => e.source));
  for (const e of g.edges) back.get(e.target)!.push(e.source);
  const keep = [...g.nodes.keys()].filter((n) => !sources.has(n));
  const seen = new Set(keep);
  for (let i = 0; i < keep.length; i++) {
    // breadth first, the conclusion outward; answers last (a stable sort on false < true)
    const behind = [...back.get(keep[i]!)!].sort((a, b) => Number(g.node(a).type === "value") - Number(g.node(b).type === "value"));
    for (const s of behind) {
      if (!seen.has(s) && seen.size < limit - 1) {
        seen.add(s);
        keep.push(s);
      }
    }
  }
  const out = new Graph(g.kind, g.title, g.file, g.line, g.view);
  for (const [k, n] of g.nodes) if (seen.has(k)) out.nodes.set(k, n);
  const gone = g.nodes.size - seen.size;
  for (const e of g.edges) {
    if (seen.has(e.source) && seen.has(e.target)) out.link(e.source, e.target, e.role);
    else if (seen.has(e.target)) {
      out.add("elided", "elided", `${gone} more (see the full view)`);
      out.link("elided", e.target, "elides");
    }
  }
  return out;
}

export interface AnswerOptions {
  /** "simple" keeps the 60 nodes nearest the verdict; "full" keeps every step. */
  view?: "simple" | "full";
  /** The question's text, if it differs from the atom. */
  title?: string;
  /** Names for the arguments of an `ov.query.*` atom. */
  names?: readonly string[];
  /** The assumption context; the program's default if omitted. */
  context?: ReadonlySet<string>;
}

/** Why `q` got its verdict in a checked run: the verdict and the graph behind it. */
export function answerGraph(r: Run, q: Atom, opts: AnswerOptions = {}): { verdict: Verdict; graph: Graph } {
  const view = opts.view ?? "simple";
  const title = opts.title ?? showAtom(q);
  const v = ask(r, q, opts.context);
  const g = new Graph("answer", title, "", 0, view);
  g.add("query", "query", title);
  g.add("verdict", "verdict", v.kind, { trust: v.kind === "UNKNOWN" ? [] : ["kernel"] });
  const facts = new Map([...r.model.program.allFacts()].map((f) => [f.id, f]));
  if ((v.kind === "PROVEN" || v.kind === "REFUTED") && v.proof.length) {
    proofNodes(g, r, v.proof, facts, opts.names ?? []);
    replayed(g, r);
  } else if (v.kind === "REFUTED") {
    const what = QUESTION.some((p) => q.pred.startsWith(p)) ? "a match for the question" : factText(q);
    g.add("absence", "absence", `never derived: ${what}`, { detail: "its predicates are closed and fully evaluated, so it is false" });
    g.link("query", "verdict", "asks");
    g.link("absence", "verdict", "establishes");
  } else if (v.kind === "INCONSISTENT") {
    const byName = new Map([...facts.values()].filter((f) => origin(f)[0] === "assume").map((f) => [origin(f)[1], f]));
    g.add("clash", "clash", "these cannot all hold", { by: "verdict.ts" });
    for (const name of v.conflictSet) {
      const f = facts.get(name) ?? byName.get(name);
      const assumed = f !== undefined && origin(f)[0] === "assume";
      g.add(`c:${name}`, assumed ? "assumption" : "fact", f ? factText(f.atom) : name, { by: assumed ? name : "", ...place(f) });
      g.link(`c:${name}`, "clash", "clashes");
    }
    g.link("query", "clash", "asks");
    g.link("clash", "verdict", "establishes");
  } else {
    // UNKNOWN (or a proof-less PROVEN, which the checker never gives)
    const reason = v.kind === "UNKNOWN" ? v.reason : "";
    const alts = v.kind === "UNKNOWN" ? v.missing : [];
    g.add("reason", "reason", REASONS[reason] ?? reason, { by: reason });
    g.link("query", "reason", "asks");
    g.link("reason", "verdict", "blocks");
    alts.forEach((alt, i) => {
      let into = "verdict";
      if (alts.length > 1) {
        into = g.add(`opt${i}`, "option", `way ${i + 1} to settle it`);
        g.link(into, "verdict", "blocks");
      }
      alt.forEach((atom, k) => {
        g.add(`miss${i}.${k}`, "missing", missingText(atom, facts));
        g.link(`miss${i}.${k}`, into, "needs");
      });
    });
  }
  return { verdict: v, graph: view === "simple" ? simplify(g) : g };
}

/** The questions a lowered `.ov` program asks: every `ov.query.*` atom the model knows,
 * asked positively (a derived `not q` makes `q` REFUTED). */
export function questions(r: Run): Atom[] {
  const out = new Map<string, Atom>();
  for (const a of r.model.atoms()) {
    const p = a.neg ? a.complement() : a;
    if (QUESTION.some((x) => p.pred.startsWith(x))) out.set(p.ident, p);
  }
  return [...out.values()];
}
