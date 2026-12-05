/**
 * The decision procedure (GUARD.md sections 1 and 2): collect facts from adapters, run the
 * kernel on the policy plus the request, have the checker accept the trace, read the
 * verdicts, and sign a receipt. Fail closed: any error, adapter error, timeout or invalid
 * bundle gives `hold`, never `allow`.
 */

import { run } from "../engine.ts";
import type { AdapterError, FactRecord } from "../facts/types.ts";
import { dumps } from "../trace.ts";
import { type AdapterCall, type AnyAdapter, collect, defaultAdapters } from "./adapters.ts";
import { type Bundle, type TrustOptions, verifyBundle } from "./bundle.ts";
import { actionId, type ApprovalState, approvalRecords, buildProgram, callerRecords, type Decision, derive, type GuardRequest, requestHash } from "./derive.ts";
import type { KeyPair } from "./keys.ts";
import { buildReceipt, type Receipt } from "./receipt.ts";

export interface DecideContext {
  bundle: Bundle;
  trust: TrustOptions;
  /** Request type -> the adapter calls that gather its facts. */
  adapters: Readonly<Record<string, readonly AdapterCall[]>>;
  registry?: ReadonlyMap<string, AnyAdapter>;
  timeoutMs?: number;
  /** Folder relative adapter paths are resolved against (the config file's). */
  baseDir?: string;
  /** The Guard key that signs receipts. */
  key: KeyPair;
  /** Stored approvals (approved or denied) of an action. */
  approvals?: (action: string) => readonly ApprovalState[];
  now?: () => Date;
}

export interface DecisionResult {
  decision: Decision;
  action: string;
  requestHash: string;
  verdict: Record<string, unknown> | null;
  reasons: string[];
  missing: string[];
  approvalId?: string;
  conflict?: string[];
  approvedBy?: string[];
  receipt: Receipt | null;
  validUntil: string | null;
  /** How long the decision took, in ms (adapters included). */
  ms: number;
}

export const DEFAULT_TIMEOUT_MS = 5000;

/** Decide one (already parsed) request. Never throws: an error is a hold. */
export async function decide(ctx: DecideContext, req: GuardRequest): Promise<DecisionResult> {
  const t0 = performance.now();
  const now = (ctx.now ?? (() => new Date()))();
  const action = actionId(req);
  const hash = requestHash(req);
  const hold = (reasons: string[]): DecisionResult => ({ decision: "hold", action, requestHash: hash, verdict: null, reasons, missing: [], receipt: null, validUntil: null, ms: performance.now() - t0 });
  try {
    const timeoutMs = ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const checked = await verifyBundle(ctx.bundle, { ...ctx.trust, now });
    if (!checked.ok) return hold(checked.problems.map((p) => `invalid_bundle: ${p}`));
    const calls = ctx.adapters[req.type] ?? [];
    const got = calls.length ? await collect(calls, { target: req.target, args: req.args }, ctx.registry ?? defaultAdapters, timeoutMs, ctx.baseDir) : { facts: [], errors: [] as AdapterError[] };
    const records: FactRecord[] = [...got.facts, ...callerRecords(req), ...approvalRecords(action, ctx.approvals?.(action) ?? [])];
    const program = buildProgram(checked.program, action, req, records);
    const r = run(program, { budget: { timeoutMs } });
    const d = derive(r.model, action, got.errors);
    const m = ctx.bundle.manifest;
    const receipt = await buildReceipt(
      {
        bundle: { name: m.name, version: m.version, policyHash: m.policyHash },
        action,
        request: req,
        requestHash: hash,
        facts: records,
        errors: got.errors,
        decision: d.decision,
        verdict: d.verdict,
        reasons: d.reasons,
        missing: d.missing,
        approvalId: d.approvalId ?? null,
        conflict: d.conflict ?? [],
        trace: dumps(r.trace),
      },
      ctx.key,
      now,
    );
    return {
      decision: d.decision,
      action,
      requestHash: hash,
      verdict: d.verdict,
      reasons: d.reasons,
      missing: d.missing,
      ...(d.approvalId ? { approvalId: d.approvalId } : {}),
      ...(d.conflict ? { conflict: d.conflict } : {}),
      ...(d.approvedBy ? { approvedBy: d.approvedBy } : {}),
      receipt,
      validUntil: receipt.validUntil,
      ms: performance.now() - t0,
    };
  } catch (e) {
    return hold([`guard_error: ${e instanceof Error ? e.message : String(e)}`]);
  }
}
