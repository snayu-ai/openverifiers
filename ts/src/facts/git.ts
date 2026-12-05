/**
 * git adapter: facts about a commit in a local repository.
 *
 * Emits commit(c) for `rev`, head(r_<repo dir name>, c) for the commit HEAD points at, changed_file(c, {str path}) for the files the
 * commit changed against its first parent, and the state of the working tree as dirty(c) or the
 * stated negative `not dirty(c)`. The working tree is only judged when `rev` is the commit that
 * HEAD points at; otherwise nothing is said about dirtiness.
 */

import { basename } from "node:path";
import { sha256 } from "./kernel.ts";
import type { Adapter, AdapterResult } from "./types.ts";
import { ADAPTER_VERSION, commitSym, fail, gitEnv, message, recorder, runProcess, symbolize, text, type NowInput } from "./util.ts";

export interface GitInput {
  repo: string;
  rev?: string;
  now?: NowInput;
}

async function git(repo: string, args: string[], signal?: AbortSignal) {
  return runProcess(["git", "-C", repo, "-c", "core.hooksPath=/dev/null", ...args], { env: gitEnv(), timeoutMs: 30_000, signal });
}

export const gitAdapter: Adapter<GitInput> = {
  name: "git",
  version: ADAPTER_VERSION,
  async collect(input, signal): Promise<AdapterResult> {
    if (!input || typeof input.repo !== "string" || !input.repo) return fail("git", "input.repo must be a non-empty string");
    const rev = input.rev ?? "HEAD";
    if (typeof rev !== "string" || !rev || rev.startsWith("-") || /[\0\n]/.test(rev)) return fail("git", "input.rev must be a revision name that does not start with '-'");
    try {
      const top = await git(input.repo, ["rev-parse", "--show-toplevel"], signal);
      if (top.spawnError) return fail("git", `cannot run git: ${top.spawnError}`);
      if (top.code !== 0) return fail("git", `not a git repository: ${input.repo}`);
      const root = text(top.stdout).trim();
      const res = await git(input.repo, ["rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`], signal);
      if (res.code !== 0) return fail("git", `cannot resolve revision ${JSON.stringify(rev)} in ${input.repo}`);
      const full = text(res.stdout).trim();
      const c = commitSym(full);
      const head = await git(input.repo, ["rev-parse", "--verify", "HEAD^{commit}"], signal);
      const headFull = head.code === 0 ? text(head.stdout).trim() : "";
      const diff = await git(input.repo, ["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "--root", "--no-renames", full], signal);
      if (diff.code !== 0) return fail("git", `cannot list changed files of ${full.slice(0, 12)}`);
      const files = text(diff.stdout).split("\0").filter(Boolean).sort();
      let dirty: boolean | undefined;
      if (headFull === full) {
        const st = await git(input.repo, ["status", "--porcelain", "-z", "--untracked-files=normal"], signal);
        if (st.code !== 0) return fail("git", "cannot read the working tree status");
        dirty = st.stdout.length > 0;
      }
      const rec = recorder("git", input.now);
      const uri = `git:${root}@${full.slice(0, 12)}`;
      const raw = sha256(`${full}\n${files.join("\n")}\n${dirty === undefined ? "" : dirty ? "dirty" : "clean"}`);
      const facts = [
        rec("commit", [c], uri, raw),
        ...(headFull ? [rec("head", [symbolize(basename(root), "r_"), commitSym(headFull)], uri, raw)] : []),
        ...files.map((f) => rec("changed_file", [c, { str: f }], uri, raw)),
      ];
      if (dirty !== undefined) facts.push(rec("dirty", [c], uri, raw, !dirty));
      return { facts, errors: [] };
    } catch (e) {
      return fail("git", message(e));
    }
  },
};
