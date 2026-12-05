/** Shared helpers for the fact adapters. Untrusted glue: adapters only report what a source said. */

import type { AdapterError, AdapterResult, FactArg, FactRecord, FactSource } from "./types.ts";

export const ADAPTER_VERSION = "0.1.0";

/** A clock for tests: an ISO string, epoch milliseconds, or a Date. Default: the real time. */
export type NowInput = string | number | Date;

export function nowDate(now?: NowInput): Date {
  if (now === undefined) return new Date();
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) throw new Error(`bad clock value: ${String(now)}`);
  return d;
}

export function nowIso(now?: NowInput): string {
  return nowDate(now).toISOString();
}

/** `c_<first 12 hex of the commit>`. */
export function commitSym(commit: string): string {
  if (!/^[0-9a-fA-F]{12,64}$/.test(commit)) throw new Error(`not a commit id (need 12 or more hex digits): ${JSON.stringify(commit)}`);
  return `c_${commit.slice(0, 12).toLowerCase()}`;
}

export function err(adapter: string, message: string, retriable = false): AdapterError {
  return { adapter, message, retriable };
}

export function fail(adapter: string, message: string, retriable = false): AdapterResult {
  return { facts: [], errors: [err(adapter, message, retriable)] };
}

/** Builds records that share an adapter, a clock and a source hash. */
export function recorder(adapter: string, now?: NowInput) {
  const fetchedAt = nowIso(now);
  return (pred: string, args: FactArg[], uri: string, contentHash: string, neg = false): FactRecord => {
    const source: FactSource = { adapter, version: ADAPTER_VERSION, uri, fetchedAt, contentHash };
    return neg ? { pred, args, neg: true, source } : { pred, args, source };
  };
}

export function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Read a file's bytes, or report why not. */
export async function readBytes(path: string): Promise<{ bytes: Uint8Array } | { error: string }> {
  try {
    const f = Bun.file(path);
    if (!(await f.exists())) return { error: `file not found: ${path}` };
    return { bytes: await f.bytes() };
  } catch (e) {
    return { error: `cannot read ${path}: ${message(e)}` };
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A string that is safe to use as a kernel symbol made from untrusted text. */
export function symbolize(s: string, prefix = ""): string {
  const t = s.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return `${prefix}${t || "unnamed"}`;
}

export function absPath(p: string): string {
  return p.startsWith("/") ? p : `${process.cwd()}/${p}`;
}

export function requireString(input: unknown, key: string, errors: string[]): string | undefined {
  const v = isRecord(input) ? input[key] : undefined;
  if (typeof v !== "string" || v === "") {
    errors.push(`input.${key} must be a non-empty string`);
    return undefined;
  }
  return v;
}

export interface RunResult {
  code: number | null;
  stdout: Uint8Array;
  stderr: Uint8Array;
  timedOut: boolean;
  aborted: boolean;
  /** Set when the process could not start (for example, the program is not found). */
  spawnError?: string;
}

const MAX_OUTPUT = 16 * 1024 * 1024;

async function drain(stream: ReadableStream<Uint8Array> | null | undefined): Promise<Uint8Array> {
  if (!stream) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for await (const c of stream) {
    if (n < MAX_OUTPUT) {
      chunks.push(c);
      n += c.length;
    }
  }
  const out = new Uint8Array(Math.min(n, MAX_OUTPUT));
  let at = 0;
  for (const c of chunks) {
    const take = Math.min(c.length, out.length - at);
    out.set(c.subarray(0, take), at);
    at += take;
  }
  return out;
}

/**
 * Run a program with an argument array (never a shell). `env` is the whole environment: nothing is
 * inherited. On timeout or abort the process is killed.
 */
export async function runProcess(
  cmd: string[],
  opts: { cwd?: string; env: Record<string, string>; timeoutMs?: number; signal?: AbortSignal },
): Promise<RunResult> {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(cmd, { cwd: opts.cwd, env: opts.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  } catch (e) {
    return { code: null, stdout: new Uint8Array(), stderr: new Uint8Array(), timedOut: false, aborted: false, spawnError: message(e) };
  }
  let timedOut = false;
  let aborted = false;
  const timer = opts.timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        proc.kill("SIGKILL");
      }, opts.timeoutMs)
    : undefined;
  const onAbort = () => {
    aborted = true;
    proc.kill("SIGKILL");
  };
  if (opts.signal) {
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const [stdout, stderr] = await Promise.all([
      drain(proc.stdout as ReadableStream<Uint8Array>),
      drain(proc.stderr as ReadableStream<Uint8Array>),
    ]);
    const code = await proc.exited;
    return { code: timedOut || aborted ? null : code, stdout, stderr, timedOut, aborted };
  } finally {
    if (timer) clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  }
}

/** The environment for Git: no user config, no prompts, no hooks. */
export function gitEnv(): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: "/nonexistent",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
  };
}

export function text(b: Uint8Array): string {
  return new TextDecoder().decode(b);
}
