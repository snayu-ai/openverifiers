# OpenVerifiers v1 progress

**This file is not the record of status.** Three files are, each for one
thing:
- **Decisions and the v1 exit:** [MASTERPLAN.md](MASTERPLAN.md) and the latest
  exit report in `reports/`.
- **What is supported, and in what context:** `coverage/capabilities.toml`
  (`ov coverage`), explained in [docs/COVERAGE.md](docs/COVERAGE.md).
- **What is approved:** `src/openverifiers/packages/` (signed by the founder).
  `drafts/packages/` is unapproved.

This file is the milestone checklist from [PLAN.md](PLAN.md), kept for its
history. `[x]` means built, tested and committed; `[~]` partly done; `[ ]` not
started. Where it and the files above disagree, they win.

**Now (2026-11-28):** v1 meets every exit criterion but the CI streak (see the
exit report). `v1` is on GitHub. The slices below marked *(draft)* were written by
Codex and are unapproved drafts awaiting packet 5; they make no broad JEE/HSC,
autonomous-agent or general autosolver claim.

## v0 delivery checklist

This is the short operational view of the larger milestone tables below.

| Goal | State now | Next real gap |
|---|---|---|
| Facts → checked facts | [x] Kernel, typed OV, traces, four verdicts, exact units and explicit contexts | Keep shrinking the trusted core and adding adversarial cases. |
| Query and explanation | [~] `PROVE`, `FIND`, object queries, `WHAT IF`, and rule-chain missing-premise explanations | Dependency/explanation graph and a complete query language. |
| Autosolver | [~] Bounded plan synthesis returns policy-permitted paths (or the reachable frontier) for declared finite state transitions, and declared targets can be assessed against a scenario with a checked must/prefer satisfaction count | General target solving, premise/action search, and untrusted candidate generation. |
| Math for JEE/HSC | [~] Exact algebra, calculus, geometry and vectors; *(draft)* 2×2 systems, matrices, arithmetic progressions, coordinate section/line intersection; 9 generated math cases (non-exit) | Topic-by-topic formal library and independent held-out curriculum cases. |
| Fixed-frame Physics *(draft)* | [~] 1D mechanics plus 2D Cartesian kinematics, force, and declared-gravity projectile motion; 11 generated physics cases (non-exit) | More topics, 3D/rotating/non-inertial models, and official-paper coverage. |
| Agent requirement checking | [~] Policy gate, repository-state contract, state-bound test receipts, and a named checklist result | Credential-owning executor, receipt authentication, and semantic source/test checking. |

## Foundation: trusted core (M0) ✅

- [x] RawOV terms: symbols, strings, variables, compounds, exact rationals with units
- [x] Canonical RawOV text format: printer and parser, round-trip tested
- [x] Signed assumption labels (ATMS): conjoin, disjoin, negate, minimise
- [x] Stratifier with exact negative-cycle errors
- [x] Semi-naive labelled evaluator (checked equal to naive evaluation)
- [x] Budgets: steps, atoms, depth, label size, wall time, giving `UNKNOWN(budget)`
- [x] Open/closed world per predicate; strong negation `neg p`
- [x] Trace format (JSON lines) with cumulative labels
- [x] Independent checker: local justification, closure certificate, negation refs
- [x] Four verdicts: PROVEN / REFUTED / UNKNOWN(reason) / INCONSISTENT(conflict set)
- [x] WHAT IF assume/retract an assumption, done by label lookup and checked against a re-run
- [x] q11 chemistry question hand-written in RawOV, all four reference answers
- [x] TCB gate: 1,217 of 1,500 lines; the checker cannot import the kernel
- [x] Mutation testing: 100% of non-equivalent trace mutants rejected, including traces of lowered `.ov` programs
- [x] CI runs on GitHub on every push, plus a nightly run (D-034)

## 1. DSL language (`.ov`): M1 ✅

| your note | status | milestone |
|---|---|---|
| Robust syntax, LALR grammar, errors with exact spans | [x] Lark LALR with no conflicts; 18 diagnostic codes with caret and hint, each tested with its exact span | M1 |
| Native equations and inequalities, exact units | [x] `=` is solved for whichever slot is missing; 31 units, 24 quantity types; `kg + m` is E301 | M1 |
| Core types: Fact | [x] `fact`, `assume`, `confidence`, `source` | M1 |
| Core types: Transformation | [x] `transformation ... requires ... ensures ...` | M1 |
| Core types: Controller / Generator | [x] generators with candidate elimination; controllers with guards (`pipe`/`branch` are ordering only) | M1 |
| Scenarios | [x] `scenario s uses pkg extends other { ... }` | M1 |
| Sugar lowered to fundamental facts and relations (OV → RawOV) | [x] deterministic, keeps spans, round-trips through RawOV text | M1 |
| Type and unit checker | [x] entity sorts with inheritance, quantity dimensions | M1 |
| `import physics` and other domain packages | [~] `import` and `uses` work; `math.core`, `physics.mechanics`, `chem.organic` exist; full content in M5 | M1 / M5 |
| Separate math packages (e.g. topology) | [~] `math.geometry` (classes, theorems, 13 tests); others M5 | M1b / M5 |
| Object layer: `fact type`, `property`, `invariant`, `theorem`, `extends` (diamond) | [x] invariants define, theorems are proven by the runner; empty classes are INCONSISTENT with the conflicting invariants | M1b |
| Collections and generators (`Set`, `List`, `cycles`, `orderings`, `subsets`, `pairs`) with symmetry | [x] identical orderings merged; verdicts equal with symmetry off (tested) | M1b |
| Instance patterns `T{field = ?x}` | [x] nested record patterns; sets with unknown elements split by coincidence | M1b |
| `derived` properties | [~] substituted inline; no unit check, no `requires` | M1b |
| Plugins: units, sympy, z3, chem, with results re-checked | [~] z3 for the object layer, every model re-checked by the trusted evaluator; the plugin protocol and the rest are M2 | M1b / M2 |
| Authored by an agent | [ ] (error codes and hints are built for it) | M6 |
| Auto-derived by algorithmic solvers | [ ] later | after v1 |

## 2. `ov` CLI and runtime

| your note | status | milestone |
|---|---|---|
| Library API | [x] `lang.load`, `lower.lower`, `runner.run_file`, `engine.run/ask` | M0–M1 |
| `ov program.ov --verbose` | [~] `python -m openverifiers.runner file.ov --verbose` works; the `ov` command is M3 | M3 |
| OV → RawOV | [x] | M1 |
| RawOV → OVTrace | [x] | M0 |
| Trace renderers: text, JSON, DOT, HTML | [~] text proof listing only | M3 |
| OVTrace → OVState: trusted, hashed, re-importable | [ ] | M3 |
| Importing a state never raises its trust | [ ] | M3 |
| Per-query obligation receipt | [~] `ov receipt` records source and program hashes, checked verdict, roots, rules and proof edges; signed/persisted receipts remain M3 | context coverage |

## 3. OKQL query language

| your note | status | milestone |
|---|---|---|
| Was a fact derived? (PROVE / FIND) | [x] inline in `.ov` (`query PROVE ...`, `query FIND ?x WHERE ...`) | M1 |
| Object queries: FIND over a pattern, PROVE UNIQUE, COUNT, CHECK x IS T, COUNTEREXAMPLE | [x] solve → exact re-check → block and re-solve; brief §3.7 square: PROVEN (3,5), PROVEN UNIQUE | M1b |
| Near match (NEAR) | [ ] | M4 |
| WHY / WHY NOT | [~] query syntax, proofs and rule-chain missing-premise frontier exist; no dependency graph or full explanation language | M4 |
| WHAT IF | [x] `WHAT IF RETRACT <fact or assumption> / ASSUME <name> THEN ...` | M1 |
| DEPENDS ON, EXPLAIN | [ ] | M4 |
| Queries over a saved OVState | [ ] | M4 |

## 4. OVProver

| your note | status | milestone |
|---|---|---|
| Given a target, generate a program that satisfies it | [~] `target { must ...; prefer ... }` parses and type-checks; no prover yet | M6 |
| Or satisfy as much as possible (gap report) | [ ] | M6 |
| Backward chaining and abduction (which facts are missing) | [~] WHY NOT follows positive rule chains to a missing premise; it is an untrusted explanation heuristic, not a prover | M6 |
| Search, Constraint and optional LLM proposers, all untrusted | [ ] | M6 |
| The prover cannot write trusted state | [ ] | M6 |

## Context and action identity

Every OV library slice in this section is a draft (`drafts/packages/`), unapproved until packet 5.

- [x] One-dimensional inertial-frame kinematics package: body, frame, instant and explicit constant-acceleration duration are mandatory; `RigidBody`/`BodyPoint` share a velocity only under an explicit non-rotating model; mismatched frame or instant remains `UNKNOWN`; incompatible values at one observation context are explicitly marked as conflicts
- [x] One-dimensional fixed-frame Newton’s second law: a net force derives only from positive mass and acceleration of the same body in the same inertial frame and instant
- [x] One-dimensional fixed-frame momentum and impulse: positive mass, velocity, declared constant net force, frame, start instant and duration derive momentum, impulse and final velocity; mismatched frame or duration remains `UNKNOWN`
- [x] One-dimensional fixed-frame work and kinetic energy: positive mass, velocity, start/end positions, declared constant net force, frame, start instant and duration derive work and kinetic energy; mismatched frame or duration remains `UNKNOWN`; incompatible final energy values are explicitly marked as conflicts
- [x] One-dimensional fixed-frame two-body impulse: declared equal-and-opposite internal impulse derives final velocities and equal pair momentum only when both bodies share frame and interval; mixed frames remain `UNKNOWN`
- [x] Scalar fixed-axis rigid-body rotation: declared fixed axis, body, inertial frame, instant, positive moment of inertia and angular acceleration derive torque and angular velocity; mixed axes or frames remain `UNKNOWN`
- [x] One-dimensional fixed-frame uniform gravity: a declared signed gravitational acceleration derives constant-acceleration motion and, with positive mass, gravitational net force only at the named frame, start instant and interval; mixed frames remain `UNKNOWN`
- [x] Two-dimensional fixed-Cartesian-frame kinematics: paired position, velocity and acceleration components derive only in one named Cartesian inertial frame and interval; transforms require declared fixed parallel axes, while rotating bases and 3D remain unsupported
- [x] Two-dimensional fixed-Cartesian-frame Newton's second law: positive mass and paired acceleration components derive paired net-force components only at one subject, frame and instant; mixed frames remain `UNKNOWN`
- [x] Two-dimensional fixed-frame projectile kinematics: declared signed vertical gravity derives zero horizontal and vertical constant acceleration only over one named Cartesian-frame interval; initial components produce position/velocity there, while mixed frames remain `UNKNOWN`
- [~] Bound action identity: MCP and the SDK can return one authorization receipt only when the digest-bound policy decision and policy-owned live repository contract both pass; the request names actor, arguments, repository/state/policy versions and evidence references, the policy digest covers its imported OV sources and repository checklist, the Git collector hashes HEAD/index/worktree/untracked files, and a local test receipt binds argv/result/output hashes to unchanged state. The draft `agent.checklist` adds a formal receipt-backed checklist over `agent.workflow`: each required item needs a receipt linked to a declared change before `ready(plan)` holds. Receipt identity/authentication, semantic evidence verification, and a credential-owning executor remain future work.
- [~] Repository-change contract: the MCP gate re-collects a live Git state and checks the policy-owned, intent-bound requirements hash plus allowed actor names and branches and explicit allowed/forbidden/required paths, action argument keys and exact values, evidence kinds and—when required—exact test argv, a narrow secret-like content scan, and language-specific receipts for Python, JavaScript/TypeScript, CUDA, Markdown or OV changes; stale intents, agent-supplied weaker checklists, a forbidden actor or branch, wrong arguments or test commands, known secret patterns, and out-of-scope changes are rejected. It classifies paths by extension only: actor identity authentication, source and evidence meaning, unknown secret formats, and remote effects, remain outside this slice.

## Evaluation and release

- [~] Standard packages: `chem.organic` has 10 tests; `math.geometry` 13 tests and 7 proven theorems; `physics.mechanics` 1; `physics.frames`, `physics.fixed_mechanics`, `physics.fixed_momentum`, and `physics.fixed_energy` have one-dimensional fixed-frame safety slices; `math.core` includes exact quadratics and inequalities; the drafts `math.linear` and `math.matrices` add 2×2 linear systems, exact 2×2 determinants and stated inverses. These are not syllabus-complete math libraries.
- [ ] 6 benchmark suites with hand-written gold; `ov bench` with ablations (M5)
- [~] Public capability matrix: `ov coverage` lists only evidence-backed scope and required contexts. The JEE Advanced 2025 answer-key tier is a partial 30-case benchmark (not syllabus coverage); generated HSC-aligned suites have eleven fixed-frame physics cases and nine mathematics cases on draft libraries, counting toward no exit criterion, but are not official-paper or syllabus claims. The repository contract gate and formal agent checklist are partial and do not execute actions or authenticate external receipts.
- [ ] Docs, Dockerfile, `reproduce.sh`, MCP server, Apache-2.0, `CITATION.cff` (M7)

## Numbers

| | M0 | M1 | M1b |
|---|---|---|---|
| tests | 413 | 459 | 486 |
| q11 end to end | 0.02 s (RawOV) | 0.25 s (`.ov`: parse, check, lower, evaluate, check trace) | same |
| §3.7 square, end to end (FIND, UNIQUE, class and theorem checks) | — | — | about 0.7 s |
| `math.geometry` (13 tests, 7 theorems, 9 classes) | — | — | about 3–10 s |
| trusted lines | 1,217 | 1,217 (the front end is untrusted) | 1,413 (+ `raw/formula.py`, the exact evaluator) |
| lowered q11 mutants rejected | — | 2,618 / 2,618 | same |
