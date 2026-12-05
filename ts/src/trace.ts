/**
 * OVTrace data model and its JSON-lines form. Port of `raw/trace.py`.
 *
 * A trace is the evaluator's claimed derivation; the checker re-verifies all of it.
 * Writing matches Python byte for byte. Reading is at least as strict as Python's:
 * it never accepts a trace Python's reader refuses, and it refuses some malformed
 * ones Python would coerce (a non-string `kind`, a non-boolean `complete` entry).
 * Trusted code (the checker parses traces with it).
 */

import { atomFromJson, atomText, atomToJson, type Json, spanFromJson, spanText, spanToJson, termFromJson, termText, termToJson } from "./canon.ts";
import { Env, Label, type Lit } from "./labels.ts";
import type { Atom, Span } from "./program.ts";
import { cmpStr, pyDumps, pyString, splitLines } from "./pyjson.ts";
import type { Term } from "./terms.ts";

export const STEP_KINDS: ReadonlySet<string> = new Set(["fired", "blocked"]);
export const BLOCK_REASONS = ["budget", "missing", "naf_failed", "builtin_failed"] as const;

export interface NafRef {
  readonly atom: Atom;
  readonly step: number | null;
}

export interface Step {
  readonly id: number;
  readonly kind: string;
  readonly ruleId: string;
  readonly conclusion: Atom;
  readonly label: Label;
  readonly stratum: number;
  /** Sorted by variable name. */
  readonly subst: readonly (readonly [string, Term])[];
  readonly premises: readonly number[];
  readonly naf: readonly NafRef[];
  readonly prev: number | null;
  readonly span: Span | null;
  readonly reason: string;
}

export interface Trace {
  readonly steps: readonly Step[];
  /** Sorted by key. */
  readonly strata: readonly (readonly [string, number])[];
  /** Per stratum index. */
  readonly complete: readonly boolean[];
  readonly truncated: ReadonlyMap<string, Atom>;
}

export function labelToJson(lab: Label): string[][] {
  return lab.envs.map((e) => e.lits.map((l) => (l.s ? l.n : "~" + l.n)));
}

export function labelFromJson(data: unknown): Label {
  if (!Array.isArray(data)) throw new Error("label must be a list of environments");
  const envs: Env[] = [];
  for (const env of data) {
    if (!Array.isArray(env) || !env.every((x) => typeof x === "string")) throw new Error("environment must be a list of strings");
    envs.push(Env.of(env.map((x: string): Lit => (x.startsWith("~") ? { n: x.slice(1), s: false } : { n: x, s: true }))));
  }
  return Label.of(envs);
}

export function stepToJson(s: Step): Record<string, Json> {
  const subst = Object.fromEntries(s.subst.map(([k, v]) => [k, termToJson(v)]));
  const d: Record<string, Json> = {
    id: s.id,
    kind: s.kind,
    rule_id: s.ruleId,
    subst,
    premises: [...s.premises],
    naf: s.naf.map((n) => ({ atom: atomToJson(n.atom), step: n.step })),
    prev: s.prev,
    conclusion: atomToJson(s.conclusion),
    label: labelToJson(s.label),
    stratum: s.stratum,
    source_span: spanToJson(s.span),
  };
  if (s.reason) d.reason = s.reason;
  return d;
}

function labelText(lab: Label): string {
  let s = "[";
  lab.envs.forEach((e, i) => {
    s += (i ? ", [" : "[") + e.lits.map((l) => pyString(l.s ? l.n : "~" + l.n)).join(", ") + "]";
  });
  return s + "]";
}

/** One step as Python's `json.dumps(step_to_json(s), sort_keys=True)` writes it. */
export function stepText(s: Step): string {
  let t = '{"conclusion": ' + atomText(s.conclusion) + ', "id": ' + s.id + ', "kind": ' + pyString(s.kind) + ', "label": ' + labelText(s.label);
  t += ', "naf": [' + s.naf.map((n) => '{"atom": ' + atomText(n.atom) + ', "step": ' + (n.step ?? "null") + "}").join(", ") + "]";
  t += ', "premises": [' + s.premises.join(", ") + '], "prev": ' + (s.prev ?? "null");
  if (s.reason) t += ', "reason": ' + pyString(s.reason);
  t += ', "rule_id": ' + pyString(s.ruleId) + ', "source_span": ' + spanText(s.span) + ', "stratum": ' + s.stratum;
  return t + ', "subst": {' + s.subst.map(([k, v]) => pyString(k) + ": " + termText(v)).join(", ") + "}}";
}

/** The trace as JSON lines, byte for byte as Python's `raw/trace.py dumps` writes it. */
export function dumps(trace: Trace): string {
  const truncated = [...trace.truncated.values()].map(atomToJson).map((a) => [pyDumps(a), a] as const);
  truncated.sort((x, y) => cmpStr(x[0], y[0]));
  const header =
    '{"complete": [' + trace.complete.join(", ") + '], "kind": "header", "strata": {' +
    trace.strata.map(([k, v]) => pyString(k) + ": " + v).join(", ") + '}, "truncated": [' + truncated.map(([t]) => t).join(", ") + "]}";
  let out = header + "\n";
  for (const s of trace.steps) out += stepText(s) + "\n";
  return out;
}

function intOrNull(x: unknown): number | null {
  if (x === null || x === undefined) return null;
  if (typeof x !== "number" || !Number.isInteger(x)) throw new Error(`expected an integer step id, got ${JSON.stringify(x)}`);
  return x;
}

function string(x: unknown, what: string): string {
  if (typeof x !== "string") throw new Error(`${what} must be a string`);
  return x;
}

const isDict = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

export function stepFromJson(d: Record<string, unknown>): Step {
  const subst = d.subst ?? {};
  const premises = d.premises ?? [];
  const naf = d.naf ?? [];
  if (!isDict(subst) || !Array.isArray(premises) || !Array.isArray(naf)) throw new Error("malformed step");
  const sid = intOrNull(d.id);
  const stratum = intOrNull(d.stratum);
  if (sid === null || stratum === null) throw new Error("step needs id and stratum");
  const nafRefs: NafRef[] = naf.map((n) => {
    if (!isDict(n)) throw new Error("malformed naf reference");
    if (!Object.hasOwn(n, "atom")) throw new Error("naf reference needs an atom");
    return { atom: atomFromJson(n.atom), step: intOrNull(n.step) };
  });
  if (!Object.hasOwn(d, "kind") || !Object.hasOwn(d, "rule_id") || !Object.hasOwn(d, "conclusion") || !Object.hasOwn(d, "label")) {
    throw new Error("step needs kind, rule_id, conclusion and label");
  }
  const sub = Object.entries(subst).map(([k, v]) => [k, termFromJson(v)] as const);
  sub.sort((a, b) => cmpStr(a[0], b[0]));
  const prem: number[] = [];
  for (const x of premises) {
    const p = intOrNull(x);
    if (p !== null) prem.push(p);
  }
  return {
    id: sid,
    kind: string(d.kind, "kind"),
    ruleId: string(d.rule_id, "rule_id"),
    conclusion: atomFromJson(d.conclusion),
    label: labelFromJson(d.label),
    stratum,
    subst: sub,
    premises: prem,
    naf: nafRefs,
    prev: intOrNull(d.prev),
    span: spanFromJson(d.source_span),
    reason: d.reason === undefined ? "" : string(d.reason, "reason"),
  };
}

export function loads(text: string): Trace {
  const rows: unknown[] = splitLines(text)
    .filter((x) => x.trim())
    .map((x) => JSON.parse(x));
  const h = rows[0];
  if (!isDict(h) || h.kind !== "header") throw new Error("trace must start with a header line");
  if (!isDict(h.strata) || !Array.isArray(h.complete) || !Array.isArray(h.truncated)) throw new Error("malformed trace header");
  const strata = Object.entries(h.strata).map(([k, v]) => {
    if (typeof v !== "number" || !Number.isInteger(v)) throw new Error(`stratum of ${k} must be an integer`);
    return [k, v] as const;
  });
  strata.sort((a, b) => cmpStr(a[0], b[0]));
  const truncated = new Map<string, Atom>();
  for (const a of h.truncated) {
    const atom = atomFromJson(a);
    truncated.set(atom.ident, atom);
  }
  return {
    steps: rows.slice(1).map((r) => {
      if (!isDict(r)) throw new Error("a step must be an object");
      return stepFromJson(r);
    }),
    strata,
    complete: h.complete.map((x) => {
      if (typeof x !== "boolean") throw new Error("complete entries must be true/false");
      return x;
    }),
    truncated,
  };
}
