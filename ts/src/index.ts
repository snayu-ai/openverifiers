/**
 * OpenVerifiers for Bun: the RawOV kernel.
 *
 * Trusted: terms, labels, builtins, programs, canonical JSON, traces, the checker,
 * verdicts and OVState. Untrusted: the evaluator and the engine glue (their output
 * is re-checked). The `.ov` front end and the object layer are still Python.
 */

export { Frac } from "./fraction.ts";
export { cmpStr, pyDumps } from "./pyjson.ts";
export { Compound, Num, Str, Sym, Var, compareTerms, makeDims, match, substitute, type Dims, type Subst, type Term } from "./terms.ts";
export * as labels from "./labels.ts";
export { Env, Label } from "./labels.ts";
export { ARITH, COMPARISONS, applyOp, compare, evaluate as evaluateExpr } from "./builtins.ts";
export { Assign, Atom, Compare, Naf, Pos, Program, assumptionOf, effectiveBody, strataViolations, validate, type Domain, type Fact, type Literal, type Rule, type Span, type World } from "./program.ts";
export { atomFromJson, atomToJson, programFromJson, programToJson, termFromJson, termToJson, type Json } from "./canon.ts";
export { dumps as dumpTrace, loads as loadTrace, type NafRef, type Step, type Trace } from "./trace.ts";
export { CheckedModel, TraceRejected, checkJson, checkTrace } from "./checker.ts";
export { defaultContext, find, leaves, proof, verdict, verdictToJson, type Verdict } from "./verdict.ts";
export * as state from "./state.ts";
export { DEFAULT_BUDGET, InvalidProgram, NotStratifiable, evaluate, evaluateFull, stratify, type Blocked, type Budget, type EvalOptions } from "./evaluate.ts";
export { ask, findAll, missingFrontier, run, without, type Run } from "./engine.ts";
export * as graph from "./graph/index.ts";
