/**
 * "Done means done", with the library embedded: a task counts as done only when
 * its evidence is in, and the answer says what is missing when it is not.
 *
 *     bun examples/todo.ts
 *
 * Facts would come from adapters (a test runner, git, a deploy log). Here they are
 * written by hand. `done` is closed-world: no evidence means REFUTED, not a guess.
 */

import { Atom, Pos, Program, run, Sym, Var, verdict } from "../src/index.ts";

const sym = (s: string) => new Sym(s);
const T = new Var("T");
const fact = (id: string, pred: string, ...args: string[]) => ({ id, atom: new Atom(pred, args.map(sym)), origin: `fact:${id}`, span: null });

const program = new Program(
  [{ pred: "done", closed: true }],
  [
    fact("t1", "task", "add_login"),
    fact("t2", "task", "fix_checkout"),
    fact("e1", "tests_passed", "add_login"),
    fact("e2", "merged", "add_login"),
    fact("e3", "tests_passed", "fix_checkout"), // tests pass, but nothing was merged
  ],
  [
    {
      id: "done_rule",
      head: new Atom("done", [T]),
      body: [Pos(new Atom("task", [T])), Pos(new Atom("tests_passed", [T])), Pos(new Atom("merged", [T]))],
      span: null,
    },
  ],
);

const t0 = performance.now();
const r = run(program); // evaluate, then the independent checker re-verifies the trace
const ms = (performance.now() - t0).toFixed(2);

for (const task of ["add_login", "fix_checkout"]) {
  const v = verdict(r.model, new Atom("done", [sym(task)]));
  console.log(`${task}: ${v.kind}`);
  if (v.kind === "PROVEN") console.log(`  rests on facts: ${v.proof.map((i) => r.model.steps[i]!.ruleId).filter((id) => !id.endsWith("_rule")).join(", ")}`);
}
const missing = verdict(r.model, new Atom("merged", [sym("fix_checkout")]));
console.log(`merged(fix_checkout): ${missing.kind}${missing.kind === "UNKNOWN" ? ` (${missing.reason})` : ""}`);
console.log(`checked ${r.model.steps.length} steps in ${ms} ms`);
