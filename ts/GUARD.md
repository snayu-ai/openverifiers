# Snayu Guard v0: design contract

Status: contract for the first build, 2026-12-05. Builders code against this file; change it only
through the chief of staff. Open source with the rest of OpenVerifiers. The paid part (hosted
approvals across a team, retention, the multi-tenant console) comes later and reuses these formats.

## 1. What it does

An agent asks Guard before it **acts** (refund, deploy, delete, merge) or before its **claim** counts
("task 7 is done"). Guard reads facts from the real systems through **adapters**, adds them to a
**policy** written in OV, runs the Bun kernel and its independent checker, and answers:

| decision | when | the agent gets |
|---|---|---|
| `allow` | `allowed(A)` is PROVEN, nothing forbids it, no approval outstanding | a receipt, valid for 60 s |
| `block` | `forbidden(A, R)` is PROVEN, or `allowed(A)` is REFUTED, or INCONSISTENT | the reasons `R`, or the conflicting facts |
| `hold` | `allowed(A)` is UNKNOWN, an adapter failed, the bundle is invalid, or `needs_approval(A, R)` is PROVEN with no approval | what is missing, or the approval id |

Fail closed: any error, timeout, expired or badly signed bundle gives `hold`, never `allow`.

The two uses share one engine:

- **Done means done:** the claim `done(T)` counts only if the evidence Guard gathered itself
  proves every requirement of `T`, for example "the tests pass **on this exact commit**, run by
  Guard in a clean checkout, not reported by the agent".
- **Action gate:** `refund(order_1042, 55000)` runs only if the facts from Stripe and the ledger
  satisfy the policy (paid, not already refunded or credited, within 30 days, approval above $500).

## 2. Policy convention (fixed predicate names)

A policy is an `.ov` file. Policies are customer content, never approved library, so the examples
live in the repo-root `drafts/policies/guard/` (D-025: any package file outside `drafts/` is gated as
library by the commit hook and CI). It may import approved packages (`agent.checklist`). Guard reads these predicates:

| predicate | meaning |
|---|---|
| `allowed(A)` | the action or claim `A` may go ahead |
| `forbidden(A, R)` | `A` must not happen, for reason `R` (a symbol, shown to the agent) |
| `needs_approval(A, R)` | a person must approve `A` first, for reason `R` |
| `missing(A, X)` | evidence `X` is still needed for `A` (shown to the agent) |
| `approved(A, P)` | injected by Guard when person `P` approved `A` (never by the agent) |

`A` is a symbol Guard builds from the request (section 4). Request facts are injected as
`request(A, Kind, Type)` and `arg(A, Name, Value)`.

Decision order: forbidden, then `allowed`; if PROVEN, `needs_approval` without `approved`; then
`missing` and the verdict's own missing frontier for UNKNOWN; INCONSISTENT gives `block` with the
conflict set.

Policies are compiled to the kernel's JSON by the Python front end (`scripts/ov2raw.py`) until the
`.ov` front end is ported. Known limit (backlog T0): the Python lowering has given false PROVEN
answers on equation solving with division and fractional powers. Guard policies use comparisons and
arithmetic on known values, which are evaluated by the kernel, not solved; say so in the docs and
never claim "kernel-checked" without that caveat.

## 3. Facts and adapters (`src/facts/types.ts` is the code form)

Every fact says what, about which thing, and where it came from:

```ts
{ pred: "paid_cents", args: ["order_1042", 60000],
  source: { adapter: "stripe", version: "0.1.0", uri: "stripe:charge/ch_123",
            fetchedAt: "2026-12-05T10:00:00Z", contentHash: "sha256:..." } }
```

- `args`: a string becomes a symbol; a safe integer becomes an exact number; `{ str: "..." }` is a
  string literal; `{ num: "12.50" }` is an exact decimal. Floats are rejected.
- `contentHash` is the SHA-256 of the raw record bytes the fact came from. Raw records stay on the
  customer's machine; receipts carry only facts and hashes.
- Facts an **agent** supplies in a request are never trusted as evidence: Guard renames their
  predicate to `claimed_<pred>`, so a policy can compare a claim with the evidence but cannot
  mistake one for the other.
- An adapter that fails returns an error, not a guess. The policy then lacks the fact and the
  decision is `hold` or `block`, depending on whether the predicate is open or closed world.

First adapters and the exact facts they emit (policies depend on these names; `c` is
`c_<first 12 hex of the commit>`, money is in integer cents, `{str}` marks a string literal):

| adapter | facts |
|---|---|
| `git` | `commit(c)`, `head(r_<repo dir name>, c)`, `dirty(c)`, `changed_file(c, {str path})` |
| `tests` | `tests_ran(c)`, then `tests_passed(c)` or `tests_failed(c)`. Guard runs a command from its own configuration, never from the agent, in a clean checkout of exactly `c` |
| `junit` | `tests_ran(c)`, `test_case_failed(c, {str name})`, `tests_passed(c)` (at least one test, none failed) |
| `sarif` | `finding(c, {str rule}, {str file}, line, level)`, `sarif_clean(c, tool)` |
| `github` | `ci_passed(c, {str check})`, `ci_failed(c, {str check})`, `ci_pending(c, {str check})`, `ci_all_passed(c)`; read-only `gh api`, fixtures in tests |
| `http` | `page_ok({str url})`, `page_status({str url}, code)`, `page_contains({str url}, {str marker})` |
| `stripe` | `paid_cents(order, n)`, `stripe_refunded_cents(order, n)`, `charge_age_days(order, n)`, `dispute_open(order)`, `currency(order, usd)`; read-only; refuses live keys. The key is `apiKey`, or `apiKeyEnv`: the name of an environment variable holding it, so a hosted Guard never writes a key to disk (one or the other, not both; an unset variable is an error) |
| `ledger` | `ledger_paid_cents(order, n)`, `ledger_refunded_cents(order, n)`, `store_credit_cents(order, n)` (CSV or JSON file) |
| `json` | whatever its mapping names: a generic adapter for custom systems |

## 3a. Configuration (`guard.config.json`)

```json
{ "bundle": "bundle.json",
  "trustedKeys": ["<base64 raw Ed25519 public key of the bundle signer>"],
  "keyDir": ".snayu/keys", "db": ".snayu/guard.db",
  "tokenEnv": "SNAYU_GUARD_TOKEN", "approverTokenEnv": "SNAYU_GUARD_APPROVER_TOKEN",
  "timeoutMs": 5000,
  "adapters": {
    "refund": [ { "adapter": "stripe", "input": { "order": "${target}", "fixture": "stripe.json" } },
                { "adapter": "ledger", "input": { "order": "${target}", "file": "ledger.csv" } } ],
    "done":   [ { "adapter": "tests",  "input": { "repo": ".", "rev": "${args.commit}", "command": ["bun", "test"] } } ] },
  "routes": { "refund": "enforce", "tool_bash": "shadow" },
  "link": { "url": "https://cloud.snayu.ai", "tokenEnv": "SNAYU_LINK_TOKEN", "cloudApprovalKey": "<base64>",
            "remoteModes": false, "remoteBundles": false, "requirePasskey": ["refund"], "approverKeysFile": "approver-keys.json",
            "rpId": "console.snayu.ai", "origins": ["https://console.snayu.ai"] } }
```

Keys under `adapters` are request types; `${target}` and `${args.NAME}` are filled from the request.
Relative paths are relative to the config file. `ovb guard serve --config guard.config.json [--port N]`
refuses to start if either token variable is unset or both hold the same value; with `--port 0` it prints
`listening http://127.0.0.1:PORT` on its first line of output. `routes` and `link` are optional
(section 9 and `docs/LINK.md`); with a `link`, `serve` also refuses to start if the link token
variable is unset or equals another token. `--host 0.0.0.0` is for a container only
(`Dockerfile.guard`): publish the port on the host's loopback, since Guard still answers only
requests whose Host is `127.0.0.1`, `localhost` or `[::1]`.

## 4. HTTP API (Bun.serve, `127.0.0.1:7341` by default, bearer token required)

`POST /v1/check`

```json
{ "kind": "action" | "claim",
  "type": "refund",                       // or "done", "deploy", ...
  "target": "order_1042",
  "args": { "amount_cents": 55000 },
  "actor": "finance-agent-3",
  "facts": [ ... ]                        // optional, become claimed_* facts
}
```

Answer:

```json
{ "decision": "allow" | "block" | "hold",
  "verdict": { "kind": "PROVEN", ... },
  "reasons": ["over_approval_limit"],
  "missing": ["tests_passed(c_a1b2c3)"],
  "approvalId": "apr_...",                // when held for approval
  "receipt": { ... },                     // section 5
  "validUntil": "2026-12-05T10:01:00Z",
  "mode": "enforce" | "shadow",           // the route's mode (section 9)
  "shadow": { "decision": "block", "reasons": [...], "missing": [...] }   // shadow mode only
}
```

`A` is `a_<first 16 hex of sha256(canonical request)>`. Also: `POST /v1/approvals/:id`
(`{ "approve": true, "approver": "maria" }`), `GET /v1/approvals?state=pending`,
`GET /v1/receipts/:id`, `GET /v1/decisions?limit=50`, `POST /v1/decisions/:id/override`
(`{ "reason": "...", "by": "maria" }`, section 9), `GET /v1/health`, `GET /v1/link` (the link's
status) and `GET /` (the console).

Two credentials: the agent token may check and read; only the approver token may approve or deny
(the agent token gets 403), and only it may override a decision. On a route listed in
`link.requirePasskey` the approver token cannot approve or deny either (403): only a passkey
approval through Snayu Cloud counts (`docs/LINK.md`). Otherwise an agent could approve
its own held request (threat model R1).
The `approver` name is a label, not an identity, until the hosted version adds per-person sign-in.

Guard does not execute actions in v0: it needs no write credentials. The caller executes with
`receipt.id` as its idempotency key before `validUntil`. A later version may re-read the facts at
execution and compare their hashes.

## 5. Bundles and receipts

**Bundle** (`bundle.json`): `{ manifest, program, signature }`. The manifest has `name`, `version`,
`policyHash` (SHA-256 of the canonical program JSON), `compiledBy`, `issuedAt`, `expiresAt`
(default 7 days) and `keyId`. The signature is Ed25519 (WebCrypto) over the canonical manifest.
Guard refuses a bundle that is expired, badly signed or whose program does not match `policyHash`.
`ovb guard bundle` sets every source span (policy file path, line, column) in the program to null
before it computes `policyHash` and signs, so a receipt and its public link show the rules and
nothing about where the policy file lives; spans never change a decision. Bundles made before this,
with spans, still verify.
Revocation: a local deny list of bundle or policy hashes (`deny`), to which the link adds the policy
hashes Snayu Cloud revokes (`docs/LINK.md`).

**Receipt**: `{ v: 1, id, issuedAt, guardKeyId, bundle: {name, version, policyHash}, request,
requestHash, facts, decision, verdict, reasons, missing, trace, signature }`, plus `mode: "shadow"`
when the route ran in shadow mode (section 9; absent in enforce mode, so receipts made before
modes verify unchanged). `trace` is the kernel trace the checker accepted, so anyone with the
bundle can replay it.

`ovb receipt verify receipt.json --bundle bundle.json [--key guard.pub]` checks the signature,
rebuilds the program from the bundle and the receipt's facts, re-runs the checker on the trace,
re-derives the decision, and prints exactly what this proves:

> Given these facts, which Guard key K attested were read from these sources with these hashes,
> policy P version V gives decision D. It does not prove the facts were true at the source.

A shadow receipt's statement adds: "The route ran in shadow mode: Guard told the agent allow and
did not enforce this decision." Verification runs in a browser too: `openverifiers/verify`
(`src/verify.ts`) exports `verifyReceipt`, `verifyBundle` (signature and policyHash, not expiry),
`statement` and the types, with no Node or Bun API in its import graph (pure SHA-256, WebCrypto
Ed25519).

## 6. Doors in

HTTP API (above), a thin TypeScript SDK (`check`, `approve`, `guarded(fn)`), an MCP server on stdio
(`check_action`, `check_done`), Claude Code hooks (`Stop`: the session may not end while
`done(task)` is not allowed; `PreToolUse`: gate listed tools), and a thin Python SDK.

## 7. Storage and console

`bun:sqlite` at `.snayu/guard.db`: decisions (with mode and the real decision), receipts, approvals,
overrides, and for the link an outbox and its state. The console at `GET /` lists decisions with
their mode (and, in shadow, the would-be decision) and a "Mark wrong" button (an override), pending
approvals with approve and deny buttons, the link's status, and each receipt with its answer graph
(`src/graph/`). Snayu Cloud is the hosted console (`docs/LINK.md`).

## 8. Strongest objection, and the answer for v0

"An agent can still fake the evidence." Facts come from adapters Guard runs, not from the agent;
tests run in a clean checkout of the exact commit; agent-supplied facts are renamed `claimed_*`.
What stays open: an agent with write access to the source system (it edits the ledger, or pushes a
test that always passes). The threat model must list these, and the console must show the source of
every fact.

## 9. Pilot: shadow mode, overrides, report (snayu-cloud CONTRACT section 3)

**Shadow mode, per route.** `routes: { "<type>": "shadow" | "enforce" }` (default enforce; with
`link.remoteModes`, the cloud's modes win). In shadow, Guard decides as usual and records the real
decision, but answers the agent `decision: "allow"` with `shadow: { decision, reasons, missing }`;
`reasons` and `missing` are empty and no approval is requested. The receipt is signed with
`mode: "shadow"` and the **real** decision, so it can never serve as evidence of an allow it did not
give. A fail-closed hold (invalid bundle, adapter error, Guard error) is also only recorded in shadow
mode: shadow means the customer chose not to enforce that route yet.

**Overrides.** `POST /v1/decisions/:id/override { reason, by }`, approver token only: a person marks
a block or hold (or a shadow would-be block or hold) as wrong. Once per decision (409 after);
an allow cannot be overridden (409). It is a measure, a false block; it does not release the action.

**Report.** `ovb guard report --config F [--since 7d|24h|30m|ISO] [--json]` prints, from Guard's
store, the measures of the pilot offer (`snayu-hq/business/04-pilot-offer.md` section 3), with the
semantics of the cloud contract section 7.9: one row per (kind, type, mode) with `allow`, `block`,
`hold` (real decisions; in shadow rows real blocks and holds go to `wouldBlock`, `wouldHold`),
`overrides` (decisions with an override) and `falseBlockRate` (overrides / decisions), `holds` and
`holdsResolved` (a later real allow of the same action, or an approved approval); `latency` p50 and
p95 for actions and for claims; `approvalWait` p50 and p95; `receipts` (the cloud's counts; `null`
here). The `Report` type and `buildReport` (a pure function over plain decision, approval and
override rows) are in `src/guard/report.ts` (package export `openverifiers/report`); the cloud
imports them, so both reports are one shape and one computation.

**Link.** `docs/LINK.md`: decisions and receipts go up, signed approvals, route modes, bundles and
revocations come down, all outbound from Guard and checked by Guard's own rules.

**Container.** `ts/Dockerfile.guard` runs `ovb guard serve --config /config/guard.config.json`. It
needs no Python: only compiling a policy (`ovb guard bundle`) does.
