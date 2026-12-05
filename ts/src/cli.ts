#!/usr/bin/env bun
/**
 * ovb: the OpenVerifiers kernel on the command line.
 *
 *   ovb run PROGRAM.json [--query ATOM_JSON]... [--trace]   evaluate, check, print verdicts
 *   ovb check PROGRAM.json TRACE.jsonl                      re-check a stored trace
 *   ovb eval PROGRAM.json                                   print the (unchecked) trace
 *   ovb graph PROGRAM.json [--query ATOM_JSON]... [--format json|mermaid|svg|story|html] [--full]
 *                                                           why each answer got its verdict (OVGraph)
 *   ovb view PROGRAM.json [--query ATOM_JSON]... [--full] [--port N]
 *                                                           play those graphs in the browser
 *   ovb guard keygen|bundle|serve|check ...                 Snayu Guard (src/guard/cli.ts)
 *   ovb receipt verify receipt.json --bundle bundle.json [--key PUB]
 *
 * PROGRAM.json is a RawOV program in canonical JSON. Without --query, `run` prints a
 * verdict for every atom of the checked model; `graph` and `view` draw the program's
 * questions (`ov.query.*` atoms), or every atom if it has none. Output is JSON lines; errors go to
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
import { answerGraph, bundle, mermaid, questions, story, svg } from "./graph/index.ts";
import { page } from "./graph/page.ts";
import { GUARD_USAGE, guardMain } from "./guard/cli.ts";
import type { Atom } from "./program.ts";

// A reader that stops early (`| head`) is not an error.
process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EPIPE") process.exit(0);
  throw e;
});

const USAGE = `usage: ovb run PROGRAM.json [--query ATOM_JSON]... [--trace]
       ovb check PROGRAM.json TRACE.jsonl
       ovb eval PROGRAM.json
       ovb graph PROGRAM.json [--query ATOM_JSON]... [--format json|mermaid|svg|story|html] [--full]
       ovb view PROGRAM.json [--query ATOM_JSON]... [--full] [--port N]
${GUARD_USAGE}
       ovb doors mcp|hook ...   (Guard doors; run \`ovb doors\` for details)`;
const FORMATS = ["json", "mermaid", "svg", "story", "html"];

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
  if (!["run", "graph", "view"].includes(cmd)) {
    console.error(USAGE);
    return 2;
  }
  const queries: string[] = [];
  let showTrace = false;
  let full = false;
  let format = "json";
  let port = 4173;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    const v = rest[i + 1];
    if (a === "--query" && v !== undefined) queries.push(rest[++i]!);
    else if (a === "--trace" && cmd === "run") showTrace = true;
    else if (a === "--full" && cmd !== "run") full = true;
    else if (a === "--format" && cmd === "graph" && v !== undefined && FORMATS.includes(v)) format = rest[++i]!;
    else if (a === "--port" && cmd === "view" && v !== undefined && /^\d+$/.test(v)) port = Number(rest[++i]);
    else {
      console.error(USAGE);
      return 2;
    }
  }
  const r = run(program);
  if (showTrace) process.stdout.write(dumps(r.trace));
  for (const b of r.blocked) console.error(JSON.stringify({ blocked: b.reason, rule: b.ruleId, atom: atomToJson(b.atom), detail: b.detail }));
  const asked = queries.map((q) => atomFromJson(JSON.parse(q)));
  if (cmd === "run") {
    const atoms = asked.length ? asked : [...r.model.atoms()];
    const out = atoms.map((a) => JSON.stringify(verdictToJson(verdict(r.model, a))));
    process.stdout.write(out.join("\n") + (out.length ? "\n" : ""));
    return 0;
  }
  const atoms: Atom[] = asked.length ? asked : questions(r).length ? questions(r) : [...r.model.atoms()];
  const graphs = atoms.map((a) => answerGraph(r, a, { view: full ? "full" : "simple" }).graph);
  if (cmd === "view") {
    const html = page(graphs.map(bundle), file);
    const server = Bun.serve({ port, fetch: () => new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }) });
    console.log(`ovb view: ${graphs.length} graph${graphs.length === 1 ? "" : "s"} at http://localhost:${server.port}/  (Ctrl-C to stop)`);
    return 0;
  }
  if (format === "json") process.stdout.write(JSON.stringify(graphs.map(bundle), null, 2) + "\n");
  else if (format === "html") process.stdout.write(page(graphs.map(bundle), file));
  else if (format === "svg") process.stdout.write(graphs.map((g) => svg(g)).join("\n"));
  else if (format === "mermaid") process.stdout.write(graphs.map((g) => `%% ${g.title.replace(/\n/g, " ")}\n${mermaid(g)}`).join("\n"));
  else process.stdout.write(graphs.map((g) => [g.title, ...story(g).map((s, i) => `  ${i + 1}. ${s}`)].join("\n") + "\n").join("\n"));
  return 0;
}

async function entry(argv: string[]): Promise<number> {
  if (argv[0] === "guard" || argv[0] === "receipt") return guardMain(argv);
  if (argv[0] === "doors") return (await import("./doors/cli.ts")).doorsMain(argv.slice(1));
  return main(argv);
}

try {
  process.exitCode = await entry(process.argv.slice(2));
} catch (e) {
  if (e instanceof TraceRejected) {
    console.error(e.message);
    for (const reason of e.reasons) console.error("  " + reason);
  } else console.error(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
  process.exitCode = 1;
}
