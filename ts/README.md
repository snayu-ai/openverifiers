# OpenVerifiers for Bun (port in progress)

A TypeScript port of the OpenVerifiers kernel, for Bun. Python stays the reference
implementation; every result here is tested against it.

## What is ported

| Part | Python source | TypeScript | Trust |
|---|---|---|---|
| Exact rationals, Python-compatible JSON | `fractions`, `json` | `fraction.ts`, `pyjson.ts` | trusted |
| Terms, labels, builtins, programs | `raw/terms`, `labels`, `builtins`, `program` | `terms.ts`, `labels.ts`, `builtins.ts`, `program.ts` | trusted |
| Canonical JSON, traces | `raw/canon`, `raw/trace` | `canon.ts`, `trace.ts` | trusted |
| Independent checker, verdicts | `checker/check`, `checker/verdict` | `checker.ts`, `verdict.ts` | trusted |
| OVState hash and load | `state/hash`, `state/load` | `state.ts` | trusted |
| Evaluator, stratification | `kernel/` | `evaluate.ts` | untrusted (re-checked) |
| Engine glue: run, ask, find, without | `engine.py` | `engine.ts` | untrusted (re-checked) |

**Not yet ported:** the `.ov` language front end (`lang/`), the lowering (`lower/`), the
object layer (`objects/`, `raw/formula`, `raw/certificate`, `checker/objects`), the
agent gate, and the full `ov` command. Today the TypeScript side takes a RawOV program
as canonical JSON, which the Python front end produces.

## How it is tested

`bun run corpus` asks Python to run every example and benchmark (exam folders
excluded) and dump, for each of the 95 scenarios, the program, Python's trace, its
verdicts, an OVState, and 30 tampered copies of the trace with Python's accept or
reject. `bun test` then checks that:

- programs and traces round-trip byte for byte;
- the TypeScript checker accepts every Python trace and gives identical verdicts and
  `find` results, in the default and the empty context;
- OVState bytes and SHA-256 match Python's;
- the TypeScript evaluator derives exactly Python's labelled model, and its trace
  passes the TypeScript checker;
- on 2,840 tampered traces, the TypeScript checker accepts exactly the ones Python
  accepts (811) and rejects the rest.

`uv run --project .. python scripts/corpus.py --check-ts` then runs Python's checker
on the traces the TypeScript evaluator wrote: all 95 accepted, 89 byte-identical to
Python's (the other 6 list the same steps in a different order).

## Speed (MacBook, Bun 1.4, CPython 3.11, 5 December 2026)

| | Bun | Python | |
|---|---|---|---|
| Evaluate and check all 95 programs, warm | 40 ms | 270 ms | 6.7x |
| Check all 95 stored traces, warm | 19 ms | 127 ms | 6.7x |
| One cold CLI call on the largest program (245 steps) | 37 ms | 87 ms | 2.4x |

Reproduce with `bun scripts/bench.ts` and `uv run --project .. python scripts/bench.py`.
Bun's own start-up is 7 ms; a cold call is dominated by JIT warm-up (the largest program
takes 75 ms on its first run in a process and 14 ms warm). A compiled binary
(`bun build --compile`) starts slower here (48 ms), so it is not the default.

## Where it differs from Python

- **Stricter on malformed input.** The trace reader refuses a non-string `kind` or
  `rule_id`, a non-integer stratum and a non-boolean `complete` entry, which Python
  would coerce. It never accepts a trace Python refuses, with one exception: JSON
  cannot tell `1.0` from `1`, so a step id written as `1.0` is read as 1, where Python
  refuses it.
- **Step order.** Python builds each round's new atoms from a `set`, whose order depends
  on string hashing; TypeScript uses insertion order. The derived model and every
  verdict are the same; proof step ids can differ.

## Try it

From `ts/`, after `bun install`:

```bash
bun examples/todo.ts
```

```bash
uv run --project .. python scripts/ov2raw.py ../examples/chem/q11.ov > /tmp/q11.json
```

```bash
bun src/cli.ts run /tmp/q11.json
```

`examples/todo.ts` embeds the library ("done means done": a task is done only when its
tests passed and it was merged). `scripts/ov2raw.py` turns any `.ov` file into the
RawOV program JSON the Bun CLI reads, using the Python front end until it is ported.
`bun test` runs the differential tests (`bun run corpus` first, to build the corpus).

## API


```bash
bun install
bun test
bun src/cli.ts run PROGRAM.json [--query ATOM_JSON] [--trace]
bun src/cli.ts check PROGRAM.json TRACE.jsonl
```

```ts
import { programFromJson, run, verdict, Atom, Sym } from "openverifiers";
const r = run(programFromJson(json));
verdict(r.model, new Atom("done", [new Sym("task_7")])); // PROVEN | REFUTED | UNKNOWN | INCONSISTENT
```
