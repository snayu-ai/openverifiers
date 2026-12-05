/**
 * junit adapter: facts from a JUnit XML report for one commit.
 *
 * Reads <testsuites>, <testsuite> and <testcase> (any nesting). A testcase fails when it has a
 * <failure> or <error> child; <skipped> cases count as tests that ran. A leaf <testsuite> whose
 * failures/errors attributes say more than its testcases show adds one synthetic failure named
 * "<suite> (suite reports N failures)". Emits tests_ran(c) when there is at least one testcase,
 * test_case_failed(c, {str name}) per failed case, and tests_passed(c) only when there is at least
 * one testcase and nothing failed. The XML is parsed without a library and never executed; a
 * file that is not a JUnit report is an error.
 */

import { sha256 } from "./kernel.ts";
import type { Adapter, AdapterResult } from "./types.ts";
import { ADAPTER_VERSION, absPath, commitSym, fail, message, readBytes, recorder, text, type NowInput } from "./util.ts";

export interface JunitInput {
  file: string;
  commit: string;
  now?: NowInput;
}

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|quot|apos);/g, (m, e: string) => {
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "amp") return "&";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    const n = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

interface Tag {
  close: boolean;
  self: boolean;
  name: string;
  attrs: Record<string, string>;
}

const TAG = /<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
const ATTR = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function tokenize(xml: string): Tag[] {
  const clean = xml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "");
  const tags: Tag[] = [];
  for (const m of clean.matchAll(TAG)) {
    const attrs: Record<string, string> = {};
    for (const a of (m[3] ?? "").matchAll(ATTR)) attrs[a[1]!] = decodeEntities(a[2] ?? a[3] ?? "");
    tags.push({ close: m[1] === "/", self: m[4] === "/", name: m[2]!.toLowerCase(), attrs });
  }
  return tags;
}

interface Suite {
  name: string;
  failures: number;
  errors: number;
  hasChildSuite: boolean;
  caseFailures: number;
}

export interface JunitSummary {
  total: number;
  skipped: number;
  failed: string[];
}

export function parseJunit(xml: string): JunitSummary {
  const tags = tokenize(xml);
  const rootTag = tags.find((t) => !t.close);
  if (!rootTag || (rootTag.name !== "testsuites" && rootTag.name !== "testsuite")) throw new Error("not a JUnit report: the root element must be <testsuites> or <testsuite>");
  let total = 0;
  let skipped = 0;
  const failed: string[] = [];
  const suites: Suite[] = [];
  let current: { name: string; failed: boolean; skipped: boolean } | undefined;
  const finishCase = () => {
    if (!current) return;
    total++;
    if (current.skipped && !current.failed) skipped++;
    if (current.failed) {
      failed.push(current.name);
      const s = suites[suites.length - 1];
      if (s) s.caseFailures++;
    }
    current = undefined;
  };
  const num = (v: string | undefined) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : 0;
  };
  const closed: Suite[] = [];
  for (const t of tags) {
    if (t.name === "testsuite") {
      if (t.close) {
        const s = suites.pop();
        if (s) closed.push(s);
      } else {
        const parent = suites[suites.length - 1];
        if (parent) parent.hasChildSuite = true;
        const s: Suite = { name: t.attrs.name ?? "", failures: num(t.attrs.failures), errors: num(t.attrs.errors), hasChildSuite: false, caseFailures: 0 };
        if (t.self) closed.push(s);
        else suites.push(s);
      }
    } else if (t.name === "testcase") {
      if (t.close) {
        finishCase();
      } else {
        finishCase();
        const base = t.attrs.name ?? "";
        const cls = t.attrs.classname ?? "";
        const name = cls && !base.startsWith(`${cls}.`) ? `${cls}.${base}` : base || "unnamed";
        current = { name, failed: false, skipped: false };
        if (t.self) finishCase();
      }
    } else if (current && !t.close && (t.name === "failure" || t.name === "error")) {
      current.failed = true;
    } else if (current && !t.close && t.name === "skipped") {
      current.skipped = true;
    }
  }
  finishCase();
  for (const s of closed) {
    if (s.hasChildSuite) continue;
    const claimed = s.failures + s.errors;
    if (claimed > s.caseFailures) failed.push(`${s.name || "suite"} (suite reports ${claimed} failures)`);
  }
  return { total, skipped, failed };
}

export const junitAdapter: Adapter<JunitInput> = {
  name: "junit",
  version: ADAPTER_VERSION,
  async collect(input): Promise<AdapterResult> {
    if (!input || typeof input.file !== "string" || !input.file) return fail("junit", "input.file must be a non-empty string");
    let c: string;
    try {
      c = commitSym(input.commit);
    } catch (e) {
      return fail("junit", message(e));
    }
    const read = await readBytes(input.file);
    if ("error" in read) return fail("junit", read.error);
    try {
      const sum = parseJunit(text(read.bytes));
      const rec = recorder("junit", input.now);
      const hash = sha256(read.bytes);
      const uri = `file:${absPath(input.file)}`;
      const facts = [];
      if (sum.total > 0) facts.push(rec("tests_ran", [c], uri, hash));
      for (const name of sum.failed) facts.push(rec("test_case_failed", [c, { str: name }], uri, hash));
      if (sum.total > 0 && sum.failed.length === 0) facts.push(rec("tests_passed", [c], uri, hash));
      return { facts, errors: [] };
    } catch (e) {
      return fail("junit", message(e));
    }
  },
};
