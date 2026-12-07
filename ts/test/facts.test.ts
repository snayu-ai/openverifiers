import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toKernelFact } from "../src/facts/kernel.ts";
import type { AdapterResult, FactRecord } from "../src/facts/types.ts";
import { builtinAdapters, gitAdapter, githubAdapter, httpAdapter, jsonAdapter, junitAdapter, ledgerAdapter, sarifAdapter, stripeAdapter, testsAdapter } from "../src/facts/index.ts";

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

describe("ledger", () => {
  test("sums per kind from CSV (quotes, other orders ignored) and JSON", async () => {
    const fs = ok(await ledgerAdapter.collect({ file: join(FIX, "ledger-ok.csv"), order: "order_1042", now: NOW }), "ledger");
    expect(show(fs)).toEqual(["ledger_paid_cents(order_1042,60000)", "ledger_refunded_cents(order_1042,5500)", "store_credit_cents(order_1042,250)"]);
    expect(new Set(fs.map((f) => f.source.contentHash)).size).toBe(1);
    const j = ok(await ledgerAdapter.collect({ file: join(FIX, "ledger.json"), order: "order_5", now: NOW }), "ledger");
    expect(show(j)).toEqual(["ledger_paid_cents(order_5,1200)", "ledger_refunded_cents(order_5,200)", "store_credit_cents(order_5,0)"]);
  });
  test("the hash covers only the rows used", async () => {
    const a = ok(await ledgerAdapter.collect({ file: join(FIX, "ledger-ok.csv"), order: "order_1042", now: NOW }), "ledger");
    const p = join(scratch, "l2.csv");
    writeFileSync(p, "order,kind,amount_cents\norder_1042,paid,60000\nother,paid,5\norder_1042,refund,5000\norder_1042,store_credit,250\norder_1042,refund,500\n");
    const b = ok(await ledgerAdapter.collect({ file: p, order: "order_1042", now: NOW }), "ledger");
    expect(b[0]!.source.contentHash).toBe(a[0]!.source.contentHash);
  });
  test("bad amount in the order's rows, unknown order, missing columns, missing file", async () => {
    expect(bad(await ledgerAdapter.collect({ file: join(FIX, "ledger.csv"), order: "order_1042" })).facts).toEqual([]);
    bad(await ledgerAdapter.collect({ file: join(FIX, "ledger-ok.csv"), order: "nobody" }));
    const p = join(scratch, "l3.csv");
    writeFileSync(p, "a,b\n1,2\n");
    bad(await ledgerAdapter.collect({ file: p, order: "x" }));
    bad(await ledgerAdapter.collect({ file: join(FIX, "none.csv"), order: "x" }));
  });
});

describe("stripe", () => {
  const now = "2026-12-05T10:00:00Z";
  test("fixture charge", async () => {
    const fs = ok(await stripeAdapter.collect({ order: "order_1042", chargeId: "ch_123", fixture: join(FIX, "stripe-charge.json"), now: NOW }), "stripe");
    expect(show(fs)).toEqual(["paid_cents(order_1042,60000)", "stripe_refunded_cents(order_1042,5000)", "charge_age_days(order_1042,30)", "not dispute_open(order_1042)", "currency(order_1042,usd)"]);
    expect(fs[0]!.source.uri).toBe("stripe:charge/ch_123");
    void now;
  });
  test("age follows the injected clock; open dispute from a list", async () => {
    const fs = ok(await stripeAdapter.collect({ order: "order_7", fixture: join(FIX, "stripe-disputed.json"), now: NOW }), "stripe");
    expect(fs.find((f) => f.pred === "dispute_open")?.neg).toBeUndefined();
    const later = await stripeAdapter.collect({ order: "order_7", fixture: join(FIX, "stripe-disputed.json"), now: "2027-01-05T10:00:00.000Z" });
    expect(later.facts.find((f) => f.pred === "charge_age_days")?.args[1]).toBe(61);
  });
  test("live keys and odd keys are refused without any network call; no source; ambiguity", async () => {
    const live = bad(await stripeAdapter.collect({ order: "o", apiKey: "sk_live_abc123" }));
    expect(live.errors[0]!.message).toContain("live");
    expect(JSON.stringify(live)).not.toContain("abc123");
    bad(await stripeAdapter.collect({ order: "o", apiKey: "rk_live_abc" }));
    bad(await stripeAdapter.collect({ order: "o", apiKey: "pk_test_abc" }));
    bad(await stripeAdapter.collect({ order: "o" }));
    bad(await stripeAdapter.collect({ order: "o", fixture: join(FIX, "stripe-two.json") }));
    bad(await stripeAdapter.collect({ order: "other", fixture: join(FIX, "stripe-charge.json") }));
    bad(await stripeAdapter.collect({ order: "o", fixture: join(FIX, "nope.json") }));
  });
  test("apiKeyEnv: the key comes from the environment; live, missing and doubled keys are refused", async () => {
    const env = "OVB_TEST_STRIPE_KEY";
    const real = globalThis.fetch;
    const seen: string[] = [];
    const charge = await Bun.file(join(FIX, "stripe-charge.json")).text();
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      seen.push(String((init?.headers as Record<string, string>).Authorization));
      return new Response(charge, { status: 200 });
    }) as unknown as typeof fetch;
    try {
      process.env[env] = "sk_live_secret999";
      const live = bad(await stripeAdapter.collect({ order: "order_1042", chargeId: "ch_123", apiKeyEnv: env }));
      expect(live.errors[0]!.message).toContain("live");
      expect(JSON.stringify(live)).not.toContain("secret999");
      process.env[env] = "pk_test_abc";
      expect(bad(await stripeAdapter.collect({ order: "o", apiKeyEnv: env })).errors[0]!.message).toContain(env);
      delete process.env[env];
      expect(bad(await stripeAdapter.collect({ order: "o", apiKeyEnv: env })).errors[0]!.message).toContain("not set");
      bad(await stripeAdapter.collect({ order: "o", apiKeyEnv: "BAD NAME" }));
      bad(await stripeAdapter.collect({ order: "o", apiKey: "sk_test_abc", apiKeyEnv: env }));
      expect(seen).toEqual([]);
      process.env[env] = "sk_test_fromenv1";
      const fs = ok(await stripeAdapter.collect({ order: "order_1042", chargeId: "ch_123", apiKeyEnv: env, now: NOW }), "stripe");
      expect(fs.find((f) => f.pred === "paid_cents")?.args[1]).toBe(60000);
      expect(seen).toEqual(["Bearer sk_test_fromenv1"]);
      const direct = ok(await stripeAdapter.collect({ order: "order_1042", chargeId: "ch_123", apiKey: "sk_test_direct2", now: NOW }), "stripe");
      expect(direct.length).toBe(fs.length);
      expect(seen[1]).toBe("Bearer sk_test_direct2");
    } finally {
      globalThis.fetch = real;
      delete process.env[env];
    }
  });
});

describe("github", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  test("all checks passed (latest run per name wins)", async () => {
    const fs = ok(await githubAdapter.collect({ repo: "o/n", sha, fixture: join(FIX, "github-pass.json"), now: NOW }), "github");
    expect(show(fs)).toEqual(['ci_passed(c_0123456789ab,"build")', 'ci_passed(c_0123456789ab,"e2e")', 'ci_passed(c_0123456789ab,"lint")', "ci_all_passed(c_0123456789ab)"]);
  });
  test("pending and failed, no ci_all_passed", async () => {
    const fs = ok(await githubAdapter.collect({ repo: "o/n", sha, fixture: join(FIX, "github-mixed.json"), now: NOW }), "github");
    expect(show(fs)).toEqual(['ci_passed(c_0123456789ab,"build")', 'ci_pending(c_0123456789ab,"deploy")', 'ci_failed(c_0123456789ab,"lint")']);
  });
  test("truncated answer, bad inputs, missing fixture", async () => {
    bad(await githubAdapter.collect({ repo: "o/n", sha, fixture: join(FIX, "github-truncated.json") }));
    bad(await githubAdapter.collect({ repo: "o n; rm", sha, fixture: join(FIX, "github-pass.json") }));
    bad(await githubAdapter.collect({ repo: "o/n", sha: "abc", fixture: join(FIX, "github-pass.json") }));
    bad(await githubAdapter.collect({ repo: "o/n", sha, fixture: join(FIX, "nope.json") }));
  });
});

describe("sarif", () => {
  const commit = "abcdef012345abcdef";
  test("findings, default level, rule default level, clean runs", async () => {
    const fs = ok(await sarifAdapter.collect({ file: join(FIX, "sarif.json"), commit, now: NOW }), "sarif");
    expect(show(fs)).toEqual([
      'finding(c_abcdef012345,"semi","src/a.js",12,warning)',
      'finding(c_abcdef012345,"no-eval","src/b.js",3,error)',
      'finding(c_abcdef012345,"x","(unknown)",0,note)',
      "sarif_clean(c_abcdef012345,cleantool)",
      "sarif_clean(c_abcdef012345,empty)",
    ]);
  });
  test("not SARIF 2.1.0, missing file, bad commit", async () => {
    bad(await sarifAdapter.collect({ file: join(FIX, "sarif-bad.json"), commit }));
    bad(await sarifAdapter.collect({ file: join(FIX, "nope.json"), commit }));
    bad(await sarifAdapter.collect({ file: join(FIX, "sarif.json"), commit: "zz" }));
  });
});

describe("http", () => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const p = new URL(req.url).pathname;
      if (p === "/ok") return new Response("<h1>Welcome</h1> build 42");
      if (p === "/moved") return Response.redirect("/ok", 302);
      if (p === "/slow") return new Promise((r) => setTimeout(() => r(new Response("late")), 3000));
      return new Response("missing", { status: 404 });
    },
  });
  afterAll(() => server.stop(true));
  const base = `http://127.0.0.1:${server.port}`;
  test("200 with markers", async () => {
    const fs = ok(await httpAdapter.collect({ url: `${base}/ok`, contains: ["Welcome", "build 42", "absent"], timeoutMs: 2000, now: NOW }), "http");
    expect(show(fs)).toEqual([`page_status("${base}/ok",200)`, `page_ok("${base}/ok")`, `page_contains("${base}/ok","Welcome")`, `page_contains("${base}/ok","build 42")`]);
  });
  test("404 and redirect are reported, not ok", async () => {
    const nf = ok(await httpAdapter.collect({ url: `${base}/gone`, timeoutMs: 2000, now: NOW }), "http");
    expect(show(nf)).toEqual([`page_status("${base}/gone",404)`]);
    const mv = ok(await httpAdapter.collect({ url: `${base}/moved`, timeoutMs: 2000, now: NOW }), "http");
    expect(show(mv)).toEqual([`page_status("${base}/moved",302)`]);
  });
  test("timeout, refused connection and bad input are retriable or rejected errors", async () => {
    const t = bad(await httpAdapter.collect({ url: `${base}/slow`, timeoutMs: 150 }));
    expect(t.errors[0]!.retriable).toBe(true);
    expect(t.facts).toEqual([]);
    const dead = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
    const deadUrl = `http://127.0.0.1:${dead.port}/`;
    dead.stop(true);
    expect(bad(await httpAdapter.collect({ url: deadUrl, timeoutMs: 1000 })).errors[0]!.retriable).toBe(true);
    bad(await httpAdapter.collect({ url: "file:///etc/passwd", timeoutMs: 1000 }));
    bad(await httpAdapter.collect({ url: "nonsense", timeoutMs: 1000 }));
  });
});

describe("json", () => {
  const file = join(FIX, "data.json");
  test("root pointers, literals, forEach, escapes, typed args", async () => {
    const fs = ok(
      await jsonAdapter.collect({
        file,
        now: NOW,
        mapping: [
          { pred: "deploy_approved", args: ["/deploy/id", "/deploy/approved_by"] },
          { pred: "replicas", args: [{ literal: "prod" }, "/deploy/replicas"] },
          { pred: "load", args: ["/deploy/load"] },
          { pred: "stock", args: ["/items/0/sku", { pointer: "/items/0/name" }, { literal: { str: "unit" } }] },
          { pred: "qty", forEach: "/items", args: ["/sku", "/qty"] },
          { pred: "escaped", args: ["/a~1b/m~0n"] },
          { pred: "label", args: [{ pointer: "/env", as: "str" }] },
          { pred: "not_deployed", args: ["/deploy/id"], neg: true },
        ],
      }),
      "json",
    );
    expect(show(fs)).toEqual([
      "deploy_approved(d-1,maria)",
      "replicas(prod,3)",
      "load(0.75)",
      'stock(A1,"Blue widget","unit")',
      "qty(A1,2)",
      "qty(B2,5)",
      'qty(C3,"n/a")',
      "escaped(7)",
      'label("prod")',
      "not not_deployed(d-1)",
    ]);
  });
  test("a bad element is skipped and reported; bad pointers, bad mapping, bad file", async () => {
    const r = await jsonAdapter.collect({ file, now: NOW, mapping: [{ pred: "qty", forEach: "/items", args: ["/sku", "/qty"] }] });
    expect(r.facts.map((f) => f.args[0])).toEqual(["A1", "B2", "C3"]);
    const r2 = await jsonAdapter.collect({ file, now: NOW, mapping: [{ pred: "q", forEach: "/items", args: ["/sku", { pointer: "/qty", as: "int" }] }] });
    expect(r2.facts).toHaveLength(2);
    expect(r2.errors).toHaveLength(1);
    bad(await jsonAdapter.collect({ file, mapping: [{ pred: "p", args: ["/missing"] }] }));
    bad(await jsonAdapter.collect({ file, mapping: [{ pred: "p", args: ["no-slash"] }] }));
    bad(await jsonAdapter.collect({ file, mapping: [{ pred: "bad pred", args: [] }] }));
    bad(await jsonAdapter.collect({ file, mapping: [{ pred: "p", args: ["/deploy"] }] }));
    bad(await jsonAdapter.collect({ file, mapping: [{ pred: "p", forEach: "/env", args: [] }] }));
    bad(await jsonAdapter.collect({ file: join(FIX, "nope.json"), mapping: [{ pred: "p", args: [] }] }));
    const notJson = join(scratch, "x.json");
    writeFileSync(notJson, "{oops");
    bad(await jsonAdapter.collect({ file: notJson, mapping: [{ pred: "p", args: [] }] }));
  });
});

describe("registry", () => {
  test("builtinAdapters is keyed by adapter name", () => {
    expect(Object.keys(builtinAdapters).sort()).toEqual(["git", "github", "http", "json", "junit", "ledger", "sarif", "stripe", "tests"]);
    for (const [k, a] of Object.entries(builtinAdapters)) {
      expect(a.name).toBe(k);
      expect(a.version).toBe("0.1.0");
    }
  });
});
