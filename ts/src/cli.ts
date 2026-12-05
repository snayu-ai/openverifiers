#!/usr/bin/env bun
/**
 * ovb: the OpenVerifiers kernel on the command line.
 *
 *   ovb run PROGRAM.json [--query ATOM_JSON]... [--trace]   evaluate, check, print verdicts
 *   ovb check PROGRAM.json TRACE.jsonl                      re-check a stored trace
 *   ovb eval PROGRAM.json                                   print the (unchecked) trace
 *
 * PROGRAM.json is a RawOV program in canonical JSON. Without --query, `run` prints a
 * verdict for every atom of the checked model. Output is JSON lines; errors go to
 * stderr with every reason the checker found. Exit 0 ok, 1 rejected or failed, 2 usage.
 */

import { readFileSync } from "node:fs";
import { atomFromJson, atomToJson } from "./canon.ts";
import { TraceRejected, checkJson } from "./checker.ts";
import { run } from "./engine.ts";
import { evaluate } from "./evaluate.ts";
import { programFromJson } from "./canon.ts";
import { dumps } from "./trace.ts";
import { verdict, verdictToJson } from "./verdict.ts";

// A reader that stops early (`| head`) is not an error.
process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EPIPE") process.exit(0);
  throw e;
});

const USAGE = "usage: ovb run PROGRAM.json [--query ATOM_JSON]... [--trace] | ovb check PROGRAM.json TRACE.jsonl | ovb eval PROGRAM.json";

function main(argv: string[]): number {
  const [cmd, file, ...rest] = argv;
  if (!cmd || !file) {
    console.error(USAGE);
    return 2;
  }
  const programText = readFileSync(file, "utf8");
  if (cmd === "check") {
    if (!rest[0]) {
      console.error(USAGE);
      return 2;
    }
    const m = checkJson(programText, readFileSync(rest[0], "utf8"));
    console.log(JSON.stringify({ accepted: true, steps: m.steps.length, atoms: m.latest.size, complete: m.complete }));
    return 0;
  }
  const program = programFromJson(JSON.parse(programText));
  if (cmd === "eval") {
    process.stdout.write(dumps(evaluate(program)));
    return 0;
  }
  if (cmd !== "run") {
    console.error(USAGE);
    return 2;
  }
  const queries: string[] = [];
  let showTrace = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--query" && rest[i + 1] !== undefined) queries.push(rest[++i]!);
    else if (rest[i] === "--trace") showTrace = true;
    else {
      console.error(USAGE);
      return 2;
    }
  }
  const r = run(program);
  if (showTrace) process.stdout.write(dumps(r.trace));
  for (const b of r.blocked) console.error(JSON.stringify({ blocked: b.reason, rule: b.ruleId, atom: atomToJson(b.atom), detail: b.detail }));
  const atoms = queries.length ? queries.map((q) => atomFromJson(JSON.parse(q))) : [...r.model.atoms()];
  const out = atoms.map((a) => JSON.stringify(verdictToJson(verdict(r.model, a))));
  process.stdout.write(out.join("\n") + (out.length ? "\n" : ""));
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  if (e instanceof TraceRejected) {
    console.error(e.message);
    for (const reason of e.reasons) console.error("  " + reason);
  } else console.error(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
  process.exitCode = 1;
}
