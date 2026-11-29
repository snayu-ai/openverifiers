# Approval packet 8: optics and waves corrections, and the coverage track, 2026-11-29 (D-025, D-032, D-037)

For the founder. One signature, no written reply (D-037).

- **Part A:** what the signature approves.
- **Part B:** what I did under the gates, with no approval needed.

## Why this packet exists

Packet 7's report did not say that the gold-blind reviewer had read `physics.optics`
and `physics.waves` before I edited them, and without their test blocks. The reviewer
read them again as signed, and found the corrections below. The same reviewer then read
the corrected text. Both reviews were by hand; I checked the main claims with the engine.

## Part A: approved by your signature

### A1. Corrections to two signed libraries

| file | change | why |
|---|---|---|
| `physics.optics` | `RefractingSurface` gains `invariant curved: radius != 0` | **a defect:** with radius 0 the engine refuted a true statement ("equal indices do not bend light") at `{kernel}` |
| `physics.optics` | `RefractingSurface` gains `theorem same_index` | states that fact; now PROVEN at `{kernel}` |
| `physics.waves` | `law joined` becomes `law one_tension` and `invariant one_frequency` | equal frequency follows from continuity, so it is not a law |
| both | comments corrected (the gate sees `invariant in_air` as moved) | placement and precision only |
| both | 6 new test blocks, and 3 new theorem queries | zero radius, immersed mirror, lens outside air, negative distance, reflected wavenumber, different frequencies; `same_index`, `transmission_ratio`, `upright_into_rarer` |

With `curved` or `one_frequency` removed, the matching new tests fail, so they test the
fixes. Still untested: an axial point on its own, a mirror index below 1, a diverging
lens, travel past a focus, a concave refracting surface, and `amplitude_in > 0`.

After its second look I renamed one test ("facing a medium" for "under a medium", the
reviewer's own note) and added one header line per file. Nothing else changed.

### A2. Masterplan MP-1.7, decision D-038

The founder asked again on 2026-11-29 for HSC, IGCSE, A-level and O-level coverage, and for
tool-call gating and requirement satisfaction. v1's exit criteria name one exam tier and no
gate that blocks. D-038 adds a coverage track beside the v1 exit and leaves the exit criteria
as they are:

- **Exam tiers (v1.1):** Cambridge A-level 9702, 9701, 9709 and IGCSE 0625, 0620, 0580, 0610,
  10 problems each, from official papers and mark schemes; HSC and NDC Quiz when papers exist.
  Lists are drawn mechanically, gold first and alone, problems paraphrased. Biology is reported
  as unsupported until it has a library.
- **A gate that blocks (v1.1):** a local executor and agent hook that run a call only when it is
  authorized; rules over argument values; a requirement list with a verdict naming what is
  missing; tests not written by the builder. Enterprise integrations stay in v5.

D-038 starts no v2 work. Signing it makes these tiers part of the plan; leaving it out of scope
means declining this packet, and I would restage A1 alone.

## Part B: done under the gates (listed for you)

1. **`fa28ac8`:** p2q6's Reading claimed that the two-reflection return covers every image on S.
   That was false (three reflections also can), so the Reading now says which images count. Comments
   only; the options are unchanged (A, B). The reviews are in the two `faithfulness_review.json` files.
2. **Not applied:** tying p2q6's mirror index to the air gap. It means the same thing and takes
   the case from 20 s to over two minutes.
3. **Disclosures that packet 7 left out:** I had seen the official answers when I wrote its three JEE
   cases; the five lines added to the trusted checker in `45224ab` had my tests and the mutation
   sweep, but no independent review. They still have none.

## Numbers

Full suite, benchmarks and JEE were run on these library changes over `0ad1c05`, before the header
lines and the masterplan change; the library and JEE tests are run again on the staged state.

| measure | v1 | with this packet |
|---|---|---|
| tests | 757 pass, 1 skipped | 757 pass, 1 skipped; ruff and mypy clean; tests/v1 coverage 98% |
| JEE Advanced 2025, default | 16 solved, 1 UNKNOWN, 13 unformalized, 0 wrong | unchanged |
| JEE Advanced 2025, `--strict` | 10 solved, 7 UNKNOWN | unchanged |
| benchmark suites | 105 / 107; 101 / 107 `--strict`; false PROVEN 0 | unchanged |
| library theorems at `{kernel}` | 58 / 76 (76%) | 59 / 77 (76%) |
| trusted code | 2,149 / 2,300 | unchanged |
| gate dry run | | `needs: meaning` |

No test file changes. The new tests are in the two packages.

## To approve

In your own terminal:

```
cd ~/Work/snayu/research/research_root/openverifiers-approval-packet8
./scripts/founder_approve.sh packet8
```

It shows the staged change, asks y/N, makes one commit signed with your key, and pushes `v1`.
