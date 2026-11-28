# Approval packet 6: context-bound physics, 2026-11-29 (D-024, D-032, D-035)

For the founder. On signing packet 5 you wrote: "You are the chief developer.
Build it to your best idea." This packet asks for one signature and no written
reply. It covers two things:

- **Part A:** what the signature approves.
- **Part B:** what I did under the gates, with no approval needed. It is listed
  so you can object.

## Part A: approved by your signature

### A1. Ten context-bound physics packages (48 statements)

The ten drafts that packet 5 held move from `drafts/packages/physics/` to
`src/openverifiers/packages/physics/`. They are:
- `physics.frames`;
- `fixed_mechanics`, `fixed_momentum`, `fixed_collisions`, `fixed_energy`;
- `fixed_gravity`, `fixed_rotation`;
- `fixed_plane`, `fixed_plane_mechanics`, `fixed_projectile`.

The 48 statements are 5 laws, 2 axioms and 41 definitions. They are the first
libraries under D-035: every quantity names its body, its frame and its
instant.

**What changed since packet 5 (each item answers the first review):**

- **Conflicts block.** Every quantity has one value per body, frame and
  instant. Planar quantities have one value per component. Two values make the
  scenario INCONSISTENT; they are never both used. (Before, a conflict was
  flagged and both values were used.)
- **Frames.**
  - Inertial frames keep one relative velocity, and it is opposite in reverse.
    So these are INCONSISTENT:
    - frames that accelerate relative to each other;
    - a contradictory reverse pair;
    - a frame moving relative to itself.
  - A frame cycle now blocks the transform at once. Before, inference ran until
    the 60 s budget ran out.
- **Planar frames.** `CartesianFrame` is its own type, so no 1D rule applies in
  a plane.
- **Bodies.** `Body` is the base type, with three kinds:
  - `PointObject`, a particle;
  - `RigidBody`, observed through its centre of mass;
  - `BodyPoint`, one point of a rigid body.
- **Kinetic energy.** It is ½mv² for a particle or a rigid body that does not
  rotate, and ½Iω² about a fixed axis. In any other case it is unknown.
  - `nonrotating` contradicts any spin.
  - One axis cannot be fixed in two frames that move relative to each other.
- **Units.**
  - Angular rates are a new type, `AngularVelocity`, written s^-1 and meaning
    rad/s.
  - Every interval must have a positive length.
- **The impulse pair.** It states that the two bodies are isolated. A force
  from outside the pair during the interval contradicts that. The two bodies
  must be different.
- **Labels.**
  - `law` is used only for Newton's second law (in its three forms) and his
    third law.
  - Work–energy and the weight law are no longer stated, because they follow
    from Newton's second law.
  - Impulse–momentum and τ = Iα are consequences that the rules cannot derive.
    They are `axiom`s, and each comment says so.

**Review.** A gold-blind reviewer did two rounds and found no false formula.
- Round 1 raised 8 cross-file issues. I fixed them all, or documented them
  below.
- Round 2 found one regression: a nonrotating body on a fixed axis had lost
  ω = 0. I fixed it and added a test.

**Known limits, documented in the packages:**
- Constant-acceleration intervals that overlap but start at different times are
  not compared.
- Relative frame velocities are not composed: A in B and B in C are not checked
  against A in C.
- A consistent reverse pair (8 and −8) is treated as a cycle and blocks the
  transform. State each relative velocity once.
- Results print an angular rate as Hz and a torque as J. Read them as rad/s and
  N m. A Hz value is taken as rad/s, so input in revolutions per second must be
  multiplied by 2π first.
  - The display cannot change without your gold approval, because
    `chemistry/pseudo_first_order_rate` expects the text "10 Hz".

The frame-less approved packages (`physics.mechanics` and the others) stay
approved and marked frame-less, as D-035 says.

### A2. MASTERPLAN MP-1.6: D-037

D-037 records your delegation, and the open written decisions it settles. Each
one takes the option I recommended:

| question | decision |
|---|---|
| Packet 4 D1, the nightly schedule | (a) `nightly.yml` copied to `main`; the job tests `v1`. Done: the schedule is active |
| Packet 4 D2, macOS 3.11 | kept on the nightly run only |
| Packet 4 D3, the D-033 deviation | accepted: `raw/formula.py` 449 / 450, total 2,144 / 2,300 |
| Packet 5 D1, `targets` and `planning` | (a) untrusted v1 tooling: bounded, not the v2 prover |
| Packet 5 D2, the repository contract | (a) v1, as the agent.workflow guardrail; the credential-owning executor is v5 |
| Packet 5 D3, derived predicates | (a) done: `derived` and error E210 (Part B) |
| Packet 5 D4, agents and the library | (a) done: the commit-msg hook and AGENTS.md (Part B) |
| Packet 5 D5, Codex's branches | (a) kept locally as the record |

D-037 also sets the standing rule for later work. Within the masterplan, and
without asking you, I act on my own recommendations wherever no approval is
needed. Library meaning, gold and the masterplan still change only with your
signature (D-032 is unchanged). I gather those changes into packets that need
only a signature.

## Part B: done under the gates (no approval needed; listed for you)

Each item passed the gold and meaning gates as "needs: nothing". TCB is still
2,144 / 2,300.

1. **Derived predicates, error E210** (`2380b7a`, `3b8fb46`).
   - **The problem.** A scenario could state `ready(p)` or `permitted(t, x)` as
     a fact, and so skip the gate's receipts and approvals.
   - **The fix.** A `derived` predicate is concluded only by its own package's
     axioms. Stating one is E210, whether it comes from a fact, an assumption,
     an imported state or another package.
   - **Where.** `agent.workflow` and `agent.checklist` mark their granting
     predicates `derived`. No axiom changed, and every verdict stayed the same.
2. **Subtype parameters** (`d1ddb58`).
   - **The problem.** A rule for `o: PointObject` also fired for a `RigidBody`,
     because a parameter's type was checked only statically.
   - **The fix.** Lowering now adds an `ov.isa` premise for such a parameter.
   - **Effect on approved results.** None: no approved package declares a
     subtype.
3. **A local guard for agents** (`1674cd6`). The `.githooks/commit-msg` hook
   runs the gate's dry run. It refuses a commit that changes library meaning or
   gold without the approval trailer. AGENTS.md states the rules.
4. **The nightly CI run** is on `main` (`6433171`), with nothing else changed
   there.

## Numbers (on the staged state, `approval/packet6`)

| measure | value |
|---|---|
| tests | 744 pass, 1 skipped (the drafts parametrization is empty: no drafts remain); ruff and mypy clean |
| benchmark suites | 105 / 107 default; 101 / 107 `--strict`; false PROVEN 0 |
| JEE Advanced 2025 | 13 solved default, 10 `--strict`; wrong 0 |
| generated HSC kinematics suite | 11 / 11 solved under `--strict`; none provisional |
| trusted code | 2,144 / 2,300 |
| library theorems at `{kernel}` | 50 / 63 (79%); the physics packages add rules, not theorems |
| gate dry run | `needs: meaning` |
| `ov coverage` | no DRAFT entry left |
| CI streak (D-034) | 13 / 20 green before this packet; the nightly run now adds one a day |

After you sign, v1 has one open exit criterion, the CI streak (criterion 6).

## To approve

In your own terminal:

```
cd ~/Work/snayu/research/research_root/openverifiers-approval-packet6
./scripts/founder_approve.sh packet6
```

It shows the staged change, asks y/N, makes one commit signed with your key,
and pushes `v1`.
