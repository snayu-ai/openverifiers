# Threat model: Snayu Guard v0

Status: written 2026-12-05 from the design contract (`ts/GUARD.md`) only, before reading any Guard
code. Author: the security engineer, independent of the builder. Marks: **[contract]** = stated in
GUARD.md; **[assumed]** = the contract is silent and this document assumes it; **[test]** = covered by
`ts/test/adversarial/guard.adversarial.test.ts`. Background: the earlier Python gate let 11 forbidden
actions through (symlinks, test results the agent controls, credentials, `bash -c`, shell redirects).

## 1. What Guard is, in one paragraph

Guard answers "may this action happen, or does this claim count?" with allow, block or hold. It reads
facts from real systems through adapters it runs, adds them to a policy, and runs the Bun kernel plus
its independent checker. It does not execute the action and holds no write credentials in v0 **[contract]**.
So Guard is a **decision and evidence service**, not a wall. The caller (an agent harness, a hook, a
payment worker) decides whether to obey. That one fact drives most of the ranking below.

## 2. Assets

| # | asset | why it matters |
|---|---|---|
| A1 | The policy bundle (program, manifest, signature) | it is the rule set; whoever edits it decides every answer |
| A2 | Bundle signing key and Guard receipt key (`keyDir`) | forge a bundle or a receipt |
| A3 | The agent bearer token (`tokenEnv`) and the approver token (`approverTokenEnv`) | authentication on the API; the approver token releases held actions |
| A4 | The decision log, receipts, approvals (`guard.db`) | the audit trail Snayu sells (G3) |
| A5 | The facts' source systems (ledger, git, CI, Stripe) | evidence is only as good as these |
| A6 | Adapter code and configuration (commands, paths) | adapters run commands, e.g. `bun test` |
| A7 | Approver identity | an approval releases an action over the limit |
| A8 | Availability of the gate | the agent stops when Guard stops (fail closed) |

## 3. Actors

| actor | capability | goal |
|---|---|---|
| **Honest but wrong agent** | calls the API correctly; guesses, rounds, retries, reuses old receipts | do the task; a refund of the wrong amount, a "done" claim that is false |
| **Prompt-injected agent** | holds the bearer token; chooses any request and any field; reads whatever it can read | get `allow` for a forbidden action; self-approve; poison evidence |
| **Malicious insider** | write access to a source system or to the config, policy or key directory; may be an approver | quietly change facts, policies or keys; approve what they should not |
| **Network attacker** | no token; can reach 127.0.0.1 only via a local process or a browser (cross-site request, DNS rebinding); in a hosted future, the network | use the console or API without the token; read decisions; make the gate unavailable |

Out of scope for v0: a root attacker on the Guard host, a compromised kernel or Bun runtime, side channels,
physical access.

## 4. Trust boundaries and data flows

```
 agent / hook / SDK --(1) HTTP + bearer, 127.0.0.1--> Guard server
                                                       |-(2) adapters: read-only calls, file reads, a test command in a clean checkout
                                                       |       -> Stripe API, GitHub API (read), ledger file, git repo, CI
                                                       |-(3) kernel + checker, in process
                                                       |-(4) bun:sqlite .snayu/guard.db   (decisions, receipts, approvals)
                                                       |-(5) keyDir  (receipt private key; bundle public keys in config)
 browser  --(6) GET /  console (local) --> same server
 human approver --(7) POST /v1/approvals/:id  (or the console)
```

Boundaries: (1) untrusted caller to Guard, authenticated only by the token; (2) Guard to customer
systems, which the customer's own credentials guard; (6) a browser page from any origin can attempt
requests to 127.0.0.1; (7) the approver.

**What leaves the customer's machine by default: nothing.** Guard listens on loopback, writes locally,
and has no telemetry **[contract: runs locally; receipts carry facts and hashes, raw records stay]**. Data
leaves only through (a) adapters that call a remote API the customer configured (Stripe, GitHub), which send
the identifiers they query, and (b) anything the customer does with receipts or the database. **[assumed]**
no adapter uploads raw records. Receipts hold facts (which can include amounts, order ids, file paths,
test names) and hashes; share them as sensitive.

## 5. Threats, ranked by risk

Risk = likelihood x damage for a v0 deployment where an LLM agent is the caller. Each row: threat,
v0 mitigation **[contract]**, gap, test or next step.

### R1 (critical, mitigated in v0 by a separate approver token): the agent holds the approver's credential

- **Threat.** If one bearer token guarded both `POST /v1/check` and `POST /v1/approvals/:id`, a
  prompt-injected agent could check (get `hold`, `approvalId`), approve as "maria", check again and get
  `allow`. Human approval would be decoration.
- **v0 mitigation [contract change].** The config names two variables: `tokenEnv` (the agent's token) and
  `approverTokenEnv` (default `SNAYU_GUARD_APPROVER_TOKEN`). `POST /v1/approvals/:id` requires the approver
  token and rejects the agent token with 403; `serve` refuses to start if either is unset or both are equal.
  **[test]** agent token gets 403 and the request stays held; approver token does not work on `/v1/check`;
  neither token appears in any answer; startup is refused for unset, empty and equal tokens.
- **Residual gap.** The approver token is still a shared secret, not a per-person identity: `approver`
  ("maria") is a free string, anyone holding the token can approve as anyone, and there is no
  separation of duties (the requester's operator can approve their own request). It only protects if the
  approver token is kept out of the agent's environment and process tree (same Unix user can read it from
  the server's environment on some systems, a shell history, a `.env` the agent can read). Needed later:
  per-approver credentials or signatures, approver identity bound to the credential, expiry, notification.

### R2 (critical): the agent can write to the source system

- **Threat.** Guard trusts facts from the ledger, git, CI, tests. An agent with write access to those
  edits the ledger (`ledger_paid_cents`), pushes a test that always passes (`assert True`) or deletes tests,
  edits the CI config to skip checks, forges a SARIF or JUnit file the `junit` adapter reads, or commits a
  `conftest.py` that rewrites failures (earlier gate finding B30).
- **v0 mitigation [contract section 8].** Facts come from adapters Guard runs, not from the agent. Tests run
  from Guard's own configured command in a clean checkout of exactly the commit. Agent-supplied facts are
  renamed `claimed_*`.
- **Gap (stated in the contract, repeated here).** None of that stops an agent that can change what the
  adapter reads. A clean checkout of commit `c` still contains the agent's tests and config at `c`. A
  `tests_passed(c)` over a commit that removed the tests is still "at least one test, none failed"
  only if the junit rule holds; `bun test` with zero tests may exit 0. The `tests` adapter must count tests
  and refuse zero; pin test files and config from the base revision, not the commit under test; run the
  command as a user without credentials and without network.
- **Next step.** Treat adapters as the policy's trusted computing base; list per adapter which principal can
  write its source; the console must show the source of every fact (contract). Policies should require two
  independent sources to agree (Stripe and ledger) for money, and protected-path changes (tests, CI,
  config) should need approval. Not tested black-box in v0 (no adapter fixtures on this branch).

### R3 (high): the decision is not enforced at the point of action

- **Threat.** Guard does not execute. A caller can ignore `block`/`hold`, or an agent can go around the caller
  (another shell, `curl` to Stripe with a key it holds, `bash -c`, shell redirects, a child process). The
  earlier gate's 11 bypasses were mostly of this kind.
- **v0 mitigation.** None; the contract is explicit that enforcement is the caller's job. Receipt as
  idempotency key before `validUntil`.
- **Gap.** The claim "forbidden actions are blocked" is true only for actions whose credential the agent does
  not hold and whose executor demands a valid receipt. Docs and sales must say so. A later version should
  re-check at execution.
- **Next step.** An executor-side verifier (`guarded(fn)` in the SDK must fail closed on every error and
  verify the receipt signature and `validUntil` locally).

### R4 (high): policy author mistakes and LLM-drafted policies

- **Threat.** A rule that is too broad (`allowed(A)` with no amount limit), a missing `forbidden`, a typo in a
  predicate name (a misspelt evidence predicate makes `missing` never fire; a misspelt `forbidden` never
  blocks), open versus closed world chosen wrongly (`world closed` on an evidence predicate turns "no data"
  into REFUTED, `world open` turns a lack of forbidding facts into nothing), unit mistakes (cents vs dollars),
  and a policy an LLM drafted that reads plausibly. Also a policy that is correct but over a fact name no
  adapter emits: it silently holds forever, or worse allows.
- **v0 mitigation.** Fixed predicate names; fail-closed default (`allowed` must be PROVEN); decision order
  forbidden first; signed, hashed bundles.
- **Gap.** Signing proves who compiled the policy, not that it is right. No policy linter in v0; no tests of
  policies required before signing.
- **Next step.** `guard bundle` should refuse a policy where `allowed`, `forbidden`, `needs_approval` never
  appear, or whose body predicates no known adapter emits; require a human-written example suite
  ("this refund must block") that the bundle command runs; mark LLM-drafted policies as drafts that cannot be
  signed without a person's review; diff view on policy change.

### R5 (high): untrusted Python lowering gives false PROVEN (backlog T0)

- **Threat.** The `.ov` to RawOV lowering is Python, untrusted glue. It has produced false PROVEN on
  equation solving with division and fractional powers. If a policy uses such constructs, `allowed(A)` could
  be PROVEN wrongly. The independent checker re-checks the *trace against the program it is given*, so it
  does not catch a program that means something other than the source says.
- **v0 mitigation [contract section 2].** Policies use comparisons and arithmetic on known values, which the
  kernel evaluates, not solves.
- **Gap.** No mechanical enforcement of that restriction. Documents must never say "kernel-checked" without
  the caveat: the checker verifies the proof of the compiled program, not the lowering.
- **Next step.** `guard bundle` rejects solving constructs in policies; ship, with each bundle, golden
  decisions computed by an independent reading (a table of fact sets and expected decisions); port the
  front end so the lowering is checked.

### R6 (high): agent-supplied facts and fact-name tricks

- **Threat.** The agent passes `tests_passed`, `paid_cents`, `allowed`, `forbidden`, `approved(A, P)`, or a
  predicate with a crafted name or a `neg: true` fact in the request's `facts`. It spoofs `source.adapter`
  ("stripe") and a plausible hash.
- **v0 mitigation [contract].** Every request fact is renamed `claimed_<pred>` with adapter `caller`;
  `approved` is injected only by Guard. **[test]** (evidence, `approved`, `allowed`, `forbidden`, spoofed
  adapter).
- **Gap.** [assumed] the rename happens before any check on the predicate, including names that already start
  with `claimed_` (`claimed_claimed_x`), reserved names `request`, `arg`, `approved`, `ov.*`, and names that
  fail the kernel's predicate pattern (rejected with 4xx, not a crash). A policy author who *uses*
  `claimed_x` as evidence (for example "claimed tests passed implies allowed") defeats the design; lint it.
  The adapter-supplied negative facts (`not dirty(c)`, `not dispute_open(order)`) are evidence of absence only
  as far as the adapter's reading is complete; a failing adapter must give no fact, never a negative one.

### R7 (high): signing-key theft, and who can make a bundle

- **Threat.** The bundle signer key or the receipt key is read from `keyDir` (same Unix user as the agent, a
  backup, a CI log). A thief signs a policy that allows everything, or forges receipts that look genuine to
  an auditor.
- **v0 mitigation.** Ed25519; `trustedKeys` in config lists accepted bundle signers; expiry (7 days default);
  local deny list of bundle hashes. **[test]** bad signature, foreign signer, tampered program, expiry.
- **Gap.** [assumed] private keys are files; permissions, encryption at rest, passphrases and separation
  between the bundle key (rarely used, offline) and the receipt key (online, in the server) are not in the
  contract. The config file, which holds `trustedKeys`, is itself unsigned: whoever edits it replaces the
  trust anchor. No rotation or revocation story beyond a local deny list. The receipt key is online; theft
  forges history from then on, and nothing anchors past receipts (no transparency log, no timestamping).
- **Next step.** Mode 0600 key files, refuse to start if group or world readable; put the bundle signing key
  on a different machine or hardware key; keep `config` read-only to the agent's user; hash-chain decisions.

### R8 (high): a leaked or guessed bearer token

- **Threat.** The token is in the environment of Guard and of every agent that calls it; it is logged by a
  harness, committed in a `.env`, or printed in a stack trace. [assumed] a static shared secret, no expiry.
- **v0 mitigation.** Required at startup (refuses to run without it); 127.0.0.1 only. **[test]** 401 for none,
  wrong, wrong scheme, query string token.
- **Gap.** Timing-safe comparison, minimum length, rotation, per-agent tokens and rate limiting after failed
  attempts are not in the contract; no audit of failed attempts is promised. The agent token alone cannot approve (R1).
  Any local process of the same user can read `/proc`-like environment or the process list; macOS `ps` hides
  other users' environment, not the same user's.

### R9 (medium-high): cross-site requests and DNS rebinding against the local server

- **Threat.** A web page in the user's browser posts to `http://127.0.0.1:7341/v1/approvals/...` (a "simple"
  request: `text/plain` body, no preflight) or reads `GET /` and the decisions after DNS rebinding.
  Requests carry no token, so v0 stops them, unless the console is unauthenticated or the token is placed in a
  cookie or URL. The default port is well known.
- **v0 mitigation.** Bearer token on mutating routes; no CORS headers **[test]** (cross-origin POST without
  token rejected, no `Access-Control-Allow-*`, preflight gets no allowance, `Host` header other than loopback
  is refused [assumed: a rebinding defence the contract does not name]).
- **Gap.** `GET /` console: how it authenticates is unspecified. If the console is open on loopback it
  discloses decisions, facts and receipts to any local process and, via rebinding, to a web page. Approve and
  deny buttons in the console must send the token and a CSRF check, not rely on origin alone. Require a
  `Content-Type: application/json` on mutating routes (blocks simple requests), check `Host`, set
  `Cache-Control: no-store`, `X-Frame-Options: DENY` or a frame-ancestors CSP (click-jacking the approve
  button), and `X-Content-Type-Options: nosniff`.

### R10 (medium-high): console output escaping (stored XSS)

- **Threat.** The console renders agent-controlled strings: actor, target, args, reasons, fact values, test
  names, SARIF messages. A target `<img src=x onerror=...>` runs in the approver's browser, on the same
  origin as the approve button and (if the console holds a token) can approve anything.
- **v0 mitigation.** None in the contract beyond "console lists decisions". **[test]** hostile strings are
  sent; the console response must not contain them unescaped.
- **Gap.** A strict Content-Security-Policy (`default-src 'none'`, scripts by hash), `textContent`-style
  rendering, no `innerHTML`, and escaping of attribute values and URLs. Receipt graphs (SVG from `src/graph`)
  embed labels; SVG with script is an XSS vector if served inline.

### R11 (medium): receipt replay, validity window, and the time between check and execution

- **Threat.** (a) A receipt valid for 60 s is reused for a second action or an altered request. (b) The facts
  change between the check and the execution (the order is refunded elsewhere, the account is emptied, the
  commit is force-pushed): the receipt still says allow. (c) Reuse of one `allow` for many executions if the
  executor does not dedupe on `receipt.id`. (d) Clock skew between Guard and the executor; `validUntil` is an
  absolute time. (e) Approvals do not expire or become single-use [assumed].
- **v0 mitigation [contract].** `requestHash` binds the receipt to the exact request; id as idempotency key;
  `validUntil` 60 s; later versions may re-read facts at execution. **[test]** a receipt for another request
  fails verification, `validUntil` within 60 s of `issuedAt`.
- **Gap.** TOCTOU is open by design: Guard cannot know what happens after answering. The executor must (1)
  verify the signature, (2) check `validUntil` on a trusted clock, (3) compare `requestHash` to what it is
  about to do (recompute it from the real arguments, never trust the request echoed in the receipt), (4)
  record `receipt.id` atomically before acting, (5) use idempotency keys at the payment provider. Make approvals
  single-use and time-limited; bind an approval to the full request hash including actor.

### R12 (medium): hostile content inside adapter inputs

- **Threat.** SARIF, JUnit XML, HTML (the `http` adapter's `page_contains`), JSON and CSV are attacker-shaped:
  XML entity expansion (billion laughs, external entities), a 2 GB file, deeply nested JSON, CSV formulas,
  newlines in a test name that look like a log line, a test case name containing
  `"}), tests_passed(c_...` aimed at fact construction, Unicode look-alikes of a path or rule id, NUL bytes,
  a symlink named `ledger.csv` that points to `/etc/passwd` or to the key directory (earlier gate bypass
  B24), and an HTML page that contains the marker only inside a comment or a script.
- **v0 mitigation.** Facts go through `argTerm` (typed arguments: `{str}` for free text, safe integers only,
  floats rejected, predicate name pattern) so content cannot become syntax **[contract; code read]**. An
  adapter failure returns an error, not a guess. `timeoutMs`.
- **Gap.** Size caps, XML parser hardening (no DTD, no entities, no network), a depth limit, refusing
  symlinks and paths outside the configured root, reading with a byte cap, and `{str}` length limits are not
  in the contract. `page_contains` on raw HTML trusts the page; a hostile page that Guard fetches with
  `http` is a request from the customer's machine (SSRF into the internal network): allow-list hosts, refuse
  redirects to private ranges. The `tests` command runs customer-chosen code (`bun test`) as the Guard user:
  without a sandbox, a hostile commit reads the key directory (earlier B19).
- **Next step.** One fuzz test per adapter once adapters land on the merged branch.

### R13 (medium): denial of service, and the cost of fail-closed

- **Threat.** Oversized or deeply nested bodies, thousands of facts, many concurrent checks, a slow adapter
  (a hanging `bun test`), repeated requests that each spawn a test run, filling the SQLite database, an
  expensive policy (rule explosion) that makes the kernel run long.
- **v0 mitigation.** `timeoutMs`; fail-closed `hold` on any error; loopback only. **[test]** large and nested
  bodies give 4xx and the server keeps answering.
- **Trade-off, stated honestly.** Fail closed means that when Guard, an adapter or a source system is down,
  every agent action holds. That is the safe default for money and deploys; it is a production outage for the
  agent's workflow. v0 has no "break glass" mode and no degraded read-only mode. Customers who cannot accept
  that should gate only the actions that matter. A flood from a compromised agent is also a self-inflicted
  denial of service for every other agent sharing the instance (no per-actor rate limit in the contract).
- **Gap.** Body size limit (Bun's default is 128 MB), JSON depth limit, per-actor rate limit, cap on the
  number of facts, a cap on concurrent adapter runs, a database size and retention policy, kernel step budget.

### R14 (medium): audit log and receipt content

- **Threat.** The log is the product (G3). Log injection (newlines in actor), an operator deleting rows,
  receipts that leak facts to whoever can read the database or `GET /v1/receipts/:id`, a later reader who
  cannot tell a receipt was never issued, disk full causing decisions to be lost while still returning allow.
- **v0 mitigation.** SQLite; decisions and receipts stored; receipts signed.
- **Gap.** [assumed] write failure of the log should turn into `hold` (fail closed): the order is
  decide, persist, then answer. No tamper evidence over the log itself (signed individual receipts, but rows
  can be deleted undetected): add a hash chain or a signed daily head. Retention is not defined.

### R15 (medium): approver identity and approval races

- **Threat.** `approver` is a free string; two approvers vote differently at once; an approval for one
  request is used for a changed one; an approver approves a stale request; an agent probes approval ids.
- **v0 mitigation.** Approvals are keyed by an id and bound to `A`, the hash of the canonical request
  **[contract]**. **[test]** unknown id gives 404, no token gives 401 and leaves it pending, concurrent votes
  settle on one outcome that later votes cannot flip, an approved request does not cover a different target,
  args or actor.
- **Gap.** Per-person approver authentication (R1 residual), an approval ledger signed by the approver, separation of duties
  (the requester cannot approve their own request), an expiry, notification of the approver.

### R16 (lower): supply chain, configuration and local filesystem

- Config and policy files are read from disk; `guard.config.json` is trusted. A relative path with `..`
  or a symlink can point the adapters at other files; run Guard with a dedicated Unix user.
- The runtime is Bun with no new dependencies in this suite; the kernel and checker are the project's own.
  Pin versions; reproducible builds are later work.
- Database file mode and the `.snayu` directory should be 0700.

### R17 (medium): the link to Snayu Cloud, and shadow mode

- **Threat.** A compromised cloud (or a stolen link token) tries to make Guard allow: by forging an
  approval, replaying one for another action, pushing a bundle, or turning a route to shadow mode.
- **Mitigation** (`docs/LINK.md`). Approvals must be signed by the cloud approval key pinned in the
  config and match a pending approval of the same action; routes in `requirePasskey` also need a
  WebAuthn assertion by a passkey in the customer-owned approver keys file, over a challenge that
  binds the approval's exact fields. Bundles from the cloud need `remoteBundles` and a signature by a
  key in `trustedKeys`. Revocations only add to the deny list. All tested against a fake cloud.
- **Residual.** With `remoteModes` on, the cloud console can put a route in shadow mode, where Guard
  answers allow (and records the real decision): leave it off unless the console's admins may do
  that. Without `requirePasskey`, whoever holds the cloud approval key can approve. Shadow mode is
  an explicit choice not to enforce: a route in shadow is not gated.

## 6. Summary table

| rank | threat | v0 status |
|---|---|---|
| R1 | agent holds the approver's token | mitigated by a separate approver token; shared secret, no per-person identity |
| R2 | agent writes to the source system | **open** (documented limit) |
| R3 | decision not enforced at the point of action | **open** (by design) |
| R4 | policy author mistakes, LLM-drafted policies | partly mitigated (fail closed), no linter |
| R5 | Python lowering false PROVEN | partly mitigated by policy restriction, not enforced |
| R6 | agent-supplied facts | mitigated by renaming; tested |
| R7 | key theft | basic (signed bundles); key handling unspecified |
| R8 | token leak | basic; rotation and rate limit missing |
| R9 | cross-site requests, rebinding | mostly mitigated if token is required everywhere; console unspecified |
| R10 | console XSS | unspecified; tested |
| R11 | replay, TOCTOU | bounded by 60 s and requestHash; executor must verify |
| R12 | hostile adapter inputs | typed facts help; parsers and symlinks unspecified |
| R13 | DoS, fail-closed outage | fail closed by design; limits unspecified |
| R14 | audit log integrity | no tamper evidence over rows |
| R15 | approvals | bound to request; approver identity weak |
| R16 | config and filesystem | operator responsibility |
| R17 | cloud link, shadow mode | pinned approval key, pending-match, passkeys, signed bundles; remoteModes is a trust choice |

## 7. What to say to a buyer

- Guard reduces wrong and injected actions for **credentials the agent does not hold**; it does not stop an
  agent that can act without calling it.
- Receipts prove the decision follows from facts and policy, not that the facts were true (see RECEIPTS.md).
- "Kernel-checked" means the checker verified the proof for the compiled program; the policy lowering is
  untrusted in v0.
- No SOC 2 report and no third-party penetration test exist yet. This suite is a first, contract-only attack
  run written by someone other than the builder.
