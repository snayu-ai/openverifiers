/**
 * The link client (CONTRACT section 2; docs/LINK.md): Guard talks to Snayu Cloud outbound
 * only. Decisions go up from an outbox table (queued by Store.record in the decision's own
 * transaction); signed approvals, route modes, the project's bundle and revocations come down.
 *
 * Sending never delays a decision: check() only writes the outbox row; this client runs on its
 * own timer, and a failed sync backs off exponentially (doubling, capped at 5 minutes) while
 * Guard keeps deciding locally. Nothing from the cloud can make Guard allow by itself:
 * approvals must verify under the cloud approval key pinned in the config (and a passkey for
 * the routes that require one); route modes apply only with link.remoteModes; a bundle only
 * with link.remoteBundles and a valid signature by a trusted key; revocations only add to the
 * deny list.
 */

import { readFileSync } from "node:fs";
import { type Bundle, bundleHash, verifyBundle } from "./bundle.ts";
import { parseRoutes, type LinkConfig } from "./config.ts";
import { type Guard, newerBundle, STATE } from "./guard.ts";
import { acceptApproval, type ApproverKey, type HelloAnswer, type HelloRequest, parseApproverKeys, type SignedApproval } from "./link-protocol.ts";
import { keyId } from "./sign.ts";
import { isRecord } from "./util.ts";

export const GUARD_VERSION = "0.0.1";
export const MAX_BACKOFF_MS = 300_000;
/** Link answers are read up to this many bytes (CONTRACT 8.6). */
export const MAX_ANSWER_BYTES = 5 * 1024 * 1024;
/** Revocations taken from one answer, and kept in all (CONTRACT 8.6). */
export const MAX_REVOCATIONS_PER_ANSWER = 1000;
export const MAX_REVOCATIONS = 10_000;

/** A value from the cloud, safe to log: JSON-escaped (no raw newlines or control characters) and truncated (CONTRACT 8.10). */
export function clean(v: unknown, max = 200): string {
  const s = JSON.stringify(typeof v === "string" ? v : String(v));
  return s.length > max ? `${s.slice(0, max)}…(${s.length} chars)` : s;
}
const HASH = /^sha256:[0-9a-f]{64}$/;

export interface LinkOptions {
  fetch?: typeof fetch;
  /** First retry delay after a failure (default 1 s); doubles per failure up to maxBackoffMs. */
  minBackoffMs?: number;
  maxBackoffMs?: number;
  /** Per-request timeout (default 10 s). */
  requestTimeoutMs?: number;
  /** Poll interval when the cloud does not say (default 10 s). */
  pollMs?: number;
  /** Delay between a decision and sending it (default 200 ms). */
  kickMs?: number;
  log?: (msg: string) => void;
}

export interface RefusedItem {
  what: string;
  id: string;
  reason: string;
  at: string;
}

export interface LinkStatus {
  enabled: true;
  url: string;
  connected: boolean;
  guardId: string | null;
  projectId: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  failures: number;
  nextAttemptAt: string | null;
  outbox: number;
  /** The cloud announced an approval key other than the pinned one: its approvals are refused. */
  approvalKeyMismatch: boolean;
  remoteModes: boolean;
  remoteBundles: boolean;
  /** Recent approvals and bundles Guard refused, and decisions the cloud rejected (newest last, at most 20). */
  refused: RefusedItem[];
  /** Decisions the cloud rejected since this Guard started linking (dropped from the outbox, never retried). */
  rejected: number;
}

class LinkError extends Error {}

/**
 * The approver label recorded with an approval from the cloud (a symbol in `approved(A, P)`).
 * On a passkey route `fromKeysFile` is the keys-file entry's `email ?? name ?? userId` and wins
 * over what the cloud says (CONTRACT 8.5).
 */
export function approverLabel(a: SignedApproval, fromKeysFile?: string): string {
  const ok = (s: string) => /^[A-Za-z0-9_.@-]{1,100}$/.test(s);
  const safe = (s: string) => s.replace(/[^A-Za-z0-9_.@-]/g, "_").slice(0, 90);
  if (fromKeysFile !== undefined) return ok(fromKeysFile) ? fromKeysFile : `passkey_${safe(fromKeysFile)}`;
  if (ok(a.approver.email)) return a.approver.email;
  if (ok(a.approver.id)) return a.approver.id;
  return `cloud_${safe(a.approver.id)}`;
}

export class Link {
  private readonly cfg: LinkConfig;
  private readonly fetch: typeof fetch;
  private readonly minBackoff: number;
  private readonly maxBackoff: number;
  private readonly timeoutMs: number;
  private readonly kickMs: number;
  private readonly log: (msg: string) => void;
  private pollMs: number;
  private helloDone = false;
  private running = false;
  private busy: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextAt: number | null = null;
  private lastHealth = 0;
  readonly status: LinkStatus;

  constructor(
    readonly guard: Guard,
    private readonly token: string,
    opts: LinkOptions = {},
  ) {
    if (!guard.config.link) throw new Error("the config has no link");
    if (!token) throw new Error("the link token is empty");
    this.cfg = guard.config.link;
    this.fetch = opts.fetch ?? fetch;
    this.minBackoff = opts.minBackoffMs ?? 1000;
    this.maxBackoff = Math.min(opts.maxBackoffMs ?? MAX_BACKOFF_MS, MAX_BACKOFF_MS);
    this.timeoutMs = opts.requestTimeoutMs ?? 10_000;
    this.pollMs = opts.pollMs ?? 10_000;
    this.kickMs = opts.kickMs ?? 200;
    this.log = opts.log ?? ((m) => console.error(`link: ${m}`));
    this.status = {
      enabled: true, url: this.cfg.url, connected: false, guardId: null, projectId: null, lastOkAt: null, lastError: null, lastErrorAt: null,
      failures: 0, nextAttemptAt: null, outbox: guard.store.outboxCount(), approvalKeyMismatch: false,
      remoteModes: this.cfg.remoteModes, remoteBundles: this.cfg.remoteBundles, refused: [...guard.startupRefusals],
      rejected: guard.store.getState<number>(STATE.rejected) ?? 0,
    };
    guard.linkStatus = () => ({ ...this.status, outbox: guard.store.outboxCount() });
  }

  /** The delay before retry number `failures` (1, 2, ...): doubling from minBackoffMs, capped at 5 minutes. */
  backoffMs(failures: number): number {
    return Math.min(this.maxBackoff, this.minBackoff * 2 ** Math.min(30, Math.max(0, failures - 1)));
  }

  /** Run in the background until stop(). Returns at once. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.guard.onDecision = () => this.kick();
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.guard.onDecision = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.busy;
  }

  /** A decision was queued: send it soon, unless the link is backing off. */
  kick(): void {
    if (!this.running || this.status.failures > 0) return;
    const at = Date.now() + this.kickMs;
    if (this.nextAt === null || this.nextAt > at) this.schedule(this.kickMs);
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.nextAt = Date.now() + ms;
    this.status.nextAttemptAt = new Date(this.nextAt).toISOString();
    this.timer = setTimeout(() => void this.runOnce(), ms);
  }

  private async runOnce(): Promise<void> {
    this.timer = null;
    this.nextAt = null;
    if (this.busy) {
      await this.busy;
      if (this.running && !this.timer) this.schedule(0);
      return;
    }
    let delay: number;
    this.busy = this.sync().then(
      () => {
        delay = this.pollMs;
      },
      () => {
        delay = this.backoffMs(this.status.failures);
      },
    );
    await this.busy;
    this.busy = null;
    if (this.running && !this.timer) this.schedule(delay!);
  }

  /**
   * One round: hello (after a start or a failure), send the outbox, then poll approvals,
   * routes, the bundle and revocations, and report adapter health. Throws if the cloud
   * cannot be reached or answers badly; what was done before the failure stays done.
   */
  async sync(): Promise<void> {
    try {
      if (!this.helloDone) await this.hello();
      await this.flush();
      await this.flushApprovalStates();
      await this.pollApprovals();
      if (this.cfg.remoteModes) await this.pollRoutes();
      if (this.cfg.remoteBundles) await this.pollBundle();
      await this.pollRevocations();
      if (Date.now() - this.lastHealth >= 60_000) await this.health();
      this.status.connected = true;
      this.status.failures = 0;
      this.status.lastOkAt = new Date().toISOString();
    } catch (e) {
      this.helloDone = false;
      this.status.connected = false;
      this.status.failures++;
      this.status.lastError = e instanceof Error ? e.message : String(e);
      this.status.lastErrorAt = new Date().toISOString();
      throw e;
    } finally {
      this.status.outbox = this.guard.store.outboxCount();
    }
  }

  private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; data: unknown }> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}`, accept: "application/json" };
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(this.timeoutMs), redirect: "error" };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let res: Response;
    try {
      res = await this.fetch(`${this.cfg.url}/link/v1${path}`, init);
    } catch (e) {
      throw new LinkError(`${method} ${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (res.status === 204) return { status: 204, data: null };
    const text = await readCapped(res, MAX_ANSWER_BYTES).catch((e) => {
      throw new LinkError(`${method} ${path}: ${e instanceof Error ? e.message : String(e)}`);
    });
    if (!res.ok) throw new LinkError(`${method} ${path}: HTTP ${res.status}${res.status === 401 ? " (link token wrong or revoked)" : ""}: ${text.slice(0, 200)}`);
    try {
      return { status: res.status, data: JSON.parse(text) };
    } catch {
      throw new LinkError(`${method} ${path}: the answer is not JSON`);
    }
  }

  /**
   * Record and log a refusal. `id` and `reason` may hold cloud text: truncated in the status
   * (served as JSON, shown with textContent), JSON-escaped and truncated in the log.
   */
  private refuse(what: string, id: string, reason: string, verb = "refused"): void {
    this.status.refused.push({ what, id: id.slice(0, 120), reason: reason.slice(0, 400), at: new Date().toISOString() });
    if (this.status.refused.length > 20) this.status.refused.shift();
    this.log(`${verb} ${what} ${clean(id, 120)}: ${clean(reason, 400)}`);
  }

  async hello(): Promise<HelloAnswer> {
    const g = this.guard;
    const m = g.bundle?.manifest;
    const req: HelloRequest = {
      guardKeyId: g.key.keyId,
      guardPublicKey: g.key.publicKey,
      version: GUARD_VERSION,
      bundle: m ? { name: m.name, version: m.version, policyHash: m.policyHash } : null,
      adapters: [...new Set(Object.values(g.config.adapters).flatMap((calls) => calls.map((c) => c.adapter)))].sort(),
      routes: g.routes(),
      capabilities: { remoteModes: this.cfg.remoteModes, remoteBundles: this.cfg.remoteBundles, requirePasskey: [...this.cfg.requirePasskey] },
    };
    const { data } = await this.call("POST", "/hello", req);
    if (!isRecord(data) || typeof data.guardId !== "string" || typeof data.projectId !== "string") throw new LinkError("hello: the answer lacks guardId or projectId");
    const a = data as unknown as HelloAnswer;
    this.status.guardId = a.guardId;
    this.status.projectId = a.projectId;
    if (typeof a.pollSeconds === "number" && Number.isFinite(a.pollSeconds)) this.pollMs = Math.min(300, Math.max(1, a.pollSeconds)) * 1000;
    // the key is pinned in the config; the cloud's word about it is only compared, never used
    const mismatch = a.approvalKey !== this.cfg.cloudApprovalKey || a.approvalKeyId !== keyId(this.cfg.cloudApprovalKey);
    if (mismatch && !this.status.approvalKeyMismatch) this.log("the cloud announces an approval key other than the one pinned in the config: its approvals will be refused until the config is updated");
    this.status.approvalKeyMismatch = mismatch;
    if (this.cfg.remoteModes && a.routes !== undefined) this.applyRoutes(a.routes);
    this.helloDone = true;
    return a;
  }

  /**
   * Send queued decisions in batches. Delete what the cloud accepted, and what it rejected
   * (logged and counted, never sent again: CONTRACT 7.8); the rest is sent again next round.
   */
  async flush(): Promise<number> {
    let after = 0;
    let sent = 0;
    for (;;) {
      const batch = this.guard.store.outboxBatch(after);
      if (!batch.length) return sent;
      after = batch[batch.length - 1]!.id;
      const items = batch.map((b) => JSON.parse(b.body));
      const { data } = await this.call("POST", "/decisions", { items });
      const accepted = isRecord(data) && Array.isArray(data.accepted) ? data.accepted.filter((x): x is string => typeof x === "string") : [];
      const mine = new Set(batch.map((b) => b.localId));
      const rejected = isRecord(data) && Array.isArray(data.rejected) ? data.rejected.filter((x): x is { localId: string; error: unknown } => isRecord(x) && typeof x.localId === "string" && mine.has(x.localId)) : [];
      this.guard.store.outboxDelete([...accepted.filter((id) => mine.has(id)), ...rejected.map((r) => r.localId)]);
      if (rejected.length) {
        for (const r of rejected) this.refuse("decision", r.localId, `rejected by the cloud: ${String(r.error).slice(0, 300)}`, "the cloud rejected");
        this.status.rejected += rejected.length;
        this.guard.store.setState(STATE.rejected, this.status.rejected);
      }
      sent += accepted.length;
    }
  }

  /**
   * Report approvals decided locally (with the approver token) so the cloud closes them
   * (CONTRACT 8.15). Queued in the outbox when decided; deleted when the cloud answers 2xx.
   */
  async flushApprovalStates(): Promise<number> {
    let sent = 0;
    for (;;) {
      const batch = this.guard.store.outboxBatch(0, 100, 4_000_000, "approval-state");
      if (!batch.length) return sent;
      await this.call("POST", "/approval-states", { items: batch.map((b) => JSON.parse(b.body)) });
      this.guard.store.outboxDelete(batch.map((b) => b.localId), "approval-state");
      sent += batch.length;
    }
  }

  private approverKeys(): ApproverKey[] {
    if (!this.cfg.approverKeysFile) throw new Error("no approverKeysFile in the config");
    return parseApproverKeys(JSON.parse(readFileSync(this.cfg.approverKeysFile, "utf8")));
  }

  /** Fetch decided approvals after the stored cursor; apply each one that passes Guard's rules. */
  async pollApprovals(): Promise<{ applied: string[]; refused: string[] }> {
    const store = this.guard.store;
    const out = { applied: [] as string[], refused: [] as string[] };
    for (let page = 0; page < 20; page++) {
      const cursor = store.getState<string>(STATE.cursor);
      const { data } = await this.call("GET", `/approvals${cursor ? `?after=${encodeURIComponent(cursor)}` : ""}`);
      if (!isRecord(data) || !Array.isArray(data.items)) throw new LinkError("approvals: the answer lacks items");
      for (const item of data.items) {
        const id = isRecord(item) && typeof item.approvalId === "string" ? item.approvalId : "?";
        const r = await acceptApproval(item, {
          cloudApprovalKey: this.cfg.cloudApprovalKey,
          guardKeyId: this.guard.key.keyId,
          pending: (aid) => {
            const row = store.approval(aid);
            return row ? { action: row.action, state: row.state, type: row.request.type, createdAt: row.createdAt } : null;
          },
          requirePasskey: this.cfg.requirePasskey,
          approverKeys: () => this.approverKeys(),
          relyingParty: this.cfg.rpId && this.cfg.origins.length ? { rpId: this.cfg.rpId, origins: this.cfg.origins } : null,
        });
        if (!r.ok) {
          this.refuse("approval", id, r.reason);
          out.refused.push(id);
          continue;
        }
        const a = r.approval;
        const { changed, row } = store.decideApproval(a.approvalId, a.approve, approverLabel(a, r.label), new Date(a.decidedAt), a);
        if (changed) out.applied.push(a.approvalId);
        else {
          this.refuse("approval", id, `already ${row?.state}`);
          out.refused.push(id);
        }
      }
      const next = typeof data.cursor === "string" ? data.cursor : null;
      if (next !== null && next !== cursor) store.setState(STATE.cursor, next);
      if (!data.items.length || next === null || next === cursor) break;
    }
    return out;
  }

  private applyRoutes(x: unknown): void {
    try {
      this.guard.remoteRoutes = parseRoutes(x, "routes from the cloud");
      this.guard.store.setState(STATE.routes, this.guard.remoteRoutes);
    } catch (e) {
      this.refuse("routes", "-", e instanceof Error ? e.message : String(e));
    }
  }

  async pollRoutes(): Promise<void> {
    const { data } = await this.call("GET", "/routes");
    if (!isRecord(data)) throw new LinkError("routes: not an object");
    this.applyRoutes(data.routes);
  }

  /** Use the project's active bundle if it is signed by a trusted key and valid (link.remoteBundles only). */
  async pollBundle(): Promise<boolean> {
    const { status, data } = await this.call("GET", "/bundle");
    if (status === 204 || !isRecord(data) || data.bundle === undefined || data.bundle === null) return false;
    const b = data.bundle;
    const check = await verifyBundle(b, this.guard.trust());
    const name = isRecord(b) && isRecord(b.manifest) ? `${String(b.manifest.name)} ${String(b.manifest.version)}` : "?";
    if (!check.ok) {
      this.refuse("bundle", name, check.problems.join("; "));
      return false;
    }
    const bundle = b as Bundle;
    if (bundleHash(bundle) === bundleHash(this.guard.bundle)) return false;
    // no rollback (CONTRACT 8.1): an older bundle, even validly signed, could be a looser policy
    if (!newerBundle(bundle, this.guard.bundle)) {
      this.refuse("bundle", name, `not newer than the bundle in use (issued ${bundle.manifest.issuedAt}, in use ${this.guard.bundle.manifest.issuedAt}): refused as a rollback`);
      return false;
    }
    this.guard.bundle = bundle;
    this.guard.store.setState(STATE.bundle, bundle);
    this.log(`now using bundle ${clean(name)} from the cloud (${bundle.manifest.policyHash})`);
    return true;
  }

  /** Revoked policy hashes from the cloud: added to the deny list (never removed by the cloud). */
  async pollRevocations(): Promise<void> {
    const { data } = await this.call("GET", "/revocations");
    if (!isRecord(data) || !Array.isArray(data.policyHashes)) throw new LinkError("revocations: the answer lacks policyHashes");
    const given = data.policyHashes.filter((h): h is string => typeof h === "string" && HASH.test(h));
    if (given.length > MAX_REVOCATIONS_PER_ANSWER) this.refuse("revocations", "-", `${data.policyHashes.length} in one answer; only the first ${MAX_REVOCATIONS_PER_ANSWER} are taken`);
    const { added, dropped } = this.guard.addRevocations(given.slice(0, MAX_REVOCATIONS_PER_ANSWER), MAX_REVOCATIONS);
    if (dropped) this.refuse("revocations", "-", `${dropped} not kept: Guard keeps at most ${MAX_REVOCATIONS} revocations`);
    if (!added.length) return;
    this.guard.store.setState(STATE.revocations, this.guard.revoked);
    this.log(`revoked by the cloud: ${added.length > 5 ? `${added.slice(0, 5).join(", ")} and ${added.length - 5} more` : added.join(", ")}`);
  }

  async health(): Promise<void> {
    await this.call("POST", "/health", { adapters: [...this.guard.adapterHealth.values()] });
    this.lastHealth = Date.now();
  }
}

/** Read a response body as text, refusing more than `max` bytes (without reading the rest). */
export async function readCapped(res: Response, max: number): Promise<string> {
  const len = Number(res.headers.get("content-length") ?? "0");
  if (len > max) {
    await res.body?.cancel();
    throw new Error(`answer larger than ${max / 1024 / 1024} MB`);
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error(`answer larger than ${max / 1024 / 1024} MB`);
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new TextDecoder().decode(all);
}
