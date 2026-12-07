# OpenVerifiers🚦

**Verify AI agent claims and actions before they count.**

OpenVerifiers lets you write the rules as code, check every conclusion with a small
trusted kernel, and answer with a proof, a refutation, or an honest UNKNOWN.

> Nothing becomes TRUE unless it traces, through checked rules, back to
> declared axioms and stated facts. The evaluator proposes; only the checker
> decides.

## Snayu Guard: the gate for agents (Bun)

An agent asks Guard before it **acts** (refund, deploy, delete, merge) or before its
**claim** counts ("task 7 is done"). Guard reads the facts itself from the real systems,
runs the policy through the kernel and its independent checker, and answers `allow`
(with a signed receipt), `block` (with the reasons) or `hold` (what is missing, or who
must approve). It fails closed.

```bash
cd ts && bun install
bun run corpus                    # needs uv: Python writes the corpus the Bun tests compare with
bun test                          # kernel, checker, Guard, doors, attack suite
bun examples/guard/demo.ts        # the demo: an agent's refund and "done" claims, gated
```

| part | where |
|---|---|
| Design contract: decisions, policies, receipts, threat model | [ts/GUARD.md](ts/GUARD.md) |
| Fact adapters: git, GitHub, tests (JUnit, SARIF), HTTP, JSON, Stripe, ledger | [ts/src/facts/](ts/src/facts/) |
| Doors: TypeScript SDK, MCP server, Claude Code hooks, Python client | [ts/src/doors/](ts/src/doors/), [ts/integrations/](ts/integrations/) |
| Example policies | [drafts/policies/guard/](drafts/policies/guard/) |
| The Bun kernel, checker and graphs, tested against Python | [ts/README.md](ts/README.md) |

The `.ov` language front end and the lowering are still Python: the Bun side takes the
RawOV program the Python front end produces. Read
[KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) before relying on a PROVEN; it lists an open
bug (backlog T0) that can give a wrong PROVEN.

## The Python reference

**Status: v1 Milestones 0, 1 and 1b are done.** That covers the RawOV kernel
IR, the labelled evaluator, the independent checker, the `.ov` language front
end and its object layer (concept classes with invariants and proven
theorems). Plugins, OVState, OKQL and the prover come in later milestones; see
[PLAN.md](PLAN.md) and the checklist in [PROGRESS.md](PROGRESS.md). The
language is described in [docs/LANGUAGE.md](docs/LANGUAGE.md). The definitions are in
[docs/SEMANTICS.md](docs/SEMANTICS.md) and the shortcuts in
[KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md). What moved is in
[MIGRATION.md](MIGRATION.md). The Milestone-1 step verifier still works under
`openverifiers.m1` and the `ov-m1` command ([docs/m1/](docs/m1/README.md)).

```bash
uv pip install -e ".[dev]"
ov run examples/chem/q11.ov --verbose   # HSC q11 from .ov
ov run examples/physics/newton2.ov       # the brief's physics test
ov run examples/geometry/square.ov --verbose  # §3.7: fourth vertex (3,5), unique
ov run src/openverifiers/packages/math/geometry.ov  # classes, proven theorems
ov run --strict examples/geometry/square.ov  # verdicts resting on solver unsat become UNKNOWN
python scripts/q11_raw.py          # the same q11 from hand-written RawOV (Milestone 0)
ruff check . && mypy && pytest -q  # 494 tests
python scripts/tcb_size.py         # trusted code must stay under 1,500 lines
```

| module | role | trusted |
|---|---|---|
| `openverifiers.raw` | RawOV terms, signed assumption labels, exact unit arithmetic, canonical text, trace format, the exact evaluator for class formulas | yes |
| `openverifiers.checker` | re-verifies every trace step, checks closure, computes verdicts | yes |
| `openverifiers.kernel` | stratified semi-naive evaluator with labels and budgets | no (checked) |
| `openverifiers.engine` | evaluate → check → verdict | no |
| `openverifiers.lang` | `.ov` parser (Lark LALR), names, types, units, error codes | no |
| `openverifiers.lower` | OV → RawOV, deterministic, keeps source spans | no |
| `openverifiers.objects` | concept classes: compile to RawOV formulas, expand to polynomial constraints, solve with z3, re-check every model, check theorems | no (re-checked) |
| `openverifiers.runner` | run a `.ov` file: queries, `expect` checks, proofs | no |
| `openverifiers/packages` | standard `.ov` packages: `math.core`, `math.geometry`, `physics.mechanics`, `chem.organic` | content |
