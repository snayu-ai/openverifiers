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
| OVGraph: model, V1-V7, timeline, layout, story, Mermaid, SVG | `graph/model`, `timeline`, `render` | `graph/` | untrusted (drawing only) |
| Answer graphs from a kernel run | `graph/build.rule_graph` | `graph/build.ts` | untrusted (drawing only) |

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

## Graphs

`ovb graph` explains each answer as an OVGraph (docs/DIAGRAMS.md on the web branch): the
question, the facts and steps of the checked proof, the checker's replay, and the
verdict, or for UNKNOWN what is missing. `ovb view` plays the graphs in the browser with
the same React Flow player as the Python explorer (`viewer/flow.js`, built from
`explorer/flow` at 2d18ef9; licences in `viewer/THIRD_PARTY.txt`). `--format html` writes
the same page as one self-contained file.

Tested against Python: all 2,324 bundles in the explorer's `graphs.json` read back with
identical nodes, edges, story, timeline and layout, and byte-identical SVG and Mermaid.
Kernel answer graphs for every atom of the 95 corpus scenarios (5,566 graphs, all four
verdicts) pass the validity rules V1-V7, the timeline rules T1-T5, and V8 (the full view
holds exactly the checked proof's steps).

Without the `.ov` front end, labels are kernel atoms (`ov.query.q11.1(...)`), not the
question's source text, and rule headings say `rule NAME` rather than law or definition.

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

```bash
bun src/cli.ts view /tmp/q11.json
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
bun src/cli.ts graph PROGRAM.json [--query ATOM_JSON]... [--format json|mermaid|svg|story|html] [--full]
bun src/cli.ts view PROGRAM.json [--query ATOM_JSON]... [--full] [--port N]
```

```ts
import { programFromJson, run, verdict, graph, Atom, Sym } from "openverifiers";
const r = run(programFromJson(json));
verdict(r.model, new Atom("done", [new Sym("task_7")])); // PROVEN | REFUTED | UNKNOWN | INCONSISTENT
const { graph: g } = graph.answerGraph(r, new Atom("done", [new Sym("task_7")]));
graph.bundle(g); // what the viewer plays: nodes, edges, story, timeline, layout
```

## Guard

Snayu Guard v0 (contract: [GUARD.md](GUARD.md); code: `src/guard/`). An agent asks Guard before
it acts or before its claim counts; Guard reads facts through adapters, runs the policy on the
Bun kernel, has the independent checker accept the trace, and answers `allow`, `block` or `hold`
with a signed receipt. Any error, adapter failure, timeout or invalid bundle gives `hold`.

Policies are `.ov` files using the predicates
`allowed`, `forbidden`, `needs_approval`, `missing`. The examples (`refund.ov`, `done.ov`) are in
`../drafts/policies/guard/`: customer policies are unapproved by nature, and the commit gate
(D-025) treats any `.ov` file with a `package` outside `drafts/` as approved library. The front
end needs a scenario to lower, so
each policy holds an empty scenario named `policy`; Guard adds `request(A, Kind, Type)`,
`target(A, T)`, `arg(A, Name, Value)` and `approved(A, P)` per request. The lowering is the
Python front end, which is untrusted (backlog T0: false PROVEN answers on equation solving with
division); policies therefore use only comparisons and arithmetic on known values, which the
kernel evaluates and the checker re-checks.

```bash
bun src/cli.ts guard keygen --dir .snayu/signer
bun src/cli.ts guard bundle ../drafts/policies/guard/refund.ov --name refund --version 0.1.0 --days 7 --key .snayu/signer --out bundle.json
```

A demo configuration with fixture facts (the `fixture` adapter, until the real Stripe and ledger
adapters are registered in `src/guard/adapters.ts`) is in `test/fixtures/guard/demo/`. Copy it
out first, since Guard writes its key and database next to the config:

```bash
cp -r test/fixtures/guard/demo /tmp/guard-demo
SNAYU_GUARD_TOKEN=agent-secret SNAYU_GUARD_APPROVER_TOKEN=approver-secret \
  bun src/cli.ts guard serve --config /tmp/guard-demo/guard.config.json --port 0
```

```bash
curl -s -X POST http://127.0.0.1:PORT/v1/check -H "Authorization: Bearer agent-secret" \
  -H "content-type: application/json" --data @/tmp/guard-demo/request-hero.json > /tmp/hero.json
```

```bash
bun -e 'const d = await Bun.file("/tmp/hero.json").json(); await Bun.write("/tmp/receipt.json", JSON.stringify(d.receipt))'
bun src/cli.ts receipt verify /tmp/receipt.json --bundle /tmp/guard-demo/bundle.json --key /tmp/guard-demo/.snayu/keys/ed25519.pub
bun src/cli.ts guard check --config /tmp/guard-demo/guard.config.json /tmp/guard-demo/request-allow.json
```

Two credentials: the agent's token (`tokenEnv`) checks and reads; the approver's token
(`approverTokenEnv`) reads and is the only one that may approve or deny (the agent's gets 403),
so a prompt-injected agent cannot approve its own held request. `serve` refuses to start if
either is unset or both are equal. The approver name sent with an approval is a label, not an
identity. The console is at `http://127.0.0.1:PORT/` (enter a token to read; approving asks
for the approver token): decisions, pending approvals with approve and deny, and each receipt
with its facts, sources, replay and answer graph. The demo
bundle was signed by a throwaway key and expires on 2027-01-04; rebuild it with the two commands
above and put the new public key in `trustedKeys`. `bun test test/guard.test.ts` runs the
decision tables, bundle and receipt checks, the HTTP API and the latency measurement.

For a pilot: `"routes": { "refund": "shadow" }` makes Guard answer allow on that route and record
what it would have decided (the receipt says `mode: "shadow"`); `POST /v1/decisions/:id/override`
(approver token, or "Mark wrong" in the console) counts a false block; and
`bun src/cli.ts guard report --config guard.config.json --since 7d` prints the weekly measures
(`--json` for the shape Snayu Cloud uses). A `link` block connects Guard to Snayu Cloud, outbound
only ([docs/LINK.md](docs/LINK.md)). `Dockerfile.guard` runs `guard serve` without Python.
Receipts verify in a browser through `openverifiers/verify` (`src/verify.ts`).
`bun test test/pilot.test.ts test/link.test.ts test/verify.test.ts` runs these.
