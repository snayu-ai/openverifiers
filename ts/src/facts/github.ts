/**
 * github adapter: CI status of one commit from its check runs.
 *
 * Source: `fixture` (a JSON file shaped like the answer of the GitHub API) or, with no fixture,
 * the read-only `gh api repos/OWNER/NAME/commits/SHA/check-runs?per_page=100` (an argument array,
 * no shell). `sha` needs at least 12 hex digits. When a check name has several runs the one with
 * the highest id counts. Per check: ci_passed (completed: success, neutral, skipped), ci_failed
 * (completed with any other conclusion) or ci_pending (not completed). ci_all_passed(c) is
 * emitted when there is at least one check and all of them passed. More than 100 check runs is
 * an error (no partial answers).
 */

import { sha256 } from "./kernel.ts";
import type { Adapter, AdapterResult } from "./types.ts";
import { ADAPTER_VERSION, commitSym, fail, isRecord, message, readBytes, recorder, runProcess, text, type NowInput } from "./util.ts";

export interface GithubInput {
  repo: string;
  sha: string;
  fixture?: string;
  now?: NowInput;
}

function ghEnv(): Record<string, string> {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/nonexistent", NO_COLOR: "1" };
  for (const k of ["GH_TOKEN", "GITHUB_TOKEN", "GH_HOST", "XDG_CONFIG_HOME"]) if (process.env[k]) env[k] = process.env[k]!;
  return env;
}

const PASS = new Set(["success", "neutral", "skipped"]);

export const githubAdapter: Adapter<GithubInput> = {
  name: "github",
  version: ADAPTER_VERSION,
  async collect(input, signal): Promise<AdapterResult> {
    if (!input || typeof input.repo !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(input.repo)) return fail("github", 'input.repo must look like "owner/name"');
    let c: string;
    try {
      if (typeof input.sha !== "string") throw new Error("input.sha must be a string");
      c = commitSym(input.sha);
    } catch (e) {
      return fail("github", message(e));
    }
    let raw: Uint8Array;
    if (input.fixture) {
      const r = await readBytes(input.fixture);
      if ("error" in r) return fail("github", r.error);
      raw = r.bytes;
    } else {
      const run = await runProcess(["gh", "api", "-H", "Accept: application/vnd.github+json", `repos/${input.repo}/commits/${input.sha.toLowerCase()}/check-runs?per_page=100`], {
        env: ghEnv(),
        timeoutMs: 30_000,
        signal,
      });
      if (run.spawnError) return fail("github", `cannot run gh: ${run.spawnError}`);
      if (run.timedOut || run.aborted) return fail("github", "gh api timed out or was aborted", true);
      if (run.code !== 0) return fail("github", `gh api failed: ${text(run.stderr).trim().slice(0, 300)}`, true);
      raw = run.stdout;
    }
    try {
      const v: unknown = JSON.parse(text(raw));
      if (!isRecord(v) || !Array.isArray(v.check_runs)) throw new Error("not a check-runs answer");
      if (typeof v.total_count === "number" && v.total_count > v.check_runs.length) throw new Error(`truncated answer: ${v.check_runs.length} of ${v.total_count} check runs`);
      const latest = new Map<string, { id: number; state: "passed" | "failed" | "pending" }>();
      for (const r of v.check_runs) {
        if (!isRecord(r) || typeof r.name !== "string" || !r.name) throw new Error("a check run has no name");
        const id = typeof r.id === "number" ? r.id : 0;
        const state = r.status !== "completed" ? "pending" : typeof r.conclusion === "string" && PASS.has(r.conclusion) ? "passed" : "failed";
        const old = latest.get(r.name);
        if (!old || id >= old.id) latest.set(r.name, { id, state });
      }
      const rec = recorder("github", input.now);
      const hash = sha256(raw);
      const uri = `github:${input.repo}@${input.sha.slice(0, 12).toLowerCase()}`;
      const names = [...latest.keys()].sort();
      const facts = names.map((n) => rec(`ci_${latest.get(n)!.state}`, [c, { str: n }], uri, hash));
      if (names.length > 0 && names.every((n) => latest.get(n)!.state === "passed")) facts.push(rec("ci_all_passed", [c], uri, hash));
      return { facts, errors: [] };
    } catch (e) {
      return fail("github", message(e));
    }
  },
};
