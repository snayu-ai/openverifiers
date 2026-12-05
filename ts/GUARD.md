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
| `stripe` | `paid_cents(order, n)`, `stripe_refunded_cents(order, n)`, `charge_age_days(order, n)`, `dispute_open(order)`, `currency(order, usd)`; read-only; refuses live keys |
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
    "done":   [ { "adapter": "tests",  "input": { "repo": ".", "rev": "${args.commit}", "command": ["bun", "test"] } } ] } }
```

Keys under `adapters` are request types; `${target}` and `${args.NAME}` are filled from the request.
Relative paths are relative to the config file. `ovb guard serve --config guard.config.json [--port N]`
refuses to start if either token variable is unset or both hold the same value; with `--port 0` it prints
`listening http://127.0.0.1:PORT` on its first line of output.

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
  "validUntil": "2026-12-05T10:01:00Z"
}
```

`A` is `a_<first 16 hex of sha256(canonical request)>`. Also: `POST /v1/approvals/:id`
(`{ "approve": true, "approver": "maria" }`), `GET /v1/approvals?state=pending`,
`GET /v1/receipts/:id`, `GET /v1/decisions?limit=50`, `GET /v1/health`, and `GET /` (the console).

Two credentials: the agent token may check and read; only the approver token may approve or deny
(the agent token gets 403). Otherwise an agent could approve its own held request (threat model R1).
The `approver` name is a label, not an identity, until the hosted version adds per-person sign-in.

Guard does not execute actions in v0: it needs no write credentials. The caller executes with
`receipt.id` as its idempotency key before `validUntil`. A later version may re-read the facts at
execution and compare their hashes.

## 5. Bundles and receipts

**Bundle** (`bundle.json`): `{ manifest, program, signature }`. The manifest has `name`, `version`,
`policyHash` (SHA-256 of the canonical program JSON), `compiledBy`, `issuedAt`, `expiresAt`
(default 7 days) and `keyId`. The signature is Ed25519 (WebCrypto) over the canonical manifest.
Guard refuses a bundle that is expired, badly signed or whose program does not match `policyHash`.
Revocation in v0: a local deny list of bundle hashes; the hosted version will push it.

**Receipt**: `{ v: 1, id, issuedAt, guardKeyId, bundle: {name, version, policyHash}, request,
requestHash, facts, decision, verdict, reasons, missing, trace, signature }`. `trace` is the
kernel trace the checker accepted, so anyone with the bundle can replay it.

`ovb receipt verify receipt.json --bundle bundle.json [--key guard.pub]` checks the signature,
rebuilds the program from the bundle and the receipt's facts, re-runs the checker on the trace,
re-derives the decision, and prints exactly what this proves:

> Given these facts, which Guard key K attested were read from these sources with these hashes,
> policy P version V gives decision D. It does not prove the facts were true at the source.

## 6. Doors in

HTTP API (above), a thin TypeScript SDK (`check`, `approve`, `guarded(fn)`), an MCP server on stdio
(`check_action`, `check_done`), Claude Code hooks (`Stop`: the session may not end while
`done(task)` is not allowed; `PreToolUse`: gate listed tools), and a thin Python SDK.

## 7. Storage and console

`bun:sqlite` at `.snayu/guard.db`: decisions, receipts, approvals. The console at `GET /` lists
decisions, pending approvals with approve and deny buttons, and each receipt with its answer graph
(`src/graph/`). This local console stands in for the hosted product in demos.

## 8. Strongest objection, and the answer for v0

"An agent can still fake the evidence." Facts come from adapters Guard runs, not from the agent;
tests run in a clean checkout of the exact commit; agent-supplied facts are renamed `claimed_*`.
What stays open: an agent with write access to the source system (it edits the ledger, or pushes a
test that always passes). The threat model must list these, and the console must show the source of
every fact.
