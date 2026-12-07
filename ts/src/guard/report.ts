/**
 * The pilot report (CONTRACT sections 3 and 7.9; snayu-hq/business/04-pilot-offer.md section 3):
 * one shape and one computation, used by `ovb guard report` on Guard's own store and by Snayu
 * Cloud on the decisions it received over the link. Pure: plain rows in, JSON out; no file IO,
 * no database types, no runtime APIs (browser-safe).
 *
 * Counting rules:
 * - One row per (kind, type, mode). Decisions with from <= at < to are counted.
 * - `allow`, `block`, `hold` count the real decision (`wouldBe`). In a shadow row the agent was
 *   always told allow, so `block` and `hold` are 0 there and the real blocks and holds are
 *   `wouldBlock` and `wouldHold`; in an enforce row `wouldBlock` and `wouldHold` are 0.
 * - `overrides`: decisions in the row with at least one override (a person marked the block or
 *   hold as wrong). `falseBlockRate` = overrides / decisions, null when decisions is 0.
 * - `holds`: decisions whose real decision is hold. `holdsResolved`: those followed by a real
 *   allow for the same action symbol (later in time; decisions after `to` may be passed in for
 *   this), or whose action has an approved approval.
 * - `latency`: decision ms, actions and claims separately; `approvalWait`: created to decided, for
 *   approvals created in the window. Percentiles are nearest-rank.
 * - `receipts`: the cloud's receipt counts; null for Guard's local report.
 */

export type ReportMode = "shadow" | "enforce";
export type ReportKind = "action" | "claim";

/** One decision: a row of Guard's store or of the cloud's decisions table. */
export interface ReportDecisionRow {
  id: string | number;
  at: string;
  action: string;
  kind: ReportKind;
  type: string;
  mode: ReportMode;
  /** What the agent was told. */
  decision: string;
  /** The real decision (equal to `decision` in enforce mode). */
  wouldBe: string;
  ms: number;
}

export interface ReportApprovalRow {
  action: string;
  state: string;
  createdAt: string;
  decidedAt: string | null;
}

export interface ReportOverrideRow {
  /** The `id` of the decision overridden. */
  decisionId: string | number;
}

export interface ReportReceipts {
  stored: number;
  verified: number;
  failed: number;
  unchecked: number;
  links: number;
  linkViews: number;
}

export interface ReportInput {
  /** ISO-8601 UTC, inclusive. */
  from: string;
  /** ISO-8601 UTC, exclusive. */
  to: string;
  /** Default: now. */
  generatedAt?: string;
  decisions: readonly ReportDecisionRow[];
  approvals: readonly ReportApprovalRow[];
  overrides: readonly ReportOverrideRow[];
  /** Counted by the cloud only; Guard passes null. */
  receipts?: ReportReceipts | null;
}

export interface Percentiles {
  /** Number of samples. */
  n: number;
  /** Milliseconds; null when n is 0. */
  p50: number | null;
  p95: number | null;
}

export interface ReportRow {
  kind: ReportKind;
  type: string;
  mode: ReportMode;
  decisions: number;
  allow: number;
  block: number;
  hold: number;
  wouldBlock: number;
  wouldHold: number;
  overrides: number;
  falseBlockRate: number | null;
  holds: number;
  holdsResolved: number;
}

export type ReportTotals = Omit<ReportRow, "kind" | "type" | "mode">;

export interface Report {
  v: 1;
  /** ISO-8601 UTC, inclusive. */
  from: string;
  /** ISO-8601 UTC, exclusive. */
  to: string;
  generatedAt: string;
  rows: ReportRow[];
  totals: ReportTotals;
  /** Decision time, from request received to answer sent, measured by Guard. */
  latency: { action: Percentiles; claim: Percentiles };
  /** Time from hold-for-approval to a person's decision. */
  approvalWait: Percentiles;
  receipts: ReportReceipts | null;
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

function empty(): ReportTotals {
  return { decisions: 0, allow: 0, block: 0, hold: 0, wouldBlock: 0, wouldHold: 0, overrides: 0, falseBlockRate: null, holds: 0, holdsResolved: 0 };
}

export function buildReport(input: ReportInput): Report {
  const from = Date.parse(input.from);
  const to = Date.parse(input.to);
  if (Number.isNaN(from) || Number.isNaN(to)) throw new Error("report window: from and to must be ISO times");
  const time = (s: string) => Date.parse(s);
  const inWindow = input.decisions.filter((d) => time(d.at) >= from && time(d.at) < to);
  const overridden = new Set(input.overrides.map((o) => String(o.decisionId)));
  // A hold is resolved when its action was approved or allowed at some later time, so only the
  // latest allow per action matters (one pass; unparsable times never count as later).
  const lastAllow = new Map<string, number>();
  for (const d of input.decisions) {
    const t = time(d.at);
    if (d.wouldBe === "allow" && t > (lastAllow.get(d.action) ?? -Infinity)) lastAllow.set(d.action, t);
  }
  const approved = new Set(input.approvals.filter((a) => a.state === "approved").map((a) => a.action));
  const resolved = (d: ReportDecisionRow) => approved.has(d.action) || (lastAllow.get(d.action) ?? -Infinity) > time(d.at);

  const rows = new Map<string, ReportRow>();
  const totals = empty();
  for (const d of inWindow) {
    const key = `${d.kind}\u0000${d.type}\u0000${d.mode}`;
    let r = rows.get(key);
    if (!r) rows.set(key, (r = { kind: d.kind, type: d.type, mode: d.mode, ...empty() }));
    for (const c of [r, totals]) {
      c.decisions++;
      if (d.wouldBe === "allow") c.allow++;
      else if (d.wouldBe === "block") d.mode === "shadow" ? c.wouldBlock++ : c.block++;
      else if (d.wouldBe === "hold") d.mode === "shadow" ? c.wouldHold++ : c.hold++;
      if (overridden.has(String(d.id))) c.overrides++;
      if (d.wouldBe === "hold") {
        c.holds++;
        if (resolved(d)) c.holdsResolved++;
      }
    }
  }
  const rate = <T extends ReportTotals>(c: T): T => ({ ...c, falseBlockRate: c.decisions ? c.overrides / c.decisions : null });
  const waits = input.approvals
    .filter((a) => a.decidedAt !== null && time(a.createdAt) >= from && time(a.createdAt) < to)
    .map((a) => time(a.decidedAt!) - time(a.createdAt))
    .filter((ms) => ms >= 0);
  return {
    v: 1,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    rows: [...rows.values()].map(rate).sort((a, b) => a.type.localeCompare(b.type) || a.kind.localeCompare(b.kind) || a.mode.localeCompare(b.mode)),
    totals: rate(totals),
    latency: { action: percentiles(inWindow.filter((d) => d.kind === "action").map((d) => d.ms)), claim: percentiles(inWindow.filter((d) => d.kind === "claim").map((d) => d.ms)) },
    approvalWait: percentiles(waits),
    receipts: input.receipts ?? null,
  };
}

const pct = (x: number | null) => (x === null ? "-" : `${(x * 100).toFixed(1)}%`);
const ms = (x: number | null) => (x === null ? "-" : x >= 60_000 ? `${(x / 60_000).toFixed(1)} min` : `${x.toFixed(1)} ms`);

/** The report as plain text, for a terminal or an email. */
export function formatReport(r: Report): string {
  const lines = [`Snayu Guard pilot report, ${r.from} to ${r.to}`, ""];
  const head = ["kind", "route", "mode", "decisions", "allow", "block", "hold", "would-block", "would-hold", "overrides", "false-block rate", "holds resolved"];
  const rows = [...r.rows.map((x): [string, string, string, ReportTotals] => [x.kind, x.type, x.mode, x]), ["", "all", "", r.totals] as [string, string, string, ReportTotals]].map(([kind, type, mode, k]) => [
    kind, type, mode, String(k.decisions), String(k.allow), String(k.block), String(k.hold), String(k.wouldBlock), String(k.wouldHold), String(k.overrides), pct(k.falseBlockRate),
    `${k.holdsResolved}/${k.holds} (${pct(k.holds ? k.holdsResolved / k.holds : null)})`,
  ]);
  const width = head.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i]!.length)));
  const fmt = (row: string[]) => row.map((x, i) => (i < 3 ? x.padEnd(width[i]!) : x.padStart(width[i]!))).join("  ").trimEnd();
  lines.push(fmt(head), ...rows.map(fmt), "");
  const p = (label: string, x: Percentiles, f: (v: number | null) => string) => `${label.padEnd(24)} n=${x.n}  p50 ${f(x.p50)}  p95 ${f(x.p95)}`;
  lines.push(p("decision time, actions", r.latency.action, ms), p("decision time, claims", r.latency.claim, ms), p("approval wait", r.approvalWait, ms));
  const rc = r.receipts;
  lines.push(`receipts verified        ${rc === null ? "counted by Snayu Cloud only" : `${rc.verified} of ${rc.stored} stored (${rc.failed} failed, ${rc.unchecked} unchecked); ${rc.links} links, ${rc.linkViews} views`}`);
  lines.push("", "Shadow would-blocks are not catches until the customer confirms them. False-block rate = overrides / decisions on the route.");
  return lines.join("\n");
}
