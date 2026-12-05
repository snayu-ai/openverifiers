/** Edge cases the corpus does not reach. Expected values were taken from CPython 3. */

import { expect, test } from "bun:test";
import {
  Atom,
  checkJson,
  cmpStr,
  dumpTrace,
  evaluate,
  Frac,
  Naf,
  NotStratifiable,
  Num,
  Pos,
  Program,
  loadTrace,
  programFromJson,
  programToJson,
  pyDumps,
  run,
  Sym,
  termFromJson,
  Var,
  verdict,
} from "../src/index.ts";
import { applyOp } from "../src/builtins.ts";
import { programText } from "../src/canon.ts";
import { stepText, stepToJson } from "../src/trace.ts";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

test("strings are written as Python's json.dumps writes them", () => {
  const cases = ["é", "\x7f", " ", "😀", 'a"b\\c\n\t', "\x01"];
  expect(cases.map((s) => pyDumps(s))).toEqual(['"\\u00e9"', '"\\u007f"', '"\\u2028"', '"\\ud83d\\ude00"', '"a\\"b\\\\c\\n\\t"', '"\\u0001"']);
});

test("strings sort by code point, as in Python", () => {
  expect(["￿", "😀", "z", "é"].sort(cmpStr)).toEqual(["z", "é", "￿", "😀"]);
});

test("only canonical rationals are read", () => {
  for (const s of ["0/5", "-0", "03", "+3", "4/2", "1.5", "1/-3", "2/4", "1/0", 3]) expect(() => Frac.parse(s)).toThrow();
  expect(Frac.parse("-1/3").toString()).toBe("-1/3");
  expect(Frac.parse("1/2").toString()).toBe("1/2");
  expect(() => termFromJson(["num", "1", [["m", "1"], ["kg", "1"]]])).toThrow(); // dims out of order
  expect(() => termFromJson(["num", "1", [["m", "0"]]])).toThrow(); // zero exponent
});

test("division by zero and 0 to a negative power have no value", () => {
  const n = (x: number, d = 1) => new Num(Frac.of(BigInt(x), BigInt(d)));
  expect(applyOp("/", [n(1), n(0)])).toBeNull();
  expect(applyOp("^", [n(0), n(-1)])).toBeNull();
  expect(applyOp("^", [n(2), n(1, 2)])).toBeNull();
  expect((applyOp("^", [n(2), n(-2)]) as Num).value.toString()).toBe("1/4");
});

test("a cycle through closed-world negation is refused", () => {
  const p = new Atom("p", [new Var("X")]);
  const q = new Atom("q", [new Var("X")]);
  const prog = new Program(
    [{ pred: "p", closed: true }, { pred: "q", closed: true }],
    [{ id: "f", atom: new Atom("d", [new Sym("a")]), origin: "fact:f", span: null }],
    [
      { id: "r1", head: p, body: [Pos(new Atom("d", [new Var("X")])), Naf(q)], span: null },
      { id: "r2", head: q, body: [Pos(new Atom("d", [new Var("X")])), Naf(p)], span: null },
    ],
  );
  expect(() => evaluate(prog)).toThrow(NotStratifiable);
});

test("assumptions: proven under one, refuted by closed world without it", () => {
  const prog = new Program(
    [{ pred: "ok", closed: true }],
    [{ id: "a", atom: new Atom("ready", [new Sym("x")]), origin: "assume:tests_pass", span: null }],
    [{ id: "r", head: new Atom("ok", [new Var("X")]), body: [Pos(new Atom("ready", [new Var("X")]))], span: null }],
  );
  const r = run(prog);
  const q = new Atom("ok", [new Sym("x")]);
  expect(verdict(r.model, q).kind).toBe("PROVEN");
  expect(verdict(r.model, q, new Set()).kind).toBe("REFUTED");
  // The model survives a round trip through the trust boundary unchanged.
  expect(checkJson(pyDumps(programToJson(prog)), dumpTrace(r.trace)).steps.length).toBe(r.model.steps.length);
});

test("direct writers give the same bytes as the generic Python-compatible writer", () => {
  const dir = join(import.meta.dir, "..", "corpus");
  for (const n of readdirSync(dir)) {
    const prog = programFromJson(JSON.parse(readFileSync(join(dir, n, "program.json"), "utf8")));
    expect(programText(prog)).toBe(pyDumps(programToJson(prog)));
    for (const s of loadTrace(readFileSync(join(dir, n, "trace.jsonl"), "utf8")).steps) expect(stepText(s)).toBe(pyDumps(stepToJson(s)));
  }
});
