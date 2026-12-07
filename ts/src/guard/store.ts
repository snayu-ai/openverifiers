/**
 * Guard's audit store (GUARD.md section 7): decisions, receipts and approvals in bun:sqlite.
 * An approval is decided once: the state moves from pending only in a conditional UPDATE, so
 * two concurrent approvals record one decision.
 */

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DecisionResult, Mode } from "./decide.ts";
import type { ApprovalState, GuardRequest } from "./derive.ts";
import type { ApprovalStateItem, LinkDecision, LinkItem, SignedApproval } from "./link-protocol.ts";

export type OutboxKind = "decision" | "approval-state";
import type { Receipt } from "./receipt.ts";
import { sha256Hex } from "./util.ts";

export interface DecisionRow {
  id: number;
  at: string;
  action: string;
  kind: string;
  type: string;
  target: string;
  actor: string;
  decision: string;
  reasons: string[];
  missing: string[];
  approvalId: string | null;
  receiptId: string | null;
  ms: number;
  /** The route's mode when decided. */
  mode: Mode;
  /** The real decision; `decision` is what the agent was told (allow, in shadow mode). */
  wouldBe: string;
  /** The id the link sends to the cloud. */
  localId: string;
  /** A person's mark that this block or hold was wrong (a false block). */
  override: Override | null;
}

export interface Override {
  reason: string;
  by: string;
  at: string;
}

export interface ApprovalRow {
  id: string;
  action: string;
  request: GuardRequest;
  reasons: string[];
  state: "pending" | "approved" | "denied";
  createdAt: string;
  decidedAt: string | null;
  approver: string | null;
  /** "cloud" for an approval accepted from Snayu Cloud (signed), else "local". */
  via: "local" | "cloud";
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, action TEXT NOT NULL, kind TEXT NOT NULL,
  type TEXT NOT NULL, target TEXT NOT NULL, actor TEXT NOT NULL, decision TEXT NOT NULL,
  reasons TEXT NOT NULL, missing TEXT NOT NULL, approval_id TEXT, receipt_id TEXT, ms REAL NOT NULL);
CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, action TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, action TEXT NOT NULL UNIQUE, request TEXT NOT NULL, reasons TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'denied')),
  created_at TEXT NOT NULL, decided_at TEXT, approver TEXT);
CREATE INDEX IF NOT EXISTS approvals_state ON approvals (state);
CREATE INDEX IF NOT EXISTS decisions_at ON decisions (at);
CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, local_id TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS link_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS overrides (
  id INTEGER PRIMARY KEY AUTOINCREMENT, decision_id INTEGER NOT NULL UNIQUE REFERENCES decisions (id),
  reason TEXT NOT NULL, by TEXT NOT NULL, at TEXT NOT NULL);
`;

const DECISIONS = "SELECT d.*, o.reason AS o_reason, o.by AS o_by, o.at AS o_at FROM decisions d LEFT JOIN overrides o ON o.decision_id = d.id";

/** Columns added after v0, for databases made before them. */
const DECISION_COLUMNS: [string, string][] = [
  ["mode", "TEXT NOT NULL DEFAULT 'enforce'"],
  ["would_be", "TEXT"],
  ["local_id", "TEXT"],
];

type Raw = Record<string, string | number | null>;

export class Store {
  readonly db: Database;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    const have = new Set((this.db.query("PRAGMA table_info(decisions)").all() as Raw[]).map((r) => String(r.name)));
    for (const [name, type] of DECISION_COLUMNS) if (!have.has(name)) this.db.exec(`ALTER TABLE decisions ADD COLUMN ${name} ${type}`);
    const apr = new Set((this.db.query("PRAGMA table_info(approvals)").all() as Raw[]).map((r) => String(r.name)));
    if (!apr.has("signed")) this.db.exec("ALTER TABLE approvals ADD COLUMN signed TEXT");
    const ob = new Set((this.db.query("PRAGMA table_info(outbox)").all() as Raw[]).map((r) => String(r.name)));
    if (!ob.has("kind")) this.db.exec("ALTER TABLE outbox ADD COLUMN kind TEXT NOT NULL DEFAULT 'decision'");
  }

  /** When true, record() also queues each decision for the link to Snayu Cloud. */
  outbox = false;

  /**
   * Queued link items of one kind ("decision" for /decisions, "approval-state" for
   * /approval-states), oldest first, after `afterId`, up to `limit` items and about `maxBytes`.
   */
  outboxBatch(afterId: number, limit = 100, maxBytes = 4_000_000, kind: OutboxKind = "decision"): { id: number; localId: string; body: string }[] {
    const rows = this.db.query("SELECT id, local_id, body FROM outbox WHERE id > ? AND kind = ? ORDER BY id LIMIT ?").all(afterId, kind, limit) as Raw[];
    const out: { id: number; localId: string; body: string }[] = [];
    let bytes = 0;
    for (const r of rows) {
      const body = String(r.body);
      if (out.length && bytes + body.length > maxBytes) break;
      bytes += body.length;
      out.push({ id: Number(r.id), localId: String(r.local_id), body });
    }
    return out;
  }

  outboxDelete(localIds: readonly string[], kind: OutboxKind = "decision"): void {
    const q = this.db.query("DELETE FROM outbox WHERE local_id = ? AND kind = ?");
    this.db.transaction(() => {
      for (const id of localIds) q.run(id, kind);
    })();
  }

  outboxCount(): number {
    return Number((this.db.query("SELECT COUNT(*) AS n FROM outbox").get() as Raw).n);
  }

  getState<T>(key: string): T | null {
    const r = this.db.query("SELECT value FROM link_state WHERE key = ?").get(key) as Raw | null;
    return r ? (JSON.parse(String(r.value)) as T) : null;
  }

  setState(key: string, value: unknown): void {
    this.db.query("INSERT INTO link_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  }

  close(): void {
    this.db.close();
  }

  /**
   * Record a decision, its receipt, and a pending approval when it is held for one. The row
   * keeps the real decision's reasons and missing evidence (in shadow mode too).
   */
  record(req: GuardRequest, d: DecisionResult, now = new Date()): number {
    const at = now.toISOString();
    const real = d.shadow ?? d;
    const localId = `dec_${sha256Hex(crypto.getRandomValues(new Uint8Array(16))).slice(0, 20)}`;
    return this.db.transaction(() => {
      if (d.receipt) this.db.query("INSERT OR IGNORE INTO receipts (id, action, body) VALUES (?, ?, ?)").run(d.receipt.id, d.action, JSON.stringify(d.receipt));
      if (d.approvalId) {
        this.db
          .query("INSERT OR IGNORE INTO approvals (id, action, request, reasons, state, created_at) VALUES (?, ?, ?, ?, 'pending', ?)")
          .run(d.approvalId, d.action, JSON.stringify(req), JSON.stringify(d.reasons), at);
      }
      if (this.outbox) {
        const decision: LinkDecision = {
          localId, at, action: d.action, kind: req.kind, type: req.type, target: req.target, actor: req.actor, decision: d.decision, mode: d.mode,
          wouldBe: d.wouldBe, reasons: real.reasons, missing: real.missing, approvalId: d.approvalId ?? null, receiptId: d.receipt?.id ?? null, ms: d.ms,
        };
        const item: LinkItem = { decision };
        if (d.receipt) item.receipt = d.receipt;
        const apr = d.approvalId ? this.approval(d.approvalId) : null;
        if (apr && apr.state === "pending") item.approval = { id: apr.id, action: apr.action, request: apr.request, reasons: apr.reasons, createdAt: apr.createdAt };
        this.db.query("INSERT INTO outbox (local_id, body, created_at) VALUES (?, ?, ?)").run(localId, JSON.stringify(item), at);
      }
      const r = this.db
        .query("INSERT INTO decisions (at, action, kind, type, target, actor, decision, reasons, missing, approval_id, receipt_id, ms, mode, would_be, local_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(at, d.action, req.kind, req.type, req.target, req.actor, d.decision, JSON.stringify(real.reasons), JSON.stringify(real.missing), d.approvalId ?? null, d.receipt?.id ?? null, d.ms, d.mode, d.wouldBe, localId);
      return Number(r.lastInsertRowid);
    })();
  }

  decisions(limit = 50): DecisionRow[] {
    const rows = this.db.query(`${DECISIONS} ORDER BY d.id DESC LIMIT ?`).all(Math.max(1, Math.min(500, limit))) as Raw[];
    return rows.map((r) => this.decisionRow(r));
  }

  decision(id: number): DecisionRow | null {
    const r = this.db.query(`${DECISIONS} WHERE d.id = ?`).get(id) as Raw | null;
    return r ? this.decisionRow(r) : null;
  }

  /** Decisions at or after `since` (ISO time), oldest first. */
  decisionsSince(since: string): DecisionRow[] {
    return (this.db.query(`${DECISIONS} WHERE d.at >= ? ORDER BY d.id`).all(since) as Raw[]).map((r) => this.decisionRow(r));
  }

  private decisionRow(r: Raw): DecisionRow {
    return {
      id: Number(r.id),
      at: String(r.at),
      action: String(r.action),
      kind: String(r.kind),
      type: String(r.type),
      target: String(r.target),
      actor: String(r.actor),
      decision: String(r.decision),
      reasons: JSON.parse(String(r.reasons)),
      missing: JSON.parse(String(r.missing)),
      approvalId: r.approval_id === null ? null : String(r.approval_id),
      receiptId: r.receipt_id === null ? null : String(r.receipt_id),
      ms: Number(r.ms),
      mode: r.mode === "shadow" ? "shadow" : "enforce",
      wouldBe: String(r.would_be ?? r.decision),
      localId: r.local_id === null || r.local_id === undefined ? `dec_row${r.id}` : String(r.local_id),
      override: r.o_at === null || r.o_at === undefined ? null : { reason: String(r.o_reason), by: String(r.o_by), at: String(r.o_at) },
    };
  }

  /**
   * Mark a decision's block or hold (or, in shadow mode, its would-be block or hold) as wrong.
   * Once per decision: a second override changes nothing. It records a measure (a false block);
   * it does not release anything.
   */
  addOverride(decisionId: number, reason: string, by: string, now = new Date()): { row: DecisionRow | null; changed: boolean; error?: string } {
    return this.db.transaction(() => {
      const row = this.decision(decisionId);
      if (!row) return { row, changed: false, error: "no such decision" };
      if (row.wouldBe !== "block" && row.wouldBe !== "hold") return { row, changed: false, error: `only a block or hold can be overridden (this decision is ${row.wouldBe})` };
      const r = this.db.query("INSERT OR IGNORE INTO overrides (decision_id, reason, by, at) VALUES (?, ?, ?, ?)").run(decisionId, reason, by, now.toISOString());
      return r.changes === 1 ? { row: this.decision(decisionId), changed: true } : { row, changed: false, error: "already overridden" };
    })();
  }

  receipt(id: string): Receipt | null {
    const r = this.db.query("SELECT body FROM receipts WHERE id = ?").get(id) as Raw | null;
    return r ? (JSON.parse(String(r.body)) as Receipt) : null;
  }

  private approvalRow(r: Raw): ApprovalRow {
    return {
      id: String(r.id),
      action: String(r.action),
      request: JSON.parse(String(r.request)),
      reasons: JSON.parse(String(r.reasons)),
      state: String(r.state) as ApprovalRow["state"],
      createdAt: String(r.created_at),
      decidedAt: r.decided_at === null ? null : String(r.decided_at),
      approver: r.approver === null ? null : String(r.approver),
      via: r.signed === null || r.signed === undefined ? "local" : "cloud",
    };
  }

  approval(id: string): ApprovalRow | null {
    const r = this.db.query("SELECT * FROM approvals WHERE id = ?").get(id) as Raw | null;
    return r ? this.approvalRow(r) : null;
  }

  approvals(state?: ApprovalRow["state"], limit = 200): ApprovalRow[] {
    const rows = (state ? this.db.query("SELECT * FROM approvals WHERE state = ? ORDER BY created_at DESC LIMIT ?").all(state, limit) : this.db.query("SELECT * FROM approvals ORDER BY created_at DESC LIMIT ?").all(limit)) as Raw[];
    return rows.map((r) => this.approvalRow(r));
  }

  /** Approvals created at or after `since` (ISO time). */
  approvalsSince(since: string): ApprovalRow[] {
    return (this.db.query("SELECT * FROM approvals WHERE created_at >= ? ORDER BY created_at").all(since) as Raw[]).map((r) => this.approvalRow(r));
  }

  /** The decided approvals of an action, as decide() wants them. */
  approvalsFor(action: string): ApprovalState[] {
    const rows = this.db.query("SELECT * FROM approvals WHERE action = ? AND state != 'pending'").all(action) as Raw[];
    return rows.map((r) => ({
      id: String(r.id),
      approver: String(r.approver),
      state: String(r.state) as "approved" | "denied",
      decidedAt: String(r.decided_at),
      ...(r.signed === null || r.signed === undefined ? {} : { signed: JSON.parse(String(r.signed)) }),
    }));
  }

  /**
   * Approve or deny a pending approval. Returns the row and whether this call decided it;
   * a second call (concurrent or later) changes nothing.
   */
  decideApproval(id: string, approve: boolean, approver: string, now = new Date(), signed?: SignedApproval): { row: ApprovalRow | null; changed: boolean } {
    return this.db.transaction(() => {
      const r = this.db
        .query("UPDATE approvals SET state = ?, approver = ?, decided_at = ?, signed = ? WHERE id = ? AND state = 'pending'")
        .run(approve ? "approved" : "denied", approver, now.toISOString(), signed ? JSON.stringify(signed) : null, id);
      const row = this.approval(id);
      // decided here, not in the cloud: tell the cloud so it closes the approval (CONTRACT 8.15)
      if (r.changes === 1 && !signed && this.outbox && row) {
        const item: ApprovalStateItem = { approvalId: row.id, action: row.action, state: approve ? "approved" : "denied", decidedAt: row.decidedAt!, approver, source: "local" };
        this.db.query("INSERT INTO outbox (local_id, body, created_at, kind) VALUES (?, ?, ?, 'approval-state')").run(row.id, JSON.stringify(item), row.decidedAt!);
      }
      return { row, changed: r.changes === 1 };
    })();
  }
}
