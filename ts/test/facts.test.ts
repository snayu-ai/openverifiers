import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toKernelFact } from "../src/facts/kernel.ts";
import type { AdapterResult, FactRecord } from "../src/facts/types.ts";
import { builtinAdapters, gitAdapter, junitAdapter, testsAdapter } from "../src/facts/index.ts";

const FIX = join(import.meta.dir, "fixtures", "facts");
const NOW = "2026-12-05T10:00:00.000Z";
const scratch = mkdtempSync(join(tmpdir(), "facts-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Every record must convert to a kernel fact, carry version 0.1.0 and the injected clock. */
function ok(r: AdapterResult, adapter: string): FactRecord[] {
  expect(r.errors).toEqual([]);
  for (const f of r.facts) {
    expect(() => toKernelFact(f)).not.toThrow();
    expect(f.source.adapter).toBe(adapter);
    expect(f.source.version).toBe("0.1.0");
    expect(f.source.fetchedAt).toBe(NOW);
    expect(f.source.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
  }
  return r.facts;
}
const show = (fs: FactRecord[]) => fs.map((f) => `${f.neg ? "not " : ""}${f.pred}(${f.args.map((a) => (typeof a === "object" ? ("str" in a ? JSON.stringify(a.str) : a.num) : a)).join(",")})`);
const bad = (r: AdapterResult) => {
  expect(r.errors.length).toBeGreaterThan(0);
  return r;
};

async function sh(cwd: string, ...cmd: string[]) {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  const out = await new Response(p.stdout).text();
  if ((await p.exited) !== 0) throw new Error(`${cmd.join(" ")}: ${await new Response(p.stderr).text()}`);
  return out.trim();
}

/** A tiny repo: commit 1 has a passing "test", commit 2 a failing one. */
async function makeRepo() {
  const dir = join(scratch, `repo-${Math.random().toString(36).slice(2)}`, "my-repo");
  await Bun.write(join(dir, "value.txt"), "ok\n");
  await Bun.write(join(dir, "check.js"), `import { readFileSync } from "node:fs"; process.exit(readFileSync("value.txt", "utf8").trim() === "ok" ? 0 : 1);\n`);
  await sh(dir, "git", "init", "-q", "-b", "main");
  await sh(dir, "git", "add", "-A");
  await sh(dir, "git", "commit", "-q", "-m", "good");
  const good = await sh(dir, "git", "rev-parse", "HEAD");
  await Bun.write(join(dir, "value.txt"), "broken\n");
  await sh(dir, "git", "commit", "-q", "-am", "bad");
  const badc = await sh(dir, "git", "rev-parse", "HEAD");
  return { dir, good, bad: badc };
}
const c12 = (sha: string) => `c_${sha.slice(0, 12)}`;

describe("git", () => {
  test("commit, head, changed files, clean tree", async () => {
    const r = await makeRepo();
    const fs = ok(await gitAdapter.collect({ repo: r.dir, now: NOW }), "git");
    expect(show(fs)).toEqual([`commit(${c12(r.bad)})`, `head(r_my_repo,${c12(r.bad)})`, `changed_file(${c12(r.bad)},"value.txt")`, `not dirty(${c12(r.bad)})`]);
    const old = ok(await gitAdapter.collect({ repo: r.dir, rev: r.good, now: NOW }), "git");
    expect(show(old)).toEqual([`commit(${c12(r.good)})`, `head(r_my_repo,${c12(r.bad)})`, `changed_file(${c12(r.good)},"check.js")`, `changed_file(${c12(r.good)},"value.txt")`]);
  });
  test("dirty working tree", async () => {
    const r = await makeRepo();
    await Bun.write(join(r.dir, "value.txt"), "edited\n");
    const fs = ok(await gitAdapter.collect({ repo: r.dir, now: NOW }), "git");
    expect(fs.find((f) => f.pred === "dirty")?.neg).toBeUndefined();
  });
  test("failures become errors", async () => {
    const r = await makeRepo();
    bad(await gitAdapter.collect({ repo: scratch, now: NOW }));
    bad(await gitAdapter.collect({ repo: r.dir, rev: "nope", now: NOW }));
    bad(await gitAdapter.collect({ repo: r.dir, rev: "--output=/tmp/x", now: NOW }));
    bad(await gitAdapter.collect({ repo: "" } as never));
  });
});

describe("tests", () => {
  const cmd = [process.execPath, "check.js"];
  test("clean checkout of each commit; uncommitted edits do not change the result", async () => {
    const r = await makeRepo();
    // The tree is at the failing commit; make an uncommitted edit that would pass.
    await Bun.write(join(r.dir, "value.txt"), "ok\n");
    const good = ok(await testsAdapter.collect({ repo: r.dir, rev: r.good, command: cmd, timeoutMs: 20000, now: NOW }), "tests");
    expect(show(good)).toEqual([`tests_ran(${c12(r.good)})`, `tests_passed(${c12(r.good)})`]);
    const badr = ok(await testsAdapter.collect({ repo: r.dir, rev: r.bad, command: cmd, timeoutMs: 20000, now: NOW }), "tests");
    expect(show(badr)).toEqual([`tests_ran(${c12(r.bad)})`, `tests_failed(${c12(r.bad)})`]);
    // The reverse: working tree broken, good commit still passes.
    await Bun.write(join(r.dir, "value.txt"), "garbage\n");
    const again = ok(await testsAdapter.collect({ repo: r.dir, rev: r.good, command: cmd, timeoutMs: 20000, now: NOW }), "tests");
    expect(again.map((f) => f.pred)).toEqual(["tests_ran", "tests_passed"]);
    // The temporary checkout is removed.
    expect((await sh(r.dir, "git", "worktree", "list")).split("\n")).toHaveLength(1);
  });
  test("timeout gives an error, no pass fact, and cleans up", async () => {
    const r = await makeRepo();
    const res = bad(await testsAdapter.collect({ repo: r.dir, rev: r.good, command: [process.execPath, "-e", "setTimeout(()=>{}, 30000)"], timeoutMs: 300, now: NOW }));
    expect(res.facts).toEqual([]);
    expect((await sh(r.dir, "git", "worktree", "list")).split("\n")).toHaveLength(1);
  });
  test("bad input, unknown rev, missing program", async () => {
    const r = await makeRepo();
    bad(await testsAdapter.collect({ repo: r.dir, rev: r.good, command: [], timeoutMs: 1000 }));
    bad(await testsAdapter.collect({ repo: r.dir, rev: r.good, command: cmd, timeoutMs: 0 }));
    bad(await testsAdapter.collect({ repo: r.dir, rev: "deadbeef", command: cmd, timeoutMs: 1000 }));
    const res = bad(await testsAdapter.collect({ repo: r.dir, rev: r.good, command: ["no-such-program-xyz"], timeoutMs: 5000 }));
    expect(res.facts).toEqual([]);
    expect((await sh(r.dir, "git", "worktree", "list")).split("\n")).toHaveLength(1);
  });
});

describe("junit", () => {
  const commit = "a1b2c3d4e5f6a7b8";
  test("passing report, entities, skipped, CDATA and comments", async () => {
    const fs = ok(await junitAdapter.collect({ file: join(FIX, "junit-pass.xml"), commit, now: NOW }), "junit");
    expect(show(fs)).toEqual(["tests_ran(c_a1b2c3d4e5f6)", "tests_passed(c_a1b2c3d4e5f6)"]);
  });
  test("failures and errors", async () => {
    const fs = ok(await junitAdapter.collect({ file: join(FIX, "junit-fail.xml"), commit, now: NOW }), "junit");
    expect(show(fs)).toEqual(["tests_ran(c_a1b2c3d4e5f6)", 'test_case_failed(c_a1b2c3d4e5f6,"m.B.bad <1>")', 'test_case_failed(c_a1b2c3d4e5f6,"m.B.boom")']);
  });
  test("empty, non-JUnit, missing file, bad commit", async () => {
    expect(ok(await junitAdapter.collect({ file: join(FIX, "junit-empty.xml"), commit, now: NOW }), "junit")).toEqual([]);
    bad(await junitAdapter.collect({ file: join(FIX, "junit-bad.xml"), commit }));
    bad(await junitAdapter.collect({ file: join(FIX, "nope.xml"), commit }));
    bad(await junitAdapter.collect({ file: join(FIX, "junit-pass.xml"), commit: "xyz" }));
  });
  test("suite attributes that claim failures with no failing case", async () => {
    const p = join(scratch, "claim.xml");
    writeFileSync(p, `<testsuite name="s" failures="2"><testcase name="x"/></testsuite>`);
    const fs = ok(await junitAdapter.collect({ file: p, commit, now: NOW }), "junit");
    expect(show(fs)).toContain('test_case_failed(c_a1b2c3d4e5f6,"s (suite reports 2 failures)")');
    expect(fs.some((f) => f.pred === "tests_passed")).toBe(false);
  });
});
