# OpenVerifiers capability coverage

OpenVerifiers never claims broad domain support from a few successful examples.
A capability is **supported** only when its package contains independently
reviewed gold cases and rejection cases, all checked in CI. Anything else is
either **partial** or **unsupported**.

**Approval.** A row marked **(draft)** rests on a library in `drafts/packages/`
that the founder has not approved (D-025). Its tests run in CI with drafts
loaded, and its results are provisional; `--strict` never loads it. It becomes
approved only when the founder signs the packet that moves it to
`src/openverifiers/packages/` (packet 6 approved the context-bound physics; the optics, waves and oscillation rows are drafts, for packet 7). The
machine-readable matrix is `coverage/capabilities.toml`; `ov coverage` prints
it and marks each draft entry.

## Coverage-contract rules

Every supported capability must state:

1. its input form and formal vocabulary;
2. the context every claim requires;
3. its allowed models and assumptions;
4. the result it returns when evidence, context, or a required transform is
   missing; and
5. positive, adversarial, and changed-context tests.

The checker must return `UNKNOWN` or reject an unsupported or incomplete
claim. It must never fill in a missing context implicitly.

## Initial matrix

| Area | Capability | Status | Contract and evidence |
|---|---|---|---|
| Mathematics | Exact algebra, units, finite object/geometry constraints and 2×2 linear systems | partial | Existing unit, object and geometry tests, and `math.linear`; syllabus coverage is not yet claimed. |
| JEE | 2025 answer-key benchmark (30 cases) | partial | At this checkout, strict mode proves 10, returns `UNKNOWN` for 4, cannot run 3 (their libraries are drafts, which strict mode never loads), and leaves 13 unformalized; it has 0 wrong answers. Draft-allowed mode solves 16 (3 of them provisional, on the optics, waves, oscillations and rolling drafts), has 1 `UNKNOWN`, and leaves 13 unformalized. Run `ov exam benchmarks/exams/jee2025 --strict` for the reproducible strict result. This is a benchmark, not a syllabus claim. |
| HSC-aligned Physics | Generated fixed-frame mechanics (11 cases) | partial | A generated concept suite (it counts toward no exit criterion) proves final velocity, one-dimensional and planar displacement, one-dimensional and planar fixed-frame Newton-law results, a projectile displacement under declared vertical gravity, impulse-based final velocity, fixed-frame work/energy, a two-body recoil result, fixed-axis torque, and uniform gravity under declared conditions. It is deliberately not presented as an official HSC paper, an answer-key benchmark, or broad HSC coverage. |
| HSC-aligned Mathematics | Generated matrices, 2×2 systems, quadratics, progressions, coordinate geometry and vectors (9 cases) | partial | A strict, generated concept suite (it counts toward no exit criterion) proves one determinant, one non-singular two-variable system, a repeated root, an other-root calculation, one stationary point of a quadratic, one arithmetic-progression sum, one coordinate section calculation, one non-parallel line intersection, and one scalar triple product. It is deliberately not presented as an official HSC paper, an answer-key benchmark, or broad HSC coverage. |
| Physics | One-dimensional fixed-frame Galilean kinematics | supported slice | `physics.frames`: every velocity, position and acceleration names its body, inertial frame and instant, and is single-valued there: two values make the scenario INCONSISTENT. It proves frame transforms and constant-acceleration motion (positive duration) only in one shared context. Inertial frames keep one relative velocity, opposite in reverse; a frame cycle blocks the transform. A rigid body is its centre of mass; a body point moves with it only when the body is declared nonrotating. |
| Physics | One-dimensional fixed-frame Newton’s second law | supported slice | `physics.fixed_mechanics` proves a net force from a positive mass and acceleration for one body, frame and instant, and turns a constant net force over an interval into a constant acceleration. A stated force that disagrees with m a is INCONSISTENT; mismatched frames and non-positive mass remain `UNKNOWN`. |
| Physics | One-dimensional fixed-frame momentum and impulse | supported slice | `physics.fixed_momentum` proves momentum from positive mass and velocity, and impulse from a constant net force. The impulse-momentum theorem (a consequence of Newton's second law, stated as a rule) gives the final momentum for the same body, frame, start and duration. Mixed frames and durations remain `UNKNOWN`. |
| Physics | One-dimensional fixed-frame work and kinetic energy | supported slice | `physics.fixed_energy` proves kinetic energy (½mv² for a particle or a nonrotating rigid body) and the work of a constant net force on a particle over its displacement. Work-energy is not stated: the final energy comes from the final velocity, so an inconsistent displacement is INCONSISTENT. A rotating rigid body's energy needs `physics.fixed_rotation`. |
| Physics | One-dimensional fixed-frame two-body impulse | supported slice | `physics.fixed_collisions` states an isolated pair of distinct bodies over an interval: equal and opposite net impulses (Newton's third law), final velocities and the conserved pair momentum in one frame. An external force over that interval contradicts the isolation (INCONSISTENT). A mixed frame remains `UNKNOWN`. |
| Physics | Scalar fixed-axis rigid-body rotation | supported slice | `physics.fixed_rotation` derives torque (τ = Iα), angular velocity (in rad/s, written s^-1) and kinetic energy ½Iω² about an axis at rest in an inertial frame. A nonrotating body has ω = 0; a stated spin contradicts it. One axis cannot be fixed in two moving frames. Results print in Hz and J: read rad/s and N m. |
| Physics | One-dimensional fixed-frame uniform gravity | supported slice | `physics.fixed_gravity` states free fall (gravity is the only force) over an interval: constant acceleration g in one frame, and the force m g by Newton's second law. Mixed frames and a missing mass remain `UNKNOWN`. |
| Physics | Two-dimensional fixed-Cartesian-frame kinematics | supported slice | `physics.fixed_plane` derives velocity and position by component in a Cartesian frame, its own type (no 1D rule applies in it), single-valued by component per context. Frame conversion needs declared parallel axes and a constant relative velocity; rotating bases and 3D remain `UNKNOWN`. |
| Physics | Two-dimensional fixed-Cartesian-frame Newton's second law | supported slice | `physics.fixed_plane_mechanics` derives both net-force components only from positive mass and both acceleration components at one subject, Cartesian inertial frame and instant. Mixed frames remain `UNKNOWN`. |
| Physics | Two-dimensional fixed-frame projectile kinematics | supported slice | `physics.fixed_projectile` turns declared vertical uniform gravity into zero horizontal and signed vertical constant acceleration, then reuses fixed-plane kinematics. It requires one named Cartesian inertial frame, a declared vertical y-axis, initial components, and an exact interval. Mixed frames remain `UNKNOWN`; launch-angle resolution, range/max-height solving, drag, and varying gravity remain unsupported. |
| Physics | Paraxial geometric optics on one axis **(draft)** | supported slice | `physics.optics` describes a beam at one side of one element by its reduced vergence (V x = 1 for the point it diverges from, x < 0 for a point it converges to, V = 0 collimated). It derives images for spherical mirrors (facing a medium of stated index), thin lenses in air and single spherical refracting surfaces, apparent depth as a reduced distance, and free travel over a reduced distance. A wrong radius, an index below 1, or light that focuses exactly on the far plane of a transfer is refused. Plane mirrors, thick lenses, aberrations and wave optics are unsupported. It decides JEE 2025 paper 2 physics Q6. |
| Physics | Harmonic waves on strings and junctions **(draft)** | supported slice | `physics.waves` derives the wave speed on a string (v² μ = T), and at a junction of two strings at one tension the reflected and transmitted signed amplitudes and wavenumbers, from displacement continuity and a massless joint. Reflection into a denser string is inverted; the transmitted wave never is. Different tensions at a joint are refused. Standing waves, fixed or free ends and energy are unsupported. It decides JEE 2025 paper 1 physics Q7. |
| Physics | Small oscillations by the energy method, and rolling disks **(draft)** | supported slice | `physics.oscillations` gives a one-angle system's frequency, ω² I = κ, from energy conservation between the release and the pass through equilibrium, for quadratic kinetic and potential energy (small angles) and simple harmonic motion. `physics.rolling` gives a uniform disk rolling without slipping on a fixed surface its kinetic energy, ¾ m v². Energy that is not conserved and a spin that slips are refused. Large amplitudes, damping, normal modes and other bodies are unsupported. Together they decide JEE 2025 paper 1 physics Q1. |
| Physics | General JEE/HSC Physics | unsupported | Needs topic-by-topic formal models and reviewed gold cases. |
| Agent gating | Tool/target policy plus hash-bound action intent | partial | A policy result identifies actor, arguments, repository/state/policy versions and evidence references. The policy version is the content hash of its transitive OV source closure plus its repository-contract profile; the Git collector hashes the committed revision, index, worktree and untracked files. The policy still decides only tool/target names; test evidence, semantic requirement checks and an executor are not yet mediated. |
| Agent requirements | Receipt-backed logical checklist | supported slice | `agent.checklist` (over the approved `agent.workflow`) can make a plan require named items and derives each missing item unless a receipt names that item and a declared change. `ready(plan)` requires both a policy-valid plan and a complete checklist. This checks formal links only: a host adapter must validate receipt identity and external evidence. |
| Agent gating | Repository-change contract gate | partial | `authorize_policy_repository_change` combines a bound policy decision and `check_repository_change`, re-collecting live Git state against a policy-owned `POLICY.requirements.json` contract; it authorizes only when both pass. The contract rejects stale intent, a changed contract hash, an agent-supplied weaker contract, an actor or branch outside policy, disallowed or wrong action arguments, missing required evidence kinds, missing required paths, forbidden paths, and changes outside declared paths. A policy can enable a narrow changed-file scan for private-key headers, AWS access keys, and GitHub tokens; it fails closed for oversized or unreadable files but does not claim to find all secrets. It may also require an exact argv test command and language-specific receipts for detected Python, JavaScript/TypeScript, CUDA, Markdown, or OV files; each receipt records argv, result and output hashes and must pass without changing that Git state. The MCP form accepts a receipt from an approved runner, but cannot authenticate raw JSON receipt origin by itself. The adapter does not interpret source or test semantics, sandbox its command, or execute the requested change. |

## Required test families

Every JEE/HSC and agent-gating topic must contain all of these before it is
advertised as supported:

- correct, independently checked examples;
- false-but-plausible claims that must not become `PROVEN`;
- missing-given and missing-context cases;
- invalid unit, type or scope combinations;
- changed assumption, model, frame, state or policy cases;
- held-out cases from a separate source or author.

For an external agent action, the suite also includes altered arguments after
approval, stale state, missing or forged evidence, retries/timeouts, concurrent
changes and direct-gate bypass attempts.

## Current safety boundary

`physics.frames` is deliberately only one-dimensional and inertial. It does
not support rotations, 2D/3D vectors, non-inertial frames, relativity, or
automatic frame conversion. A calculation across frames requires the named
`frame_velocity` bridge at the same instant; otherwise it is `UNKNOWN`.
Constant acceleration is also explicit and frame-bound; a measurement in one
frame cannot silently seed a calculation in another.

`RigidBody` and `BodyPoint` make the object-owner relationship explicit for
translation. They do not approximate rotation: without `nonrotating(body,
frame, instant)`, a point velocity is `UNKNOWN`.
