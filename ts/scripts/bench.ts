/** Time evaluate + check (through the JSON boundary) and check alone, over the corpus. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkJson, programFromJson, run } from "../src/index.ts";

const DIR = join(import.meta.dir, "..", "corpus");
const cases = readdirSync(DIR).sort().map((n) => ({ p: readFileSync(join(DIR, n, "program.json"), "utf8"), t: readFileSync(join(DIR, n, "trace.jsonl"), "utf8") }));
const reps = Number(process.argv[2] ?? 20);
const time = (f: () => void) => {
  f(); // warm up
  const t0 = performance.now();
  for (let i = 0; i < reps; i++) f();
  return (performance.now() - t0) / reps;
};
const runAll = time(() => cases.forEach((c) => run(programFromJson(JSON.parse(c.p)))));
const checkAll = time(() => cases.forEach((c) => checkJson(c.p, c.t)));
console.log(JSON.stringify({ impl: "bun", programs: cases.length, run_all_ms: +runAll.toFixed(2), check_all_ms: +checkAll.toFixed(2) }));
