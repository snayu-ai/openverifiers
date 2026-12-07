# Guard receipts: what they prove, what they do not, and how to replay one

Written from the design contract (`ts/GUARD.md` section 5) before reading Guard's code. Where the
contract is silent the text says **[assumed]**. Check each assumption against the shipped
`ovb receipt verify` output.

## 1. What a receipt is

A receipt is one signed record of one decision:

`{ v: 1, id, issuedAt, guardKeyId, bundle: {name, version, policyHash}, request, requestHash, facts,
decision, verdict, reasons, missing, trace, signature }`, plus `validUntil` in the HTTP answer.

- `request`: the request as Guard read it; `requestHash`: its hash (the symbol `A` is built from the same
  canonical form).
- `facts`: every fact the kernel saw, each with its source (adapter, version, uri, fetchedAt,
  contentHash). Facts the agent supplied appear as `claimed_*` with adapter `caller`.
- `bundle`: which policy and version decided, by `policyHash`.
- `trace`: the kernel trace the independent checker accepted.
- `signature`: Ed25519 by the Guard key named in `guardKeyId`.
- `mode`: present only as `"shadow"`, when the route ran in shadow mode. Then Guard told the agent
  `allow` and `decision` is the real decision it did not enforce; the verifier's statement says so.
  Receipts without `mode` (enforce mode, and every receipt made before modes) verify as before.

## 2. What it proves

Verification (`ovb receipt verify`) establishes, and nothing more:

1. **Authenticity.** The signature verifies under the Guard public key you supply. So the holder of that key
   attested to exactly these bytes. Change any field (decision, one fact value, the request, the trace) and
   verification fails.
2. **Policy identity.** The bundle you hold has the `policyHash` in the receipt, so the policy is the one
   named. The bundle's own signature says who compiled it.
3. **Logical consequence.** Rebuilding the program from the bundle plus the receipt's facts and re-running
   the independent checker on the trace gives the same verdict, and the same decision under the decision
   order of GUARD.md section 2. In plain words:

> Given these facts, which Guard key K attested were read from these sources with these hashes,
> policy P version V gives decision D.

4. **Request binding.** `requestHash` matches the request inside the receipt, so a receipt for "refund
   order_1 for 500" cannot be presented as one for "refund order_2 for 5000" if the executor recomputes the
   hash from what it is about to do.

## 3. What it does not prove

| not proved | consequence |
|---|---|
| The facts were **true at the source**. | If the ledger was edited or the test was rigged, the receipt faithfully records the lie. |
| The facts were **still true when the action ran**. | A receipt is valid 60 s; the world can change in that time (time of check to time of use). |
| The **action happened**, or happened once. | Guard does not execute in v0. Only the executor's own log, and the provider's idempotency key, show that. |
| The **policy is right.** | Policy P could be wrong, too wide or LLM-drafted. The receipt shows P was followed, not that P is wise. |
| The **lowering is correct.** | The `.ov` to RawOV translation is untrusted Python (backlog T0: false PROVEN on equation solving with division and fractional powers). The checker verifies the proof of the compiled program, not the source reading. Never write "kernel-checked" without this caveat. |
| That Guard **read the right system.** | The `uri` and `contentHash` name what was read; the receipt does not hold the raw record. Only someone with the raw record can check the hash. |
| **Who asked.** | `actor` is a string the caller wrote [assumed]; with one shared bearer token the actor is not authenticated. |
| **Who approved**, strongly. | `approved(A, P)` records an approver string; v0 approvals are not signed by the approver [assumed], and an agent holding the same token could approve (see THREAT-MODEL-GUARD.md R1). |
| That **no other decision** exists for the same request. | A caller can ask many times and use the best answer; the receipt does not show the refusals. The decision log does, if it is complete. |
| **When** it was issued, against a trusted clock. | `issuedAt` is Guard's clock and is inside the signature; nothing anchors it externally. |
| That the **key was safe.** | A stolen Guard key forges receipts that verify. |

## 4. What an auditor needs

Bring these five things, and ask the vendor for any missing one:

1. The **receipt** file (from `GET /v1/receipts/:id` or the database).
2. The **bundle** it names (`policyHash`), with its manifest and signature, and the policy source `.ov` the
   bundle was compiled from (compare hashes yourself; build it again).
3. The **Guard public key** for `guardKeyId`, obtained from the customer by a channel other than the receipt.
4. The **raw source records** whose `contentHash` appear in the facts (the Stripe charge JSON, the ledger
   file, the test log). Hash them (SHA-256) and compare. Without them the auditor learns only "Guard said so".
5. The **decision log** around the time (all decisions for the same target and actor), to see retries, and the
   **executor's log** to see what was done with `receipt.id`.

Also ask: who holds the Guard key and the bundle signing key; when the bundle expired and was rotated; which
adapters ran with which credentials; whether the clock on the Guard host is synchronized.

## 5. Replay steps

Replay runs offline and needs no network.

1. Save the receipt as `receipt.json`, the bundle as `bundle.json`, the Guard public key as `guard.pub`.
2. Verify:

   ```
   bun src/cli.ts receipt verify receipt.json --bundle bundle.json --key guard.pub
   ```

   Exit code 0 means every check passed and the statement above is printed. Non-zero means do not rely
   on the receipt; the output names the first failed check (signature, policy hash, request hash, checker,
   decision). **[assumed]** the command is `ovb receipt verify` in the installed CLI and exits non-zero on any
   failure; the command also refuses a receipt whose `v` it does not know.
3. Check the bundle signature against the bundle signer's public key, and `expiresAt` against the time of
   `issuedAt` (a bundle valid at issuance may have expired since; that is fine). **[assumed]** the verifier does
   this; if it does not, do it by hand.
4. Check the request binding: recompute the request hash from the action the executor actually performed
   and compare it with `requestHash`.
5. Check the facts: for each fact, find the raw record named by `source.uri`, SHA-256 it, compare with
   `contentHash`. Read the `claimed_*` facts as claims only.
6. Check the time: `validUntil` (at most 60 s after `issuedAt`) against the executor's log time for the
   action.
7. Check use: `receipt.id` appears once in the executor's log (idempotency), and the provider shows one effect.

If steps 2 to 4 pass and 5 to 7 are not possible, the correct conclusion is: "the decision follows from
the facts and the policy; whether the facts and the action were real is unverified".

## 6. Mistakes to avoid

- Do not treat a verified receipt as proof of the world.
- Do not verify with a key taken from the receipt itself. A receipt names a `guardKeyId`; the key comes from
  the customer or the vendor out of band.
- Do not accept a receipt without comparing `requestHash` to the real action.
- Do not forward receipts as bearer capabilities: whoever holds a fresh `allow` for a request can present it;
  the executor must dedupe on `id`.
- Receipts contain facts (amounts, ids, file paths, test names). Treat them as confidential.
