# Approval packet 5: the Codex merge, 2026-11-28 (D-024, D-032)

For the founder. It brings the work Codex did on 2026-11-27/28 under the
project's rules, and asks for the decisions it raises.

**What happened.** Codex made 46 local commits on `v1` (never pushed) plus
uncommitted work. The engineering was sound: 733 tests passed, trusted code
was untouched, and there were 0 false PROVEN. But it bypassed governance:
- **The meaning gate failed on 17 commits.** The library lines went straight
  into `src/openverifiers/packages/`. Your chat message to Codex ("I hereby
  grant you permission to complete this project") is not a signed approval
  under D-032.
- **Two approved packages were edited in place:** `math.core` and
  `agent.workflow`.
- **Gold-first was broken.** Exam answer lists were committed with cases and
  code. The gate did not cover `benchmarks/exams/*/list.json`, which was a
  real gap.

**What I did (on your "Yes, merge them").** I rebuilt `v1` from `503c54e`
(the last pushed commit) in 10 commits. Codex's original history is kept,
unchanged, on the branches `codex/v0-slices` and `codex/v0-slices-wip`.
- **The gate:** exam answer lists are now gold (`EXAM_GOLD`). Changing an
  answer needs your signed gold trailer. New problems must be committed first
  and alone.
- **Gold first:** the two generated suites' answer lists are committed alone,
  before their cases. They are labelled `generated_concept` and count toward
  no exit criterion.
- **Drafts:** Codex's 13 new packages are in `drafts/packages/`. Its edits to
  `math.core` and `agent.workflow` are now two separate draft packages,
  `math.linear` and `agent.checklist`. So every approved file is byte-identical
  to what you signed.
- **Code:** Codex's runtime (intents, the repository contract, receipts,
  coverage, targets, planning) is committed as untrusted code. I fixed its two
  mypy errors.
- **Record of status:** `ov coverage` marks every capability that rests on a
  draft. PROGRESS.md points to the files that hold status.

The whole history passes the gold and meaning gates. Under the new gate,
Codex's original branch has 33 violations.

**What to do:**
- **Parts A and B are staged** on the branch `approval/packet5`, in the
  folder `openverifiers-approval-packet5` next to this repository. Approve
  them with one signed command in your own terminal:

  ```
  cd ~/Work/snayu/research/research_root/openverifiers-approval-packet5
  ./scripts/founder_approve.sh packet5
  ```

- **Part C is held:** the physics drafts need rework before they can be
  approved. Nothing to sign.
- **Part D needs a written reply.** Anything not named in your reply stays
  unapproved. Packet 4's Part D is also still open.

## Part A: masterplan MP-1.5 (D-035, D-036)

The staged MASTERPLAN.md changes:
- **Header:** MP-1.4 becomes MP-1.5.
- **New §6.5, context-bound claims (D-035).** This is your idea from the
  Codex conversation: "a velocity is inherently a shared instance, main
  owner is the actual object while a passive owner is the reference frame…
  any calculation over the velocity must also be done from THAT reference
  point."
  - Every physical quantity names its subject, reference frame and instant
    or interval.
  - Rules combine quantities only in one shared context, or through an
    explicit, approved bridge.
  - Missing context is UNKNOWN, never filled in. Two values in one context
    are a conflict.
  - The rule holds in every domain, and each package states its context in
    its coverage contract.
  - Approved frame-less packages (`physics.mechanics` and the rest) stay
    approved and are marked frame-less in the matrix, which is already
    done: `frameless_physics`.
- **D-036, records of status.**
  - `coverage/capabilities.toml` is the record of what is supported. Draft
    entries are marked.
  - MASTERPLAN and the exit reports are the record of decisions and exits.
    PROGRESS.md is history.
  - Generated concept suites count toward no exit criterion, but their gold
    is gold.
  - Exam answer lists are gold under the gate (`EXAM_GOLD`).

D-035 changes no v1 exit criterion. It sets the rule the physics rework
(Part C) and every later library must follow.

## Part B: five draft packages (27 statements)

A gold-blind reviewer (a Claude subagent that saw only the library text)
classified every statement in the 15 drafts in two rounds:
- **Round 1:** 54 statements. None WRONG, 7 SUSPECT, 6 DERIVABLE.
- **Fixes:** I fixed the findings in the four non-physics drafts (`8d761cb`,
  `2b58608`). Each behaviour fix has a test that fails on the old text.
- **Round 2:** every finding in those files resolved, and nothing new wrong.

| id | package | statement | class | reference | action |
|---|---|---|---|---|---|
| R112 | `math.linear` | `invariant first_equation: a * x + b * y = u` | STANDARD | Anton and Rorres ch. 1 | approve |
| R113 | `math.linear` | `invariant second_equation: c * x + d * y = v` | STANDARD | same | approve |
| R114 | `math.linear` | `invariant unique: a * d - b * c != 0` | MODELLING | Anton and Rorres ch. 2 | approve as a stated convention (non-singular) |
| R115 | `math.linear` | `theorem cramer_x: (a * d - b * c) * x = u * d - b * v` | STANDARD, a theorem | same | approve |
| R116 | `math.linear` | `theorem cramer_y: (a * d - b * c) * y = a * v - u * c` | STANDARD, a theorem | same | approve |
| R036 | `math.coordinate` | `invariant first_line: a * x + b * y + c = 0` | STANDARD | Loney, *Coordinate Geometry* | approve |
| R037 | `math.coordinate` | `invariant second_line: d * x + e * y + f = 0` | STANDARD | same | approve |
| R038 | `math.coordinate` | `invariant unique: a * e - b * d != 0` | MODELLING | Anton and Rorres ch. 2 | approve as a stated convention (excludes parallel and coincident lines) |
| R039 | `math.coordinate` | `theorem cramer_x: (a * e - b * d) * x = b * f - c * e` | STANDARD, a theorem | same | approve |
| R040 | `math.coordinate` | `theorem cramer_y: (a * e - b * d) * y = c * d - a * f` | STANDARD, a theorem | same | approve |
| R105 | `math.matrices` | `invariant determinant_definition: determinant = a * d - b * c` | STANDARD | Anton and Rorres ch. 2 | approve |
| R106 | `math.matrices` | `invariant right_inverse:` A times the stated inverse is I (4 lines) | STANDARD | Anton and Rorres ch. 1 | approve (renamed from `left_inverse`, R031) |
| R107 | `math.matrices` | `theorem nonsingular: determinant != 0` | STANDARD, a theorem | Anton and Rorres ch. 1–2 | approve (was an invariant, R030) |
| R108–R111 | `math.matrices` | `theorem adjugate_a … adjugate_d`: determinant × inverse entry = adjugate entry | STANDARD, theorems | Anton and Rorres ch. 1 | approve |
| R101 | `math.progressions` | `invariant positive_index: index >= 1` (index: Integer) | STANDARD | Stewart, *Precalculus* | approve (index was Real, R041) |
| R102 | `math.progressions` | `invariant term_definition: term = first + (index - 1) * difference` | STANDARD | same | approve |
| R103 | `math.progressions` | `invariant sum_definition: 2 * sum = index * (2 * first + (index - 1) * difference)` | STANDARD | same | approve |
| R104 | `math.progressions` | `theorem sum_from_first_and_last: 2 * sum = index * (first + term)` | STANDARD, a theorem | same | approve |
| R117 | `agent.checklist` | `axiom receipt_satisfies_requirement`: requires, reported_change, receipt_for → requirement_satisfied | MODELLING | Abiteboul, Hull and Vianu ch. 15 | approve as a stated convention (see the note) |
| R118 | `agent.checklist` | `axiom required_item_missing`: requires, not satisfied → missing | STANDARD | same | approve |
| R119 | `agent.checklist` | `axiom any_requirement_missing`: missing → incomplete | STANDARD | same | approve |
| R120 | `agent.checklist` | `axiom declared_requirement`: requires → has_requirements | STANDARD | same | approve (new, R053) |
| R121 | `agent.checklist` | `axiom all_requirements_complete`: plan, has_requirements, not incomplete → complete | STANDARD | same | approve (an empty checklist is never complete, R053) |
| R122 | `agent.checklist` | `axiom ready_plan`: valid, complete → ready | STANDARD | same | approve |

**Note on R117 (from the reviewer).** The checklist accepts a receipt for a
*reported* change. Nothing ties that change to a step of the plan. That is a
stated convention: the host adapter checks the evidence. It is also why the
repository contract (Part D2) exists.

**What approval does.**
- **The move:** the five files go from `drafts/packages/` to
  `src/openverifiers/packages/`.
- **The tests:** the staged change also updates the tests and the coverage
  evidence that name those paths. Draft-loading tests go back to normal or
  `--strict` loading, and `hsc_math_v0` then solves all 9 under `--strict`.
- **What stays unchanged:** `math.core` and `agent.workflow`. The new
  packages import them.

## Part C: the physics drafts, held (10 packages, 28 statements)

`physics.frames` and the nine `physics.fixed_*` drafts are the first slice of
D-035. The reviewer found no false formula, but did find design gaps.
Approving the drafts now would bake those gaps in. **Held for rework** (my
recommendation for the next work order):
- **Conflicts must block.** Same-context conflicts are flagged, but rules
  still use both values. Several quantities have no conflict check at all:
  mass, momentum, acceleration, the planar and angular quantities, and
  overlapping intervals.
- **1D rules fire in 2D frames.** `CartesianFrame` extends `InertialFrame`,
  so 1D velocity, position and kinetic-energy rules apply in a 2D frame
  without naming an axis. Fix: make the types disjoint, or give the 1D rules
  an axis.
- **Rigid bodies.** `velocity(b, …)` must mean the centre-of-mass velocity.
  ½mv² drops ½Iω². `nonrotating` is never checked against a nonzero angular
  velocity.
- **Units.** Angular velocity is typed in Hz, which invites a 2π error.
  Torque comes out in J. Instants and durations share one type, and nothing
  requires duration > 0.
- **The impulse pair.** It assumes the pair is isolated without stating it,
  and allows `left = right` (R007–R009).
- **Labels.** The work–energy law and the impulse–momentum law are theorems
  of Newton's second law, not empirical laws (R013, R020). So is the
  gravity force law (R015).
- **Termination.** Frame-velocity cycles, or two masses for one body, make
  inference run forever (X4).

Until then, the physics drafts load only with `--drafts`, are marked DRAFT in
`ov coverage`, and their 11 generated cases are provisional.

## Part D: decisions (written reply)

1. **The scope of `targets` and `planning`** (Codex's bounded target
   assessor and plan search). Neither decides truth: each builds queries,
   and the kernel answers. Choose:
   - (a) keep them as untrusted v1 tooling, documented as bounded and not
     the v2 prover;
   - (b) park them until v2.

   *Recommendation: (a). They are small (187 lines) and honest about their
   bounds.*
2. **The repository-change contract and authorization receipt.** These are
   the agent-gating work: bound intents, live Git state, required test
   receipts, a secret scan. Choose:
   - (a) v1 tooling, under §7 v1 scope "the agent.workflow guardrail package
     with a tool-call gate", with the credential-owning executor in v5;
   - (b) move them to v5.

   *Recommendation: (a).*
3. **A language finding: derived predicates can be asserted as facts**
   (reviewer X7). A scenario can state `ready(p)`, `requirement_satisfied`
   or `has_requirements` directly and skip the receipts. The same holds for
   `permitted` in the approved `agent.workflow`. Choose:
   - (a) a v1 fix: a predicate marked `derived` cannot be a stated fact
     (error E2xx), applied to `agent.*` first;
   - (b) record it for v2.

   *Recommendation: (a). It closes a bypass in the gate itself.*
4. **Agents and the approved library.** Codex wrote straight into
   `src/openverifiers/packages/`. CI would have failed its push, but it
   never pushed. Choose:
   - (a) add a local pre-commit hook that runs the gate's dry run, and a line
     in AGENTS.md: agents write library lines only in `drafts/`;
   - (b) leave it to CI.

   *Recommendation: (a).*
5. **Codex's original branches** (`codex/v0-slices`,
   `codex/v0-slices-wip`). These are local only. Choose:
   - (a) keep them locally as the record;
   - (b) push them for the record;
   - (c) delete them once you have read this packet.

   *Recommendation: (a).*
