/**
 * tests adapter: Guard runs the test command itself, in a clean checkout of exactly one commit.
 *
 * SECURITY: `command` comes from Guard's own configuration (guard.config.json), never from the
 * agent or from a request. Running it executes code from the repository at that commit, so a
 * commit can run anything the command allows; the process gets a minimal environment (PATH, a
 * private HOME and TMPDIR, CI=1) and no secrets, a time limit, and a temporary checkout that is
 * removed afterwards, but it is not a sandbox. Run Guard where the repository is trusted to that
 * degree, or wrap `command` in a container runner.
 *
 * Emits tests_ran(c) once the command has finished, then tests_passed(c) on exit code 0 or
 * tests_failed(c) otherwise. A timeout, an abort, or a command that cannot start gives an error
 * and no pass or fail fact. Uncommitted edits in the working tree never reach the checkout.
 */

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "./kernel.ts";
import type { Adapter, AdapterResult } from "./types.ts";
import { ADAPTER_VERSION, commitSym, fail, gitEnv, message, recorder, runProcess, text, type NowInput } from "./util.ts";

export interface TestsInput {
  repo: string;
  rev: string;
  /** Program and arguments, run without a shell inside the checkout. From Guard's configuration. */
  command: string[];
  timeoutMs: number;
  now?: NowInput;
}

function git(repo: string, args: string[], signal?: AbortSignal) {
  return runProcess(["git", "-C", repo, "-c", "core.hooksPath=/dev/null", ...args], { env: gitEnv(), timeoutMs: 120_000, signal });
}

export const testsAdapter: Adapter<TestsInput> = {
  name: "tests",
  version: ADAPTER_VERSION,
  async collect(input, signal): Promise<AdapterResult> {
    if (!input || typeof input.repo !== "string" || !input.repo) return fail("tests", "input.repo must be a non-empty string");
    if (typeof input.rev !== "string" || !input.rev || input.rev.startsWith("-") || /[\0\n]/.test(input.rev)) {
      return fail("tests", "input.rev must be a revision name that does not start with '-'");
    }
    if (!Array.isArray(input.command) || input.command.length === 0 || input.command.some((a) => typeof a !== "string" || a.includes("\0")) || input.command[0] === "") {
      return fail("tests", "input.command must be a non-empty array of strings");
    }
    if (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs <= 0) return fail("tests", "input.timeoutMs must be a positive integer");

    const resolved = await git(input.repo, ["rev-parse", "--verify", "--end-of-options", `${input.rev}^{commit}`], signal);
    if (resolved.spawnError) return fail("tests", `cannot run git: ${resolved.spawnError}`);
    if (resolved.code !== 0) return fail("tests", `cannot resolve revision ${JSON.stringify(input.rev)} in ${input.repo}`);
    const full = text(resolved.stdout).trim();
    const c = commitSym(full);

    let scratch: string | undefined;
    let wt: string | undefined;
    try {
      scratch = await mkdtemp(join(tmpdir(), "guard-tests-"));
      wt = join(scratch, "checkout");
      const home = join(scratch, "home");
      const tmp = join(scratch, "tmp");
      await mkdir(home);
      await mkdir(tmp);
      const add = await git(input.repo, ["worktree", "add", "--detach", "--force", wt, full], signal);
      if (add.code !== 0) return fail("tests", `cannot make a clean checkout of ${full.slice(0, 12)}: ${text(add.stderr).trim().slice(0, 300)}`);

      const env: Record<string, string> = {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: home,
        TMPDIR: tmp,
        LANG: "C.UTF-8",
        CI: "1",
      };
      const run = await runProcess(input.command, { cwd: wt, env, timeoutMs: input.timeoutMs, signal });
      if (run.spawnError) return fail("tests", `cannot start the test command: ${run.spawnError}`);
      if (run.aborted) return fail("tests", "test run aborted", true);
      if (run.timedOut) return fail("tests", `test command timed out after ${input.timeoutMs} ms`, true);

      const all = new Uint8Array(run.stdout.length + run.stderr.length);
      all.set(run.stdout, 0);
      all.set(run.stderr, run.stdout.length);
      const hash = sha256(all);
      const rec = recorder("tests", input.now);
      const uri = `tests:${input.repo}@${full.slice(0, 12)}`;
      return {
        facts: [rec("tests_ran", [c], uri, hash), rec(run.code === 0 ? "tests_passed" : "tests_failed", [c], uri, hash)],
        errors: [],
      };
    } catch (e) {
      return fail("tests", message(e));
    } finally {
      if (wt) await git(input.repo, ["worktree", "remove", "--force", wt]).catch(() => undefined);
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
      await git(input.repo, ["worktree", "prune"]).catch(() => undefined);
    }
  },
};
