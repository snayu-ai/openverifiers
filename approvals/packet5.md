# Approval: packet 5, Parts A and B (blob 0cd62c18c362)

packet-hash: 0cd62c18c362
title: packet 5 A-B: MP-1.5 (D-035, D-036); math.linear, math.coordinate, math.matrices, math.progressions, agent.checklist
trailers: meaning
ratifies:

Prepared by the agent on the branch `approval/packet5`. The changes are staged
and nothing is committed. Approve by running
`./scripts/founder_approve.sh packet5` in your own terminal, in the folder of
the `approval/packet5` worktree. It makes one commit signed with your key
(D-032).

The packet is `reports/APPROVAL_PACKET_2026-11-28_packet5.md`. Part C (the
physics drafts) is held for rework, and Part D needs a written reply; neither
is in this commit.

## Summary

**Approved by this commit:**
- **Part A (MASTERPLAN MP-1.5).** §6.5 and D-035: context-bound claims.
  D-036: the records of status, generated concept suites, and exam answer
  lists as gold.
- **Part B (27 statements, two review rounds, none open).** Five packages move
  from `drafts/packages/` to `src/openverifiers/packages/`:
  - `math.linear`: LinearSystem2, 5 statements;
  - `math.coordinate`: LineIntersection, 5;
  - `math.matrices`: Matrix2 and InvertibleMatrix2, 7;
  - `math.progressions`: arithmetic progressions with an integer index, 4;
  - `agent.checklist`: the receipt-backed checklist, 6. An empty checklist is
    never complete.

`math.core` and `agent.workflow` are unchanged; the new packages import them.

**Not in this commit:** Part C (the 10 physics drafts, held for rework) and
Part D (written reply). Nothing is ratified: the rebuilt history passes the
gates with no violation.

## Checks run by the agent on this staged state

- **Full test suite:** 737 passed. ruff and mypy are clean.
- **Test changes, all from the move:**
  - `test_math_coordinate` and `test_math_progressions` read the approved
    paths;
  - `test_workflow`, `test_targets` and `test_sdk` no longer load drafts, and
    the receipt test is back to `--strict` with no draft package;
  - `test_hsc_math_benchmark` is back to `--strict`, where all 9 are solved;
  - `test_coverage`: 10 draft entries, all physics.
- **`ov check`:** every expectation of the five packages holds.
- **Gate dry run:** `needs: meaning` (36 meaning lines).
- **Kernel share:** 50 / 63 library theorems at `{kernel}` (79%).
