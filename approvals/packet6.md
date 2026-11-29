# Approval: packet 6, Part A (blob 28455bcd5064)

packet-hash: 28455bcd5064
title: packet 6 A: ten context-bound physics packages (D-035); MP-1.6 (D-037)
trailers: meaning
ratifies:

Prepared by the agent on the branch `approval/packet6`. The changes are staged,
and nothing is committed.

**To approve:** run `./scripts/founder_approve.sh packet6` in your own
terminal, in the folder of the `approval/packet6` worktree. It makes one commit
signed with your key (D-032).

The packet is `reports/APPROVAL_PACKET_2026-11-29_packet6.md`. It needs no
written reply. Part B lists work done under the gates, for you to see.

## Summary

**Approved by this commit:**

- **A1: 48 statements, from two gold-blind review rounds.** None is open. Ten
  packages move from `drafts/packages/physics/` to
  `src/openverifiers/packages/physics/`:
  - `physics.frames`;
  - `fixed_mechanics`, `fixed_momentum`, `fixed_collisions`, `fixed_energy`;
  - `fixed_gravity`, `fixed_rotation`;
  - `fixed_plane`, `fixed_plane_mechanics`, `fixed_projectile`.
- **A2: MASTERPLAN MP-1.6.** It adds D-037, which records the founder's
  delegation and the written decisions settled by it.

The frame-less approved physics packages are unchanged. Nothing is ratified.

## Checks run by the agent on this staged state

- **Tests:** the full suite passes, with 744 passed and 1 skipped. The skipped
  test is the drafts parametrization, which is empty because no drafts remain.
  ruff and mypy are clean.
- **Test changes, all from the move:**
  - the ten `test_physics_*` files read the approved paths under `--strict`;
  - `test_hsc_kinematics_benchmark` now runs under `--strict`, where all 11
    cases are solved and none is provisional;
  - `test_coverage` now expects no draft entries.
- **Benchmarks:** 105 / 107 default and 101 / 107 `--strict`, with false
  PROVEN 0.
- **JEE:** 13 solved by default and 10 under `--strict`, with 0 wrong.
- **Gate dry run:** `needs: meaning`.
- **Trust:** the trusted code base (TCB) is 2,144 / 2,300 lines. The kernel
  share is 50 / 63 (79%).
