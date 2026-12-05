/**
 * The adapter registry and runner (GUARD.md sections 3 and 3a). Adapters only report what a
 * source said; a failure is an error, never a guess. Untrusted glue: the kernel and checker
 * decide what follows from the facts.
 *
 * Real adapters (git, tests, junit, sarif, github, http, stripe, ledger, json) live in
 * `src/facts/<name>.ts`. Wiring one in is one line: `registerAdapter(stripe)`, or add it to
 * `defaultAdapters`.
 */

import { isAbsolute, resolve } from "node:path";
import { toKernelFact } from "../facts/kernel.ts";
import { builtinAdapters } from "../facts/index.ts";
import type { Adapter, AdapterError, FactRecord } from "../facts/types.ts";
import { isRecord } from "./util.ts";

/** Adapters take inputs of their own shapes. */
export type AnyAdapter = Adapter<any>;

/** Adapters every Guard knows: the built-in ones from `src/facts/`. */
export const defaultAdapters = new Map<string, AnyAdapter>(Object.entries(builtinAdapters));

export function registerAdapter(a: AnyAdapter, registry: Map<string, AnyAdapter> = defaultAdapters): void {
  registry.set(a.name, a);
}

/** One configured adapter call: `{ "adapter": "stripe", "input": { "order": "${target}" } }`. */
export interface AdapterCall {
  adapter: string;
  input: unknown;
}

/** Predicates only Guard may state: an adapter reporting one is refused. */
export const RESERVED = new Set(["request", "target", "arg", "approved", "approval_denied", "allowed", "forbidden", "needs_approval", "missing"]);

/** Input keys whose relative values are paths, resolved against the config file's folder. */
export const PATH_KEYS = new Set(["file", "fixture", "repo", "path", "dir", "cwd"]);

export interface TemplateContext {
  target: string;
  args: Record<string, unknown>;
}

const PLACEHOLDER = /\$\{(target|args\.([A-Za-z_][A-Za-z0-9_]*))\}/g;

function lookup(name: string, arg: string | undefined, ctx: TemplateContext): unknown {
  if (!arg) return ctx.target;
  if (!Object.hasOwn(ctx.args, arg)) throw new Error(`the request has no arg ${arg}`);
  const v = ctx.args[arg];
  if (isRecord(v) && typeof v.str === "string") return v.str;
  if (isRecord(v) && typeof v.num === "string") return v.num;
  return v;
}

/**
 * Fill `${target}` and `${args.NAME}` in every string of an input. A string that is exactly
 * one placeholder takes the value itself (a number stays a number); otherwise values are
 * interpolated as text. Relative paths under PATH_KEYS are resolved against `baseDir`.
 */
export function fillTemplate(input: unknown, ctx: TemplateContext, baseDir?: string, key?: string): unknown {
  if (typeof input === "string") {
    const whole = /^\$\{(target|args\.([A-Za-z_][A-Za-z0-9_]*))\}$/.exec(input);
    let out: unknown = whole ? lookup(whole[1]!, whole[2], ctx) : input.replace(PLACEHOLDER, (_, n: string, a?: string) => String(lookup(n, a, ctx)));
    if (baseDir && key && PATH_KEYS.has(key) && typeof out === "string" && out && !isAbsolute(out)) out = resolve(baseDir, out);
    return out;
  }
  if (Array.isArray(input)) return input.map((x) => fillTemplate(x, ctx, baseDir));
  if (isRecord(input)) return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, fillTemplate(v, ctx, baseDir, k)]));
  return input;
}

export interface Collected {
  facts: FactRecord[];
  errors: AdapterError[];
}

/** Check a record an adapter returned; a bad one is an adapter error. */
function checkRecord(r: unknown): string | null {
  if (!isRecord(r) || typeof r.pred !== "string" || !Array.isArray(r.args) || !isRecord(r.source)) return "a fact without pred, args and source";
  const s = r.source;
  for (const k of ["adapter", "version", "uri", "fetchedAt", "contentHash"]) if (typeof s[k] !== "string") return `a fact whose source has no ${k}`;
  if (RESERVED.has(r.pred)) return `a fact named ${r.pred}, which only Guard may state`;
  if (r.pred.startsWith("claimed_")) return `a fact named ${r.pred}: claimed_* is for agent claims`;
  try {
    toKernelFact(r as unknown as FactRecord);
  } catch (e) {
    return `a bad fact ${r.pred}: ${e instanceof Error ? e.message : String(e)}`;
  }
  return null;
}

async function runOne(call: AdapterCall, ctx: TemplateContext, registry: ReadonlyMap<string, AnyAdapter>, timeoutMs: number, baseDir?: string): Promise<Collected> {
  const err = (message: string, retriable = false): Collected => ({ facts: [], errors: [{ adapter: call.adapter, message, retriable }] });
  const adapter = registry.get(call.adapter);
  if (!adapter) return err(`no adapter named ${call.adapter} is registered`);
  let input: unknown;
  try {
    input = fillTemplate(call.input, ctx, baseDir);
  } catch (e) {
    return err(e instanceof Error ? e.message : String(e));
  }
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Collected>((ok) => {
    timer = setTimeout(() => {
      ac.abort(new Error("timeout"));
      ok(err(`timed out after ${timeoutMs} ms`, true));
    }, timeoutMs);
  });
  try {
    const res = await Promise.race([
      adapter.collect(input, ac.signal).then(
        (r): Collected => {
          if (!isRecord(r) || !Array.isArray(r.facts) || !Array.isArray(r.errors)) return err("the adapter returned no { facts, errors }");
          const facts: FactRecord[] = [];
          const errors: AdapterError[] = [...r.errors];
          for (const f of r.facts) {
            const bad = checkRecord(f);
            if (bad) errors.push({ adapter: call.adapter, message: `refused ${bad}`, retriable: false });
            else facts.push(f);
          }
          return { facts, errors };
        },
        (e: unknown): Collected => err(`the adapter threw: ${e instanceof Error ? e.message : String(e)}`),
      ),
      timeout,
    ]);
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/** Run every configured adapter for a request type, in parallel, each under the timeout. */
export async function collect(calls: readonly AdapterCall[], ctx: TemplateContext, registry: ReadonlyMap<string, AnyAdapter>, timeoutMs: number, baseDir?: string): Promise<Collected> {
  const parts = await Promise.all(calls.map((c) => runOne(c, ctx, registry, timeoutMs, baseDir)));
  return { facts: parts.flatMap((p) => p.facts), errors: parts.flatMap((p) => p.errors) };
}
