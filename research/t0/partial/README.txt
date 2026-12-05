Backlog T0, partial operations: evidence (branch fix/t0-division, 2026-12-05).

cases.out            named cases (research/t0/sec/p1..p9, research/t0/*.ov, ratio.ov, and the
                     new probes) run --strict at b538c05 (before) and with the fix (after).
*.ov.txt             the new probe files (.txt: they declare packages, and the meaning gate
                     treats committed .ov files as library): pos_base_wrong_rhs (4 ^ Q = 3),
                     premise_pow (4 ^ b.q = 2 in a closed-world rule premise), misc,
                     object_layer (y = 1/x, sqrt, ln, x ^ 0.5 classes: all UNKNOWN, unchanged).
pkg_run.sh, pkg/     every approved package (35 files), --strict and default, --verbose,
                     before and after. *.answers.diff (proof-step lines dropped) are empty;
                     *.full.diff differ only in proof-step numbers, which vary from run to
                     run on the same code.
generated_before_fix.out
                     the generated test's cases run against b538c05: 526 of 5,760 wrong.
test_on_b538c05.out  tests/v1/test_t0_partial.py on the b538c05 tree: 17 of 25 tests fail.
pytest.out, bench.out, ci.out   CI steps with the fix; bench_b538c05.out: bench before (same times).
