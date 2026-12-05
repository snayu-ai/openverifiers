/**
 * Guard's audit store (GUARD.md section 7): decisions, receipts and approvals in bun:sqlite.
 * An approval is decided once: the state moves from pending only in a conditional UPDATE, so
 * two concurrent approvals record one decision.
 */

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DecisionResult } from "./decide.ts";
import type { ApprovalState, GuardRequest } from "./derive.ts";
import type { Receipt } from "./receipt.ts";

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
`;

type Raw = Record<string, string | number | null>;

export class Store {
  readonly db: Database;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  /** Record a decision, its receipt, and a pending approval when it is held for one. */
  record(req: GuardRequest, d: DecisionResult, now = new Date()): number {
    const at = now.toISOString();
    return this.db.transaction(() => {
      if (d.receipt) this.db.query("INSERT OR IGNORE INTO receipts (id, action, body) VALUES (?, ?, ?)").run(d.receipt.id, d.action, JSON.stringify(d.receipt));
      if (d.approvalId) {
        this.db
          .query("INSERT OR IGNORE INTO approvals (id, action, request, reasons, state, created_at) VALUES (?, ?, ?, ?, 'pending', ?)")
          .run(d.approvalId, d.action, JSON.stringify(req), JSON.stringify(d.reasons), at);
      }
      const r = this.db
        .query("INSERT INTO decisions (at, action, kind, type, target, actor, decision, reasons, missing, approval_id, receipt_id, ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(at, d.action, req.kind, req.type, req.target, req.actor, d.decision, JSON.stringify(d.reasons), JSON.stringify(d.missing), d.approvalId ?? null, d.receipt?.id ?? null, d.ms);
      return Number(r.lastInsertRowid);
    })();
  }

  decisions(limit = 50): DecisionRow[] {
    const rows = this.db.query("SELECT * FROM decisions ORDER BY id DESC LIMIT ?").all(Math.max(1, Math.min(500, limit))) as Raw[];
    return rows.map((r) => ({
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
    }));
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

  /** The decided approvals of an action, as decide() wants them. */
  approvalsFor(action: string): ApprovalState[] {
    const rows = this.db.query("SELECT * FROM approvals WHERE action = ? AND state != 'pending'").all(action) as Raw[];
    return rows.map((r) => ({ id: String(r.id), approver: String(r.approver), state: String(r.state) as "approved" | "denied", decidedAt: String(r.decided_at) }));
  }

  /**
   * Approve or deny a pending approval. Returns the row and whether this call decided it;
   * a second call (concurrent or later) changes nothing.
   */
  decideApproval(id: string, approve: boolean, approver: string, now = new Date()): { row: ApprovalRow | null; changed: boolean } {
    const r = this.db
      .query("UPDATE approvals SET state = ?, approver = ?, decided_at = ? WHERE id = ? AND state = 'pending'")
      .run(approve ? "approved" : "denied", approver, now.toISOString(), id);
    return { row: this.approval(id), changed: r.changes === 1 };
  }
}
