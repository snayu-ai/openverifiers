/**
 * Canonical JSON for RawOV terms, atoms and programs. Port of `raw/canon.py`.
 *
 *     term     ["sym", name] | ["str", s] | ["var", name]
 *              | ["num", "p/q", [[dim, "p/q"], ...]] | ["app", functor, [term, ...]]
 *     atom     {"pred": p, "args": [term, ...], "neg": bool}
 *     literal  ["pos", atom] | ["not", atom] | ["is", var, term] | ["cmp", op, term, term]
 *     span     [file, line, col, end_line, end_col] | null
 *
 * Decoding checks the input is in the one canonical encoding. Trusted code.
 */

import { Frac } from "./fraction.ts";
import { Assign, Atom, Compare, type Domain, type Fact, type Literal, Naf, Pos, Program, type Rule, type Span, type World } from "./program.ts";
import { cmpStr, pyString } from "./pyjson.ts";
import { Compound, type Dims, Num, Str, Sym, type Term, Var } from "./terms.ts";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

const show = (x: unknown) => {
  try {
    return JSON.stringify(x);
  } catch {
    return String(x);
  }
};

function str(x: unknown): string {
  if (typeof x !== "string") throw new Error(`expected a string, got ${show(x)}`);
  return x;
}

function list(x: unknown): unknown[] {
  if (!Array.isArray(x)) throw new Error(`expected a list, got ${show(x)}`);
  return x;
}

function int(x: unknown): number {
  if (typeof x !== "number" || !Number.isInteger(x)) throw new Error(`expected an integer, got ${show(x)}`);
  return x;
}

function isDict(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function hasExactly(d: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(d);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(d, k));
}

export function termToJson(t: Term): Json {
  switch (t.tag) {
    case "sym":
      return ["sym", t.name];
    case "str":
      return ["str", t.value];
    case "var":
      return ["var", t.name];
    case "num":
      return ["num", t.value.toString(), t.dims.map(([k, e]) => [k, e.toString()])];
    case "app":
      return ["app", t.functor, t.args.map(termToJson)];
  }
}

export function termFromJson(x: unknown): Term {
  const d = list(x);
  const tag = d.length ? d[0] : null;
  if ((tag === "sym" || tag === "str" || tag === "var") && d.length === 2) {
    const name = str(d[1]);
    return tag === "sym" ? new Sym(name) : tag === "str" ? new Str(name) : new Var(name);
  }
  if (tag === "num" && d.length === 3) {
    const rows = list(d[2]).map(list);
    const dims: [string, Frac][] = rows.filter((p) => p.length === 2).map((p) => [str(p[0]), Frac.parse(p[1])]);
    let sorted = dims.length === rows.length;
    for (let i = 1; sorted && i < dims.length; i++) {
      const c = cmpStr(dims[i - 1]![0], dims[i]![0]) || dims[i - 1]![1].cmp(dims[i]![1]);
      if (c > 0) sorted = false;
    }
    if (!sorted || dims.some(([, e]) => e.isZero())) throw new Error(`dimension vector not canonical: ${show(d[2])}`);
    return new Num(Frac.parse(d[1]), dims as Dims);
  }
  if (tag === "app" && d.length === 3) return new Compound(str(d[1]), list(d[2]).map(termFromJson));
  throw new Error(`not a term: ${show(x)}`);
}

export function atomToJson(a: Atom): { pred: string; args: Json[]; neg: boolean } {
  return { pred: a.pred, args: a.args.map(termToJson), neg: a.neg };
}

export function atomFromJson(d: unknown): Atom {
  if (!isDict(d) || !hasExactly(d, ["pred", "args", "neg"]) || typeof d.neg !== "boolean") {
    throw new Error(`not an atom: ${show(d)}`);
  }
  return new Atom(str(d.pred), list(d.args).map(termFromJson), d.neg);
}

export function spanToJson(s: Span | null): Json {
  return s === null ? null : [s.file, s.line, s.col, s.endLine, s.endCol];
}

export function spanFromJson(x: unknown): Span | null {
  if (x === null || x === undefined) return null;
  const d = list(x);
  if (d.length !== 5) throw new Error(`not a span: ${show(d)}`);
  return { file: str(d[0]), line: int(d[1]), col: int(d[2]), endLine: int(d[3]), endCol: int(d[4]) };
}

export function litToJson(lit: Literal): Json {
  switch (lit.t) {
    case "pos":
    case "naf":
      return [lit.t === "pos" ? "pos" : "not", atomToJson(lit.atom)];
    case "is":
      return ["is", lit.v.name, termToJson(lit.expr)];
    case "cmp":
      return ["cmp", lit.op, termToJson(lit.left), termToJson(lit.right)];
  }
}

export function litFromJson(x: unknown): Literal {
  const d = list(x);
  if (d.length === 2 && (d[0] === "pos" || d[0] === "not")) return (d[0] === "pos" ? Pos : Naf)(atomFromJson(d[1]));
  if (d.length === 3 && d[0] === "is") return Assign(new Var(str(d[1])), termFromJson(d[2]));
  if (d.length === 4 && d[0] === "cmp") return Compare(str(d[1]), termFromJson(d[2]), termFromJson(d[3]));
  throw new Error(`not a literal: ${show(x)}`);
}

export function programToJson(p: Program): Json {
  return {
    worlds: p.worlds.map((w) => [w.pred, w.closed]),
    facts: p.facts.map((f) => [f.id, atomToJson(f.atom), f.origin, spanToJson(f.span)]),
    domains: p.domains.map((d) => [d.id, d.pred, d.args.map(termToJson), d.values.map(termToJson), d.complete, spanToJson(d.span)]),
    rules: p.rules.map((r) => [r.id, atomToJson(r.head), r.body.map(litToJson), spanToJson(r.span)]),
  };
}

function rows(d: Record<string, unknown>, key: string, width: number): unknown[][] {
  const out = list(d[key]).map(list);
  if (out.some((r) => r.length !== width)) throw new Error(`malformed ${key} entry`);
  return out;
}

function bool(x: unknown, what: string): boolean {
  if (typeof x !== "boolean") throw new Error(`${what} must be true/false`);
  return x;
}

export function programFromJson(d: unknown): Program {
  if (!isDict(d) || !hasExactly(d, ["worlds", "facts", "domains", "rules"])) {
    throw new Error("a program has exactly: worlds, facts, domains, rules");
  }
  const worlds: World[] = rows(d, "worlds", 2).map(([pred, closed]) => {
    const c = bool(closed, "world policy");
    return { pred: str(pred), closed: c };
  });
  const facts: Fact[] = rows(d, "facts", 4).map(([i, a, o, s]) => ({ id: str(i), atom: atomFromJson(a), origin: str(o), span: spanFromJson(s) }));
  const domains: Domain[] = rows(d, "domains", 6).map(([i, pred, args, values, complete, s]) => {
    const c = bool(complete, "domain completeness");
    return { id: str(i), pred: str(pred), args: list(args).map(termFromJson), values: list(values).map(termFromJson), complete: c, span: spanFromJson(s) };
  });
  const rules: Rule[] = rows(d, "rules", 4).map(([i, h, b, s]) => ({ id: str(i), head: atomFromJson(h), body: list(b).map(litFromJson), span: spanFromJson(s) }));
  return new Program(worlds, facts, rules, domains);
}

// ---------------------------------------------------------------- direct text writers
// The same bytes as `pyDumps(xToJson(x))` (Python's json.dumps, sort_keys, default
// separators), written without building intermediate objects. Tests compare both.

export function termText(t: Term): string {
  switch (t.tag) {
    case "sym":
      return '["sym", ' + pyString(t.name) + "]";
    case "str":
      return '["str", ' + pyString(t.value) + "]";
    case "var":
      return '["var", ' + pyString(t.name) + "]";
    case "num": {
      let s = '["num", "' + t.value.toString() + '", [';
      for (let i = 0; i < t.dims.length; i++) s += (i ? ", " : "") + "[" + pyString(t.dims[i]![0]) + ', "' + t.dims[i]![1].toString() + '"]';
      return s + "]]";
    }
    case "app": {
      let s = '["app", ' + pyString(t.functor) + ", [";
      for (let i = 0; i < t.args.length; i++) s += (i ? ", " : "") + termText(t.args[i]!);
      return s + "]]";
    }
  }
}

export function atomText(a: Atom): string {
  let s = '{"args": [';
  for (let i = 0; i < a.args.length; i++) s += (i ? ", " : "") + termText(a.args[i]!);
  return s + '], "neg": ' + a.neg + ', "pred": ' + pyString(a.pred) + "}";
}

export function spanText(s: Span | null): string {
  return s === null ? "null" : "[" + pyString(s.file) + ", " + s.line + ", " + s.col + ", " + s.endLine + ", " + s.endCol + "]";
}

function litText(lit: Literal): string {
  switch (lit.t) {
    case "pos":
      return '["pos", ' + atomText(lit.atom) + "]";
    case "naf":
      return '["not", ' + atomText(lit.atom) + "]";
    case "is":
      return '["is", ' + pyString(lit.v.name) + ", " + termText(lit.expr) + "]";
    case "cmp":
      return '["cmp", ' + pyString(lit.op) + ", " + termText(lit.left) + ", " + termText(lit.right) + "]";
  }
}

const textList = <T>(xs: readonly T[], f: (x: T) => string) => "[" + xs.map(f).join(", ") + "]";

/** `json.dumps(program_to_json(p), sort_keys=True)`. */
export function programText(p: Program): string {
  return (
    '{"domains": ' +
    textList(p.domains, (d) => "[" + pyString(d.id) + ", " + pyString(d.pred) + ", " + textList(d.args, termText) + ", " + textList(d.values, termText) + ", " + d.complete + ", " + spanText(d.span) + "]") +
    ', "facts": ' +
    textList(p.facts, (f) => "[" + pyString(f.id) + ", " + atomText(f.atom) + ", " + pyString(f.origin) + ", " + spanText(f.span) + "]") +
    ', "rules": ' +
    textList(p.rules, (r) => "[" + pyString(r.id) + ", " + atomText(r.head) + ", " + textList(r.body, litText) + ", " + spanText(r.span) + "]") +
    ', "worlds": ' +
    textList(p.worlds, (w) => "[" + pyString(w.pred) + ", " + w.closed + "]") +
    "}"
  );
}
