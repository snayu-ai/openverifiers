# T0: the false PROVEN on division — diagnosis and approach

Branch `fix/t0-division` from `bae06b1` (v1). Evidence scripts and their output are in `research/t0/`.

## 1. The bug, and two siblings

| case | premises | OV `--strict` answer | why it is false |
|---|---|---|---|
| `ratio.ov` | `n / d = 7`, `d = 0` | `PROVEN n = 0 {kernel}` | `0 / 0` has no value; no `n` satisfies the premises |
| `research/t0/ratio_divisor.ov` | `n / d = 7`, `n = 0` | `PROVEN d = 0 {kernel}` | same: `0 / 0 = 7` fails substitution |
| `research/t0/premise_div.ov` | premise `b.numerator / q = k`, `numerator = 0`, `k = 3` | `PROVEN f = 0 {kernel}` | the rule's premise `0 / 0 = 3` is false, so the rule must not fire |

RawOV division is partial: `raw/builtins.py` `_apply("/")` returns `None` when the divisor is 0, and a
comparison over a term with no value is false. So in OV's own semantics the premises of the first two cases
are unsatisfiable, and in the third the rule's premise is false. A correct answer is not "n = 0".

## 2. Root cause: `lower/lower.py` `_solve` (untrusted layer)

`_solve(lhs, rhs, x)` inverts one operator at a time:

| equation | solved as | side condition it drops |
|---|---|---|
| `x + o = r`, `x - o = r`, `o - x = r`, `-x = r` | `r - o`, `r + o`, `o - r`, `-r` | none (total, bijective) |
| `x * o = r` | `x = r / o` | `o != 0` — but `r / 0` has no value, so the rule cannot fire: **safe** |
| `x / o = r` | `x = r * o` | **`o != 0`** — `r * 0 = 0` evaluates: **unsound** (ratio.ov) |
| `o / x = r` | `x = o / r` | **`x != 0`, i.e. `o != 0`** (`r != 0` is enforced by `/` failing) — **unsound** (ratio_divisor.ov) |

`_solve` is used by both head equations (`_Lowerer.equation`, one rule per solvable slot) and premise
equations (`_body_eq`). Both paths are affected (cases 1–2 vs case 3).

The lowered rule the checker received for ratio.ov (from `research/t0/trace_checker.out`):

    ratio.quotient#numerator: Box.numerator(V_b, T_3) :- ratio(V_b, V_r), Box.divisor(V_b, T_2), T_3 is V_r * T_2

## 3. Why the trusted checker accepted it at {kernel} — settled by experiment, not argument

The strongest objection to the master report's diagnosis was: if the checker re-checks every rule-based
step, a bug in an untrusted layer should not reach {kernel} trust, so the checker may be implicated.

**Finding: the checker is correct for what it checks; what it checks is "the trace is a derivation in the
lowered RawOV program", not "the lowered program means the OV source".** Evidence
(`research/t0/trace_checker.py`, output in `trace_checker.out`):

1. The checker accepts (lowered program, evaluator trace): the step `Box.numerator(box, 0)` is a correct
   instance of the rule above (`7 * 0 = 0`).
2. Adding the side condition `T_2 != 0` to that one rule and re-checking **the same trace** is rejected:
   `step 2: literal 4: comparison does not hold`. So the checker does enforce every literal of the rule it
   is given; it is not skipping the step.

The checker is handed the program by the lowering as canonical JSON (`engine.run` →
`check_json(program_to_json(program), trace)`). Nothing in `raw/` or `checker/` relates RawOV rules back to
OV source equations. **The lowering is therefore part of the effective trust base of every {kernel}
answer**, while `scripts/tcb_size.py` counts only `raw/`, `checker/`, `state/hash.py`, `state/load.py`.
The master report says the same in passing ("A strict run does not validate every source rewrite").
That is a design-level gap in what `{kernel}` means, not a checker bug, and it is not fixable inside T0's
scope. It goes into KNOWN_LIMITATIONS as an open item for the founder.

## 4. Approach (fix at the owning layer: `lower/`)

Make every rule produced by `_solve` re-check the **original** equation by substitution after the
assignment. Concretely, wherever `_solve`'s result is used (`_body_eq` and `_Lowerer.equation`), emit, after
`X is <solved>`, the literal `Compare("=", <original lhs>, <original rhs>)` with X now bound.

Why substitution rather than a targeted `o != 0` guard:

- It is the **source's own condition**, evaluated by the trusted `raw/builtins.evaluate` with partial `/`:
  a value derived by any inversion is accepted only if it satisfies the original equation. It cannot drop a
  side condition the source has, because it *is* the source equation.
- It covers future inversions (e.g. `^`, roots) without a per-operator list of side conditions.
- Arithmetic is exact (`Fraction`, `raw/numeric`), so a correct inversion always passes; there is no
  floating-point tolerance to choose.
- No trusted code changes. `raw/`, `checker/`, `packages/` are untouched; TCB size unchanged.

Expected behaviour after the fix: ratio.ov and ratio_divisor.ov return UNKNOWN for the FIND (the rule
does not fire, so no value of n is derived); premise_div.ov returns UNKNOWN. All nonzero-divisor answers are
unchanged.

## 5. Strongest objection to this approach, and the answer

**Objection: UNKNOWN is the wrong verdict. With `n / d = 7` and `d = 0` the premises are unsatisfiable,
so the honest answer is INCONSISTENT, and an UNKNOWN that hides a contradiction is itself a misleading
verdict.** Also: a substitution check makes every rule slightly slower and changes rule bodies, which may
shift traces that tests snapshot.

Answer: (a) The task's acceptance criterion is "not PROVEN; UNKNOWN or a refusal naming `d != 0`". (b)
Detecting the contradiction needs a *new* rule that derives `neg ov.consistent` when a stated equation fails
substitution — a semantic choice (partial-function equations as constraints) that changes INCONSISTENT
behaviour across the library and is a meaning question for the founder (MASTER_REPORT §"A language-level
control" names both readings). T0 removes the false PROVEN and records the INCONSISTENT question as open.
(c) Cost and trace shape are measured by the bench and test suites in Phase 2; every test change will be
listed.

## 6. Out of scope here, recorded

- `{kernel}` trust implicitly includes the lowering (section 3). Options for the founder: count `lower/`
  in the TCB, or add translation validation (an independent source evaluator re-checking each answer).
- Other solve paths: the object layer (`objects/solve.py`, z3; `objects/qpi_lift.py`, sympy) is checked
  separately in Phase 2 step 6.

## 7. Red-team review

Pending independent review. By the founder's direction (2026-11-30) the review goes to a separate
security engineer as its own task; the codex exec step of the original plan was skipped.

## 8. Result (Phase 2)

Founder's direction 2026-11-30: fix in `lower/`, no change to `raw/`, `checker/`, `packages/`.

- Fix: `lower/lower.py` only (section 4, plus `_undefined` so a stated fact with a zero divisor is
  false and its candidate is eliminated).
- `ratio.ov`, `ratio_divisor.ov`, `premise_div.ov`: PROVEN → UNKNOWN (open_world).
- Generated test (`tests/v1/test_t0_division.py`; listing `research/t0/list_failures.py`): 17 shapes
  × 3 paths (axiom conclusion, axiom premise, scenario fact) × divisor and right-hand side in
  {0, 1, -2, 6}, each PROVEN checked by substitution and uniqueness against an independent exact
  evaluator. Before: 56 of 816 wrong (`list_failures_before.out`, all zero divisors in conclusions or
  premises). After: 0 (`list_failures_after.out`). No scenario-fact case was wrong before or after;
  OV does not solve those equations for a slot.
- Powers, roots, logs: the rule layer refuses `^` (E402) and has no `sqrt`/`ln` (E201). The object
  layer (z3, sympy) was not covered.
- Approved packages: all 35 `.ov` files under `src/openverifiers/packages`, `--strict` and default,
  before and after (`research/t0/pkg/`). No verdict, value, expectation or step-count line changed.
  Only proof-step numbers and the order of one listed step (`halogen(...)` in `chem/organic.ov`) moved.

Caveat for any write-up: a rule-based `{kernel}` answer rests on the lowering too (section 3), which
the 2,149-line trusted-code count does not include.
