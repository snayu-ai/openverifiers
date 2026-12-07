/**
 * The decision procedure's pure parts (GUARD.md section 2): the request's normal form and
 * action symbol A, the facts Guard injects, the program a decision runs, and the decision a
 * checked model gives. `decide.ts` runs it; `receipt.ts` re-runs it to verify a receipt.
 */

import type { CheckedModel } from "../checker.ts";
import { missingFrontier } from "../engine.ts";
import { argTerm, claimed, toKernelFact } from "../facts/kernel.ts";
import type { AdapterError, FactArg, FactRecord } from "../facts/types.ts";
import { showAtom, showTerm } from "../graph/build.ts";
import { Atom, type Fact, Program } from "../program.ts";
import { Sym, type Term, Var } from "../terms.ts";
import { find, type Verdict, verdict, verdictToJson } from "../verdict.ts";
import { BadRequest, canonical, isRecord, sha256Hex } from "./util.ts";

export type Kind = "action" | "claim";
export type ArgValue = string | number | boolean | { str: string } | { num: string };

/** A request in normal form: exactly what A and the request hash are computed from. */
export interface GuardRequest {
  kind: Kind;
  type: string;
  target: string;
  args: Record<string, ArgValue>;
  actor: string;
  /** Agent-supplied facts: they become `claimed_<pred>`, never evidence. */
  facts: { pred: string; args: FactArg[]; neg?: boolean }[];
}

export type Decision = "allow" | "block" | "hold";

const NAME = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const ARG_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SYMBOL = /^[A-Za-z0-9_.:@\-/]{1,200}$/;
const DECIMAL = /^-?(0|[1-9]\d*)(\.\d+)?$/;

function factArg(x: unknown, where: string): FactArg {
  if (typeof x === "string") {
    if (!x) throw new BadRequest(`${where}: an empty symbol`);
    return x;
  }
  if (typeof x === "number") {
    if (!Number.isSafeInteger(x)) throw new BadRequest(`${where}: ${x} is not a safe integer (write { "num": "..." })`);
    return x;
  }
  if (isRecord(x) && Object.keys(x).length === 1 && typeof x.str === "string") return { str: x.str };
  if (isRecord(x) && Object.keys(x).length === 1 && typeof x.num === "string" && DECIMAL.test(x.num)) return { num: x.num };
  throw new BadRequest(`${where}: not a symbol, integer, { str } or { num }`);
}

/** Validate and normalise a request body (throws BadRequest). */
export function parseRequest(x: unknown): GuardRequest {
  if (!isRecord(x)) throw new BadRequest("the request must be a JSON object");
  const extra = Object.keys(x).filter((k) => !["kind", "type", "target", "args", "actor", "facts"].includes(k));
  if (extra.length) throw new BadRequest(`unknown request fields: ${extra.join(", ")}`);
  if (x.kind !== "action" && x.kind !== "claim") throw new BadRequest('kind must be "action" or "claim"');
  if (typeof x.type !== "string" || !ARG_NAME.test(x.type)) throw new BadRequest("type must be a name (letters, digits, _)");
  if (typeof x.target !== "string" || !SYMBOL.test(x.target)) throw new BadRequest("target must be a symbol of 1-200 characters [A-Za-z0-9_.:@-/]");
  const args: Record<string, ArgValue> = {};
  if (x.args !== undefined) {
    if (!isRecord(x.args)) throw new BadRequest("args must be an object");
    for (const [k, v] of Object.entries(x.args)) {
      if (!ARG_NAME.test(k)) throw new BadRequest(`arg name ${JSON.stringify(k)} is not a name`);
      if (typeof v === "boolean") args[k] = v;
      else args[k] = factArg(v, `args.${k}`) as ArgValue;
    }
  }
  const actor = x.actor === undefined ? "" : x.actor;
  if (typeof actor !== "string" || actor.length > 200) throw new BadRequest("actor must be a string");
  const facts: GuardRequest["facts"] = [];
  if (x.facts !== undefined) {
    if (!Array.isArray(x.facts)) throw new BadRequest("facts must be a list");
    if (x.facts.length > 1000) throw new BadRequest("at most 1000 facts");
    x.facts.forEach((f, i) => {
      if (!isRecord(f) || typeof f.pred !== "string" || !NAME.test(f.pred) || !Array.isArray(f.args)) throw new BadRequest(`facts[${i}] needs pred (a name) and args (a list)`);
      if (f.neg !== undefined && typeof f.neg !== "boolean") throw new BadRequest(`facts[${i}].neg must be true or false`);
      const fact: GuardRequest["facts"][number] = { pred: f.pred, args: f.args.map((a, j) => factArg(a, `facts[${i}].args[${j}]`)) };
      if (f.neg) fact.neg = true;
      facts.push(fact);
    });
  }
  return { kind: x.kind, type: x.type, target: x.target, args, actor, facts };
}

export function canonicalRequest(r: GuardRequest): string {
  return canonical(r);
}

export function requestHash(r: GuardRequest): string {
  return `sha256:${sha256Hex(canonicalRequest(r))}`;
}

/** A = `a_<first 16 hex of sha256(canonical request)>`. */
export function actionId(r: GuardRequest): string {
  return `a_${sha256Hex(canonicalRequest(r)).slice(0, 16)}`;
}

export function approvalId(action: string): string {
  return `apr_${sha256Hex(`approval\u0000${action}`).slice(0, 16)}`;
}

const COMMIT = /^[0-9a-f]{12,64}$/;

/** An arg's kernel term. A hex `commit` becomes `c_<first 12 hex>`, the git and tests adapters' naming. */
export function argValueTerm(name: string, v: ArgValue): Term {
  if (typeof v === "boolean") return new Sym(String(v));
  if (name === "commit" && typeof v === "string" && COMMIT.test(v)) return new Sym(`c_${v.slice(0, 12)}`);
  return argTerm(v);
}

const ORIGIN = "fact:guard.request";

/** `request(A, Kind, Type)`, `target(A, T)` and `arg(A, Name, Value)` for each arg. */
export function requestFacts(action: string, r: GuardRequest): Fact[] {
  const a = new Sym(action);
  const out: Fact[] = [
    { id: "guard:request", atom: new Atom("request", [a, new Sym(r.kind), new Sym(r.type)]), origin: ORIGIN, span: null },
    { id: "guard:target", atom: new Atom("target", [a, new Sym(r.target)]), origin: ORIGIN, span: null },
  ];
  for (const k of Object.keys(r.args).sort()) {
    out.push({ id: `guard:arg:${k}`, atom: new Atom("arg", [a, new Sym(k), argValueTerm(k, r.args[k]!)]), origin: ORIGIN, span: null });
  }
  return out;
}

/** The agent's facts, renamed `claimed_<pred>` (GUARD.md section 3). */
export function callerRecords(r: GuardRequest): FactRecord[] {
  return r.facts.map((f) =>
    claimed({
      pred: f.pred,
      args: f.args,
      ...(f.neg ? { neg: true } : {}),
      source: { adapter: "caller", version: "-", uri: `caller:${r.actor || "anonymous"}`, fetchedAt: "-", contentHash: `sha256:${sha256Hex(canonical(f))}` },
    }),
  );
}

export interface ApprovalState {
  id: string;
  approver: string;
  state: "approved" | "denied";
  decidedAt: string;
  /** For an approval from Snayu Cloud: the signed approval Guard accepted (its hash goes into the fact's source). */
  signed?: unknown;
}

/** Stored approvals as facts: `approved(A, P)` or `approval_denied(A, P)`, source `guard.approval`. */
export function approvalRecords(action: string, approvals: readonly ApprovalState[]): FactRecord[] {
  return approvals.map((p) => ({
    pred: p.state === "approved" ? "approved" : "approval_denied",
    args: [action, p.approver],
    source: { adapter: "guard.approval", version: "0.1.0", uri: `guard:approval/${p.id}`, fetchedAt: p.decidedAt, contentHash: `sha256:${sha256Hex(canonical(p))}` },
  }));
}

/** The program a decision runs: the policy, the request facts, then the records (deduplicated by id). */
export function buildProgram(policy: Program, action: string, r: GuardRequest, records: readonly FactRecord[]): Program {
  const seen = new Set<string>();
  const facts: Fact[] = [...policy.facts, ...requestFacts(action, r)];
  for (const f of facts) seen.add(f.id);
  for (const rec of records) {
    const f = toKernelFact(rec);
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    facts.push(f);
  }
  return new Program(policy.worlds, facts, policy.rules, policy.domains);
}

export interface Derived {
  decision: Decision;
  verdict: Record<string, unknown>;
  reasons: string[];
  missing: string[];
  /** When held for approval. */
  approvalId?: string;
  /** For INCONSISTENT: the facts in conflict. */
  conflict?: string[];
  approvedBy?: string[];
}

export function verdictJson(v: Verdict): Record<string, unknown> {
  return { kind: v.kind, ...verdictToJson(v) };
}

const uniq = (xs: string[]) => [...new Set(xs)];

function provenArgs(m: CheckedModel, pred: string, action: string): string[] {
  return find(m, new Atom(pred, [new Sym(action), new Var("X")]))
    .filter(([, v]) => v.kind === "PROVEN")
    .map(([s]) => showTerm(s.get("X")!));
}

/**
 * The decision a checked model gives for A (GUARD.md sections 1 and 2):
 * an adapter error holds; INCONSISTENT blocks; a PROVEN `forbidden(A, R)` blocks; `allowed(A)`
 * REFUTED blocks, UNKNOWN holds with what is missing, PROVEN allows unless a PROVEN
 * `needs_approval(A, R)` has no `approved(A, P)` (hold) or has `approval_denied(A, P)` (block).
 */
export function derive(m: CheckedModel, action: string, errors: readonly AdapterError[]): Derived {
  const q = new Atom("allowed", [new Sym(action)]);
  let v = verdict(m, q);
  if (v.kind === "UNKNOWN" && v.reason === "open_world") {
    const frontier = missingFrontier(m, q);
    if (frontier.length) v = { ...v, missing: frontier, reason: "missing_facts" };
  }
  const vj = verdictJson(v);
  const missing = () => uniq([...provenArgs(m, "missing", action), ...(v.kind === "UNKNOWN" ? v.missing.flat().map(showAtom) : [])]);
  if (errors.length) return { decision: "hold", verdict: vj, reasons: uniq(errors.map((e) => `adapter_error:${e.adapter}`)), missing: missing() };
  if (v.kind === "INCONSISTENT") return { decision: "block", verdict: vj, reasons: ["inconsistent"], missing: [], conflict: [...v.conflictSet] };
  const forbidden = provenArgs(m, "forbidden", action);
  if (forbidden.length) return { decision: "block", verdict: vj, reasons: forbidden, missing: [] };
  if (v.kind === "REFUTED") return { decision: "block", verdict: vj, reasons: ["not_allowed"], missing: [] };
  if (v.kind === "UNKNOWN") return { decision: "hold", verdict: vj, reasons: v.reason === "budget" ? ["budget"] : [], missing: missing() };
  const needs = provenArgs(m, "needs_approval", action);
  if (!needs.length) return { decision: "allow", verdict: vj, reasons: [], missing: [] };
  const denied = provenArgs(m, "approval_denied", action);
  if (denied.length) return { decision: "block", verdict: vj, reasons: ["approval_denied", ...needs], missing: [] };
  const approved = provenArgs(m, "approved", action);
  if (approved.length) return { decision: "allow", verdict: vj, reasons: [], missing: [], approvedBy: approved };
  return { decision: "hold", verdict: vj, reasons: needs, missing: [], approvalId: approvalId(action) };
}
