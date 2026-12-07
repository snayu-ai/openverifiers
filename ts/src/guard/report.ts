/**
 * The weekly pilot report (CONTRACT section 3; snayu-hq/business/04-pilot-offer.md section 3).
 * Pure: no file IO, no runtime APIs. `ovb guard report` feeds it Guard's own store; Snayu Cloud
 * feeds it the decisions received over the link, so both compute the same JSON shape.
 *
 * Counted per route (request type) and mode:
 * - enforce: allow, block, hold as the agent was told;
 * - shadow: allow (the real decision was allow), wouldBlock, wouldHold (the agent was told allow);
 * - overrides (a person marked the block or hold wrong) and the false-block rate: overrides
 *   divided by all decisions on that route and mode;
 * - holds (real decision hold, enforced or not) and holds resolved: a later real allow for the
 *   same action, or an approved approval for it.
 * Also p50 and p95 decision time for actions and for claims separately, the approval wait
 * (created to decided) p50 and p95, and receipts verified (counted by the cloud only; null here).
 */

export type ReportMode = "shadow" | "enforce";

/** One decision, as Guard stores it or as the cloud received it (LinkDecision). */
export interface ReportDecision {
  at: string;
  action: string;
  kind: string;
  type: string;
  mode: ReportMode;
  /** What the agent was told. */
  decision: string;
  /** The real decision (equal to `decision` in enforce mode). */
  wouldBe: string;
  ms: number;
  /** True if a person overrode it as wrong. */
  overridden: boolean;
}

export interface ReportApproval {
  action: string;
  state: string;
  createdAt: string;
  decidedAt: string | null;
}

export interface ReportInput {
  /** The window, ISO-8601 UTC: decisions with from <= at < to are counted. */
  from: string;
  to: string;
  /** Decisions in the window; later ones may be included (they can resolve a hold). */
  decisions: readonly ReportDecision[];
  approvals: readonly ReportApproval[];
  /** Receipts re-checked with the open-source checker: known to the cloud only. */
  receiptsVerified?: number | null;
}

export interface Counts {
  decisions: number;
  allow: number;
  block: number;
  hold: number;
  wouldBlock: number;
  wouldHold: number;
  overrides: number;
  /** overrides / decisions; null when there are no decisions. */
  falseBlockRate: number | null;
  holds: number;
  holdsResolved: number;
  /** holdsResolved / holds; null when there are no holds. */
  holdsResolvedRate: number | null;
}

export interface RouteReport extends Counts {
  type: string;
  mode: ReportMode;
}

export interface Percentiles {
  n: number;
  p50: number | null;
  p95: number | null;
}

export interface PilotReport {
  v: 1;
  from: string;
  to: string;
  routes: RouteReport[];
  totals: Counts;
  /** Decision time in ms, measured by Guard (adapters included). */
  latencyMs: { action: Percentiles; claim: Percentiles };
  /** From hold-for-approval to a person's decision, in ms. */
  approvalWaitMs: Percentiles;
  receiptsVerified: number | null;
}

/** Nearest-rank percentile of a list (null when empty). */
export function percentile(xs: readonly number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]!;
}

function percentiles(xs: readonly number[]): Percentiles {
  const round = (x: number | null) => (x === null ? null : Math.round(x * 1000) / 1000);
  return { n: xs.length, p50: round(percentile(xs, 0.5)), p95: round(percentile(xs, 0.95)) };
}

function empty(): Counts {
  return { decisions: 0, allow: 0, block: 0, hold: 0, wouldBlock: 0, wouldHold: 0, overrides: 0, falseBlockRate: null, holds: 0, holdsResolved: 0, holdsResolvedRate: null };
}

function rates(c: Counts): Counts {
  return { ...c, falseBlockRate: c.decisions ? c.overrides / c.decisions : null, holdsResolvedRate: c.holds ? c.holdsResolved / c.holds : null };
}

export function buildReport(input: ReportInput): PilotReport {
  const from = Date.parse(input.from);
  const to = Date.parse(input.to);
  if (Number.isNaN(from) || Number.isNaN(to)) throw new Error("report window: from and to must be ISO times");
  const time = (s: string) => Date.parse(s);
  const inWindow = input.decisions.filter((d) => time(d.at) >= from && time(d.at) < to);
  // the earliest real allow and approval of each action, to tell whether a hold was resolved
  const allowAt = new Map<string, number[]>();
  for (const d of input.decisions) if (d.wouldBe === "allow") allowAt.set(d.action, [...(allowAt.get(d.action) ?? []), time(d.at)]);
  const approved = new Set(input.approvals.filter((a) => a.state === "approved").map((a) => a.action));
  const resolved = (d: ReportDecision) => approved.has(d.action) || (allowAt.get(d.action) ?? []).some((t) => t > time(d.at));

  const routes = new Map<string, RouteReport>();
  const totals = empty();
  for (const d of inWindow) {
    const key = `${d.type}\u0000${d.mode}`;
    let r = routes.get(key);
    if (!r) routes.set(key, (r = { type: d.type, mode: d.mode, ...empty() }));
    for (const c of [r, totals]) {
      c.decisions++;
      if (d.mode === "shadow") {
        if (d.wouldBe === "allow") c.allow++;
        else if (d.wouldBe === "block") c.wouldBlock++;
        else if (d.wouldBe === "hold") c.wouldHold++;
      } else if (d.decision === "allow") c.allow++;
      else if (d.decision === "block") c.block++;
      else if (d.decision === "hold") c.hold++;
      if (d.overridden) c.overrides++;
      if (d.wouldBe === "hold") {
        c.holds++;
        if (resolved(d)) c.holdsResolved++;
      }
    }
  }
  const waits = input.approvals
    .filter((a) => a.decidedAt !== null && time(a.createdAt) >= from && time(a.createdAt) < to)
    .map((a) => time(a.decidedAt!) - time(a.createdAt))
    .filter((ms) => ms >= 0);
  return {
    v: 1,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    routes: [...routes.values()].map((r) => rates(r) as RouteReport).sort((a, b) => a.type.localeCompare(b.type) || a.mode.localeCompare(b.mode)),
    totals: rates(totals),
    latencyMs: { action: percentiles(inWindow.filter((d) => d.kind === "action").map((d) => d.ms)), claim: percentiles(inWindow.filter((d) => d.kind === "claim").map((d) => d.ms)) },
    approvalWaitMs: percentiles(waits),
    receiptsVerified: input.receiptsVerified ?? null,
  };
}

const pct = (x: number | null) => (x === null ? "-" : `${(x * 100).toFixed(1)}%`);
const ms = (x: number | null) => (x === null ? "-" : x >= 60_000 ? `${(x / 60_000).toFixed(1)} min` : `${x.toFixed(1)} ms`);

/** The report as plain text, for a terminal or an email. */
export function formatReport(r: PilotReport): string {
  const lines = [`Snayu Guard pilot report, ${r.from} to ${r.to}`, ""];
  const head = ["route", "mode", "decisions", "allow", "block", "hold", "would-block", "would-hold", "overrides", "false-block rate", "holds resolved"];
  const rows = [...r.routes.map((x) => [x.type, x.mode, x]), ["all", "", r.totals]].map(([type, mode, c]) => {
    const k = c as Counts;
    return [String(type), String(mode), String(k.decisions), String(k.allow), String(k.block), String(k.hold), String(k.wouldBlock), String(k.wouldHold), String(k.overrides), pct(k.falseBlockRate), `${k.holdsResolved}/${k.holds} (${pct(k.holdsResolvedRate)})`];
  });
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i]!.length)));
  const fmt = (row: string[]) => row.map((x, i) => (i < 2 ? x.padEnd(width[i]!) : x.padStart(width[i]!))).join("  ").trimEnd();
  lines.push(fmt(head), ...rows.map(fmt), "");
  const p = (label: string, x: Percentiles, f: (v: number | null) => string) => `${label.padEnd(24)} n=${x.n}  p50 ${f(x.p50)}  p95 ${f(x.p95)}`;
  lines.push(p("decision time, actions", r.latencyMs.action, ms), p("decision time, claims", r.latencyMs.claim, ms), p("approval wait", r.approvalWaitMs, ms));
  lines.push(`receipts verified        ${r.receiptsVerified === null ? "counted by Snayu Cloud only" : r.receiptsVerified}`);
  lines.push("", "Shadow would-blocks are not catches until the customer confirms them. False-block rate = overrides / decisions on the route.");
  return lines.join("\n");
}
