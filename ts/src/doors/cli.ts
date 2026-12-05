/**
 * `ovb doors ...`: the Guard doors on the command line.
 *
 *   ovb doors mcp  [--url URL] [--timeout-ms N]
 *   ovb doors hook stop    [--url URL] [--task-file PATH] [--exit2] [--timeout-ms N]
 *   ovb doors hook pretool [--url URL] [--tools Bash,Write] [--timeout-ms N]
 *
 * The bearer token comes from the environment variable SNAYU_GUARD_TOKEN, never from arguments.
 */

import { pretoolHook, stopHook, taskCompletedHook, type HookOptions } from "./claude-code.ts";
import { serveMcp } from "./mcp.ts";

export const DOORS_USAGE = `usage: ovb doors mcp [--url URL] [--timeout-ms N]
       ovb doors hook stop [--url URL] [--task-file PATH] [--exit2] [--timeout-ms N]
       ovb doors hook pretool [--url URL] [--tools Bash,Write] [--timeout-ms N]
       ovb doors hook task-completed [--url URL] [--task-file PATH] [--timeout-ms N]
  token: environment variable SNAYU_GUARD_TOKEN; default URL http://127.0.0.1:7341`;

interface Flags {
  url: string;
  taskFile?: string;
  exit2: boolean;
  tools: string[];
  timeoutMs?: number;
}

function parseFlags(args: string[]): Flags | null {
  const f: Flags = { url: "http://127.0.0.1:7341", exit2: false, tools: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const v = args[i + 1];
    if (a === "--exit2") f.exit2 = true;
    else if (a === "--url" && v !== undefined) f.url = args[++i]!;
    else if (a === "--task-file" && v !== undefined) f.taskFile = args[++i]!;
    else if (a === "--tools" && v !== undefined) f.tools = args[++i]!.split(",");
    else if (a === "--timeout-ms" && v !== undefined && /^\d+$/.test(v)) f.timeoutMs = Number(args[++i]);
    else return null;
  }
  return f;
}

export async function doorsMain(args: string[]): Promise<number> {
  const [sub, ...rest] = args;
  const token = process.env.SNAYU_GUARD_TOKEN;
  if (sub === "mcp") {
    const f = parseFlags(rest);
    if (!f) return usage();
    return serveMcp({ url: f.url, token, ...(f.timeoutMs ? { timeoutMs: f.timeoutMs } : {}) });
  }
  if (sub === "hook") {
    const [which, ...flags] = rest;
    const f = parseFlags(flags);
    if (!f || (which !== "stop" && which !== "pretool" && which !== "task-completed")) return usage();
    const o: HookOptions = { url: f.url, token, taskFile: f.taskFile, exit2: f.exit2, tools: f.tools, timeoutMs: f.timeoutMs };
    const raw = await Bun.stdin.text();
    const r = which === "stop" ? await stopHook(raw, o) : which === "pretool" ? await pretoolHook(raw, o) : await taskCompletedHook(raw, o);
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
    return r.code;
  }
  return usage();
}

function usage(): number {
  console.error(DOORS_USAGE);
  return 2;
}
