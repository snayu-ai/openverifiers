# Approval packet 7: optics, waves, oscillations and rolling, 2026-11-29 (D-025, D-032, D-037)

For the founder. One signature, no written reply (D-037).

- **Part A:** what the signature approves.
- **Part B:** what I did under the gates, with no approval needed. It is listed
  so you can object.

## Part A: approved by your signature

### A1. Four physics libraries (v1 scope: optics and waves)

The v1 scope lists optics among the physics libraries, and none existed. Four
drafts move from `drafts/packages/physics/` to
`src/openverifiers/packages/physics/`:

| package | what it states | statements |
|---|---|---|
| `physics.optics` | Paraxial optics on one axis, by reduced vergence: spherical mirrors (facing a medium of stated index), thin lenses in air, spherical refracting surfaces, reduced distances (apparent depth), free travel | 4 laws, 7 definitions; 5 theorems |
| `physics.waves` | Harmonic waves on strings: the wave speed, and reflection and transmission at a junction of two strings at one tension | 3 laws, 5 definitions; 6 theorems |
| `physics.oscillations` | Small oscillations by the energy method: ω² I = κ from energy conservation | 1 law, 3 definitions; 1 theorem |
| `physics.rolling` | A uniform disk rolling without slipping: kinetic energy ¾ m v² | 4 definitions; 1 theorem |

**Context (D-035).** Each class is one context and says which:
- optics: one optical axis, one element or one stretch of medium, and one side
  of it;
- waves: one string segment and one junction;
- oscillations: one system with one coordinate;
- rolling: one disk on one fixed surface, at one instant.

A case joins contexts only through the classes. Each package's own tests also
include refusals:
- optics: a mirror whose radius is not twice its focal length, an index below 1,
  and light that comes to a focus exactly on the far plane of a transfer;
- waves: joined strings at different tensions, and a wavenumber that does not
  fit the wave speed;
- oscillations: energy that is not conserved;
- rolling: a spin that slips.

**Review.** A gold-blind reviewer read each library and case. Nothing was
blocking. I applied these notes:
- the mirror law now takes the medium's index;
- the thin lens must be in air;
- free travel and the one-tension joint are now `law`s, not definitions;
- each case's Reading states its assumptions.

The reviews are in each case's `faithfulness_review.json`.

**What it decides.** Three JEE Advanced 2025 problems, all formalized and
committed in Part B:

| problem | answer key | OV, default | OV, `--strict` |
|---|---|---|---|
| paper 2 physics Q6 (two mirrors and a slab) | A, B | A, B: solved | UNKNOWN |
| paper 1 physics Q7 (three joined strings) | A, D | A, D: solved | UNKNOWN |
| paper 1 physics Q1 (a disk rolling in a ring) | A | A: solved | UNKNOWN |

Each wrong option is REFUTED, with a counterexample at `{kernel}` trust. Each
true option is PROVEN by a solver unsat, so `--strict` reports UNKNOWN for it,
as the trust rules require.

**Known limits, documented in the packages:**
- Plane mirrors and plane surfaces (infinite radius) cannot be elements.
- A collimated source has no axial point.
- Thick lenses, aberrations, standing waves, damping and normal modes are
  unsupported.
- The optics theorems are proven by solver unsat, not at `{kernel}`: they are
  implications, and the certificate search does not yet handle implications.
  After this packet the kernel share is 55 / 76 (72%), still above the 60%
  needed by exit criterion 4.

## Part B: done under the gates (no approval needed; listed for you)

1. **The drafts and the three JEE cases** (`d5ac1ec`). The gate's dry run was
   "needs: nothing". Gold is unchanged: the answer list `list.json` was not
   touched. The three problems' `status.json` notes are replaced by `case.ov`,
   `answer.json` and the review.
2. **What I looked at and left:**
   - **Paper 1 physics Q10** (radiation between plates) stays UNKNOWN. The
     inner plates' temperatures need fourth powers in arithmetic progression,
     which have no rational solution, so the exact solver can never build an
     instance. This is engine work.
   - **Paper 1 physics Q5** (magnetic braking) needs the rule exp(ln u) = u in
     the trusted exact-arithmetic unit, and a reduction of K · (1/K) inside
     exp. It also needs an induction library. This is trusted-code work for a
     later packet.
   - **The chemistry cases** remain out of scope (2026-11-23 directive), and
     the math ones need v2 features.

## Numbers (on the staged state, `approval/packet7`)

| measure | before | after |
|---|---|---|
| tests | 750 pass | 755 pass, 1 skipped (the drafts parametrization is empty: no drafts remain); ruff and mypy clean |
| JEE Advanced 2025, default | 13 solved, 1 UNKNOWN, 16 unformalized | 16 solved, 1 UNKNOWN, 13 unformalized |
| JEE Advanced 2025, `--strict` | 10 solved, 4 UNKNOWN | 10 solved, 7 UNKNOWN |
| wrong answers | 0 | 0 |
| benchmark suites | 105 / 107; 101 / 107 `--strict`; false PROVEN 0 | unchanged |
| library theorems at `{kernel}` | 50 / 63 (79%) | 55 / 76 (72%) |
| trusted code | 2,144 / 2,300 | unchanged |
| gate dry run | | `needs: meaning` |
| `ov coverage` | 3 DRAFT entries | none |

**Test changes, all from the move:**
- `test_physics_optics`, `test_physics_waves` and `test_physics_oscillations`
  now read the approved paths without drafts;
- their JEE cases are solved with no provisional package, and under `--strict`
  they are UNKNOWN;
- `test_coverage` now expects no draft entries.

## To approve

In your own terminal:

```
cd ~/Work/snayu/research/research_root/openverifiers-approval-packet7
./scripts/founder_approve.sh packet7
```

It shows the staged change, asks y/N, makes one commit signed with your key,
and pushes `v1`.
