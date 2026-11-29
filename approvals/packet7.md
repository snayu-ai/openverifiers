# Approval: packet 7, Part A (blob 1e2c61b48396)

packet-hash: 1e2c61b48396
title: packet 7 A: physics optics, waves, oscillations and rolling (v1 scope)
trailers: meaning
ratifies:

Prepared by the agent on the branch `approval/packet7`. The changes are staged,
and nothing is committed.

**To approve:** run `./scripts/founder_approve.sh packet7` in your own
terminal, in the folder of the `approval/packet7` worktree. It makes one commit
signed with your key (D-032).

The packet is `reports/APPROVAL_PACKET_2026-11-29_packet7.md`. It needs no
written reply (D-037). Part B lists work done under the gates, for you to see.

## Summary

**Approved by this commit:**

- **A1: four physics libraries: 8 laws, 19 definitions and 13 theorems.** Each had a
  gold-blind review with no blocking issue. They move from
  `drafts/packages/physics/` to `src/openverifiers/packages/physics/`:
  - `physics.optics`: paraxial mirrors, thin lenses, refracting surfaces,
    reduced distances;
  - `physics.waves`: string wave speed, and reflection and transmission at a
    junction;
  - `physics.oscillations`: the energy method, ω² I = κ;
  - `physics.rolling`: a uniform disk rolling without slipping.
- They decide three JEE Advanced 2025 problems (paper 2 physics Q6, paper 1
  physics Q7 and Q1): solved by default, UNKNOWN under `--strict`, 0 wrong.

Nothing is ratified, and no gold changes.

## Checks run by the agent on this staged state

- **Tests:** the full suite passes, with 755 passed and 1 skipped (the drafts parametrization, empty because no drafts remain). ruff and mypy are clean.
- **Test changes, all from the move:** the three `test_physics_*` files read
  the approved paths without drafts, and `test_coverage` expects no draft
  entries.
- **JEE:** 16 solved by default and 10 under `--strict`, with 0 wrong.
- **Benchmarks:** 105 / 107 default and 101 / 107 `--strict`, with false
  PROVEN 0.
- **Trust:** the trusted code base (TCB) is 2,144 / 2,300 lines. The kernel
  share is 55 / 76 (72%).
- **Gate dry run:** `needs: meaning`.
