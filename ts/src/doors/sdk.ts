/**
 * Snayu Guard TypeScript SDK: the one-call door for agent code.
 * Types follow GUARD.md section 4. Fail closed: a network error, a timeout, a non-2xx answer or an
 * answer that is not a well-formed decision never lets `guarded` run the function.
 */

export type FactArg = string | number | { str: string } | { num: string };

/** A fact the agent claims. Guard never trusts it as evidence (it becomes `claimed_<pred>`). */
export interface ClaimedFact {
  pred: string;
  args: FactArg[];
  neg?: boolean;
}

export type ArgValue = string | number | boolean | null;

export interface CheckRequest {
  kind: "action" | "claim";
  /** "refund", "done", "deploy", ... */
  type: string;
  target: string;
  args?: Record<string, ArgValue>;
  actor?: string;
  facts?: ClaimedFact[];
}

export type Decision = "allow" | "block" | "hold";

export interface CheckAnswer {
  decision: Decision;
  verdict?: { kind: string; [k: string]: unknown };
  reasons: string[];
  missing: string[];
  approvalId?: string;
  receipt?: { id: string; [k: string]: unknown };
  validUntil?: string;
}

export interface ApprovalAnswer {
  id?: string;
  state?: string;
  [k: string]: unknown;
}

export interface GuardClientOptions {
  /** Base URL, for example http://127.0.0.1:7341 */
  url: string;
  /** Bearer token. */
  token?: string;
  /** Per-request timeout in milliseconds (default 5000). */
  timeoutMs?: number;
}

/** Base class of everything the SDK throws. */
export class GuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** The network failed, the call timed out, or Guard answered in an unusable way. Fail closed. */
export class GuardUnreachable extends GuardError {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    if (status !== undefined) this.status = status;
  }
}

abstract class GuardRefused extends GuardError {
  answer: CheckAnswer;
  reasons: string[];
  missing: string[];
  approvalId: string | undefined;
  constructor(prefix: string, answer: CheckAnswer) {
    const bits = [...answer.reasons, ...answer.missing.map((m) => `missing ${m}`)];
    if (answer.approvalId) bits.push(`approval ${answer.approvalId}`);
    super(`${prefix}${bits.length ? ": " + bits.join("; ") : ""}`);
    this.answer = answer;
    this.reasons = answer.reasons;
    this.missing = answer.missing;
    this.approvalId = answer.approvalId;
  }
}

/** Guard said no: `forbidden`, refuted, or inconsistent. */
export class GuardBlocked extends GuardRefused {
  constructor(answer: CheckAnswer) {
    super("Guard blocked this", answer);
  }
}

/** Guard cannot say yes yet: evidence is missing, an adapter failed, or a person must approve. */
export class GuardHeld extends GuardRefused {
  constructor(answer: CheckAnswer) {
    super("Guard is holding this", answer);
  }
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x)) : [];
}

/** Validate a decoded answer. Anything that is not a clear decision is an error, never an allow. */
export function parseAnswer(raw: unknown): CheckAnswer {
  if (typeof raw !== "object" || raw === null) throw new GuardUnreachable("Guard answer is not an object");
  const o = raw as Record<string, unknown>;
  const d = o.decision;
  if (d !== "allow" && d !== "block" && d !== "hold") throw new GuardUnreachable(`Guard answer has no valid decision: ${String(d)}`);
  const a: CheckAnswer = { decision: d, reasons: strings(o.reasons), missing: strings(o.missing) };
  if (typeof o.verdict === "object" && o.verdict !== null) a.verdict = o.verdict as CheckAnswer["verdict"];
  if (typeof o.approvalId === "string") a.approvalId = o.approvalId;
  if (typeof o.receipt === "object" && o.receipt !== null) a.receipt = o.receipt as CheckAnswer["receipt"];
  if (typeof o.validUntil === "string") a.validUntil = o.validUntil;
  return a;
}

export class GuardClient {
  readonly url: string;
  private token: string | undefined;
  private timeoutMs: number;

  constructor(opts: GuardClientOptions) {
    this.url = opts.url.replace(/\/+$/, "");
    this.token = opts.token;
    this.timeoutMs = opts.timeoutMs ?? 5000;
  }

  private async call(method: string, path: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(this.timeoutMs) };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    let res: Response;
    let text: string;
    try {
      res = await fetch(this.url + path, init);
      text = await res.text();
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      if (name === "TimeoutError" || name === "AbortError") throw new GuardUnreachable(`Guard timed out after ${this.timeoutMs} ms`);
      throw new GuardUnreachable(`Guard unreachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) throw new GuardUnreachable(`Guard answered HTTP ${res.status}: ${text.slice(0, 200)}`, res.status);
    try {
      return JSON.parse(text);
    } catch {
      throw new GuardUnreachable("Guard answer is not JSON");
    }
  }

  /** Ask Guard. Throws GuardUnreachable when no clear answer comes back. */
  async check(request: CheckRequest): Promise<CheckAnswer> {
    return parseAnswer(await this.call("POST", "/v1/check", request));
  }

  async approve(id: string, approve: boolean, approver: string): Promise<ApprovalAnswer> {
    return (await this.call("POST", `/v1/approvals/${encodeURIComponent(id)}`, { approve, approver })) as ApprovalAnswer;
  }

  async pendingApprovals(): Promise<unknown[]> {
    const r = await this.call("GET", "/v1/approvals?state=pending");
    if (Array.isArray(r)) return r;
    const o = r as { approvals?: unknown };
    return Array.isArray(o?.approvals) ? o.approvals : [];
  }

  async receipt(id: string): Promise<unknown> {
    return this.call("GET", `/v1/receipts/${encodeURIComponent(id)}`);
  }

  async health(): Promise<unknown> {
    return this.call("GET", "/v1/health");
  }

  /**
   * Run `fn` only when Guard says allow. `fn` gets the answer, whose `receipt.id` is the
   * idempotency key. On block or hold throws GuardBlocked or GuardHeld; on any failure to get
   * an answer throws GuardUnreachable. `fn` has not run in any of those cases.
   */
  async guarded<T>(request: CheckRequest, fn: (answer: CheckAnswer) => T | Promise<T>): Promise<T> {
    const answer = await this.check(request);
    if (answer.decision === "block") throw new GuardBlocked(answer);
    if (answer.decision === "hold") throw new GuardHeld(answer);
    return fn(answer);
  }
}
