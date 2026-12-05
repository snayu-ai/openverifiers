/**
 * Differential tests against the Python reference (corpus from scripts/corpus.py).
 *
 * For every scenario: the TypeScript checker accepts Python's trace; programs and
 * traces round-trip byte for byte; every verdict and find() result is identical;
 * OVState bytes and hashes match. Then the TypeScript evaluator runs the program
 * itself: its trace must pass the TypeScript checker, derive exactly Python's
 * labelled model, and give the same verdicts (proof step ids aside, since step order
 * may differ). The traces it writes are checked by Python's checker afterwards
 * (`python scripts/corpus.py --check-ts`).
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  atomFromJson,
  type CheckedModel,
  checkJson,
  dumpTrace,
  type Json,
  find,
  loadTrace,
  programFromJson,
  programToJson,
  pyDumps,
  run,
  state,
  termToJson,
  verdict,
  verdictToJson,
} from "../src/index.ts";

const DIR = join(import.meta.dir, "..", "corpus");
const names = existsSync(DIR) ? readdirSync(DIR).sort() : [];

interface Row {
  q: unknown;
  ctx: "default" | "empty";
  v: Record<string, Json>;
}

function verdicts(m: CheckedModel, rows: Row[]) {
  return rows.map((r) => verdictToJson(verdict(m, atomFromJson(r.q), r.ctx === "empty" ? new Set() : undefined)));
}

function withoutStepIds(v: Record<string, unknown>) {
  const { proof, ...rest } = v;
  return { ...rest, proofEmpty: Array.isArray(proof) ? proof.length === 0 : undefined };
}

function modelLabels(m: CheckedModel): Map<string, string> {
  const out = new Map<string, string>();
  for (const a of m.atoms()) out.set(a.ident, m.label(a).key);
  return out;
}

test("the corpus exists (run `bun run corpus` first)", () => {
  expect(names.length).toBeGreaterThan(50);
});

describe.each(names)("%s", (name) => {
  const read = (f: string) => readFileSync(join(DIR, name, f), "utf8");
  const programText = read("program.json");
  const traceText = read("trace.jsonl");
  const expected = JSON.parse(read("verdicts.json")) as { verdicts: Row[]; finds: { pattern: unknown; results: { subst: Record<string, Json>; v: Record<string, Json> }[] }[] };

  test("reads and writes Python's program and trace byte for byte", () => {
    expect(pyDumps(programToJson(programFromJson(JSON.parse(programText))))).toBe(programText);
    expect(dumpTrace(loadTrace(traceText))).toBe(traceText);
  });

  test("accepts Python's trace and gives Python's verdicts", () => {
    const m = checkJson(programText, traceText);
    expect(verdicts(m, expected.verdicts)).toEqual(expected.verdicts.map((r) => r.v));
    const finds = expected.finds.map((f) => ({
      pattern: f.pattern,
      results: find(m, atomFromJson(f.pattern)).map(([s, v]) => ({
        subst: Object.fromEntries([...s].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, t]) => [k, termToJson(t)])),
        v: verdictToJson(v),
      })),
    }));
    expect(finds).toEqual(expected.finds);
  });

  test("OVState bytes and hash match Python's", () => {
    const text = read("state.json");
    const m = checkJson(programText, traceText);
    const b = state.body([...m.atoms()].filter((a) => m.label(a).envs.some((e) => e.size === 0)));
    const py = JSON.parse(text);
    expect(state.digest(b)).toBe(py.sha256);
    expect(state.loadAtoms(text)[0]).toBe(py.sha256);
  });

  test("its own evaluator derives Python's model, and its checker accepts it", () => {
    const r = run(programFromJson(JSON.parse(programText)));
    const py = checkJson(programText, traceText);
    expect(modelLabels(r.model)).toEqual(modelLabels(py));
    expect(r.model.complete).toEqual(py.complete);
    expect(verdicts(r.model, expected.verdicts).map(withoutStepIds)).toEqual(expected.verdicts.map((x) => withoutStepIds(x.v)));
    writeFileSync(join(DIR, name, "trace.ts.jsonl"), dumpTrace(r.trace));
  });
});

describe("tampered traces", () => {
  test.each(names)("%s: the checker accepts exactly the mutants Python accepts", (name) => {
    const programText = readFileSync(join(DIR, name, "program.json"), "utf8");
    const rows = readFileSync(join(DIR, name, "mutants.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { trace: string; accepted: boolean });
    const got = rows.map((r) => {
      try {
        checkJson(programText, r.trace);
        return true;
      } catch {
        return false;
      }
    });
    expect(got).toEqual(rows.map((r) => r.accepted));
  });
});
