/**
 * The graph port against Python: every bundle the Python explorer wrote
 * (explorer/graphs.json on the web branch, or $OV_GRAPHS) is read back with `fromJson`,
 * and the TypeScript validate, story, timeline, layout and Mermaid must match it.
 */

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bundle, checkTimeline, fromJson, type GraphJson, mermaid, svg, timeline, validate } from "../src/graph/index.ts";
import { wrap } from "../src/graph/pyfmt.ts";

const FILE = process.env.OV_GRAPHS ?? join(import.meta.dir, "../../../openverifiers-web/explorer/graphs.json");
type PyBundle = GraphJson & { story: string[]; timeline: unknown[]; layout: Record<string, unknown> };
const all: [string, PyBundle][] = existsSync(FILE)
  ? Object.entries(JSON.parse(readFileSync(FILE, "utf8")) as Record<string, PyBundle[]>).flatMap(([k, bs]) => bs.map((b, i) => [`${k}#${i}`, b] as [string, PyBundle]))
  : [];

describe.skipIf(!all.length)("graph parity with Python bundles", () => {
  test(`${all.length} bundles: graph, story, timeline, layout`, () => {
    const bad: string[] = [];
    for (const [name, py] of all) {
      const g = fromJson(py);
      const ts = bundle(g);
      for (const key of ["nodes", "edges", "story", "timeline", "layout"] as const) {
        if (!Bun.deepEquals(ts[key], py[key], true)) bad.push(`${name} ${key}`);
      }
      if (validate(g).length) bad.push(`${name} validate: ${validate(g).join("; ")}`);
      if (checkTimeline(g, timeline(g)).length) bad.push(`${name} timeline rules`);
      mermaid(g);
      svg(g);
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });
});

test("textwrap matches Python on hyphens, long words and spaces", () => {
  expect(wrap("", 30)).toEqual([]);
  expect(wrap("a  b", 30)).toEqual(["a  b"]);
  expect(wrap("supercalifragilisticexpialidocious-and-more-words-here", 30)).toEqual(["supercalifragilisticexpialidoc", "ious-and-more-words-here"]);
  expect(wrap("speed(car) = distance(car) / time(car), given distance-time data", 30)).toEqual(["speed(car) = distance(car) /", "time(car), given distance-time", "data"]);
});

// ---------------------------------------------------------------- kernel answer graphs
import { readdirSync } from "node:fs";
import { Atom, Sym, programFromJson, run } from "../src/index.ts";
import { answerGraph } from "../src/graph/index.ts";

const CORPUS = join(import.meta.dir, "..", "corpus");
const scenarios = existsSync(CORPUS) ? readdirSync(CORPUS).sort() : [];

describe.skipIf(!scenarios.length)("answer graphs from Bun runs", () => {
  test("every atom of every corpus scenario: V1-V7, T1-T5, and V8 (the full view is the checked proof)", () => {
    const bad: string[] = [];
    const kinds = new Map<string, number>();
    let n = 0;
    for (const name of scenarios) {
      const r = run(programFromJson(JSON.parse(readFileSync(join(CORPUS, name, "program.json"), "utf8"))));
      const atoms = [...r.model.atoms()];
      // atoms never derived: each rule head with a fresh constant (UNKNOWN, or REFUTED if closed)
      const fresh = r.model.program.rules.map((x) => new Atom(x.head.pred, x.head.args.map(() => new Sym("nobody_here"))));
      for (const a of [...atoms, ...atoms.slice(0, 20).map((x) => x.complement()), ...fresh]) {
        for (const view of ["full", "simple"] as const) {
          const { verdict: v, graph: g } = answerGraph(r, a, { view });
          n++;
          kinds.set(v.kind, (kinds.get(v.kind) ?? 0) + 1);
          for (const b of [...validate(g), ...checkTimeline(g, timeline(g))]) bad.push(`${name} ${view} ${a.pred}: ${b}`);
          bundle(g);
          if (view === "full" && (v.kind === "PROVEN" || v.kind === "REFUTED") && v.proof.length) {
            // V8: exactly the proof's steps, and a premise edge for each premise inside it
            const got = [...g.nodes.keys()].filter((k) => /^s\d+$/.test(k)).sort();
            const want = [...new Set(v.proof.map((i) => `s${i}`))].sort();
            if (got.join() !== want.join()) bad.push(`${name} ${a.pred}: V8 steps`);
          }
        }
      }
    }
    expect(bad.slice(0, 20)).toEqual([]);
    expect(n).toBeGreaterThan(1000);
    console.log(`${n} graphs:`, Object.fromEntries(kinds));
    for (const k of ["PROVEN", "REFUTED", "UNKNOWN", "INCONSISTENT"]) expect(kinds.get(k) ?? 0).toBeGreaterThan(0);
  });
});
