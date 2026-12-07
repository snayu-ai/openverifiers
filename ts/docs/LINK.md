# The link: Guard to Snayu Cloud

Status: implements `snayu-cloud/CONTRACT.md` section 2 (2026-12-07). Code: `src/guard/link.ts`
(the client), `src/guard/link-protocol.ts` (wire types and the approval rules, browser-safe, package
export `openverifiers/link-protocol`), `src/guard/webauthn.ts` (passkey assertions, WebCrypto only).
Tests: `test/link.test.ts`, against an in-process fake cloud.

Guard decides and signs receipts on the customer's machine. The link only reports what Guard
decided and brings back what people decided in the cloud console. It is **outbound only**: Guard
calls the cloud; the cloud never calls Guard, and nothing has to be opened in the customer's
firewall except HTTPS out to the cloud.

## 1. What travels

All endpoints are JSON under `<url>/link/v1`, with `Authorization: Bearer <link token>`. The link
token (`slk_...`) is created per Guard in the console and shown once. Redirects are refused.

| call | when | what |
|---|---|---|
| `POST /hello` | at start and after every failed round | Guard key id and public key, version, the bundle in use (name, version, policyHash), adapter names, route modes, and `capabilities: { remoteModes, remoteBundles, requirePasskey }` (what this Guard will apply from the cloud). The answer names the Guard and project, the cloud's route modes, its approval key (compared with the pinned one, never used), and the poll interval (clamped to 1-300 s). |
| `POST /decisions` | soon after each decision (200 ms), and every poll | `{ items: [{ decision: LinkDecision, receipt?, approval? }] }`, up to 100 items or about 4 MB per call. The answer is `{ accepted: localId[], rejected: [{localId, error}] }`. Accepted items leave the outbox; rejected ones leave it too, are logged and counted (`rejected` in `GET /v1/link`, kept across restarts) and are never sent again; the rest are sent again. The cloud is idempotent on `(guardId, localId)`. |
| `POST /approval-states` | every poll, when approvals were decided locally | `{ items: [{ approvalId, action, state, decidedAt, approver, source: "local" }] }`: approvals decided with the local approver token, queued in the outbox in the same transaction, so the cloud closes them. Deleted from the outbox on any 2xx answer. |
| `POST /health` | at most once a minute | each configured adapter's last success, last error and fact count |
| `GET /approvals?after=CURSOR` | every poll | decided approvals, oldest first; the cursor is stored in Guard's database |
| `GET /routes` | every poll, only if `remoteModes` | the project's route modes |
| `GET /bundle` | every poll, only if `remoteBundles` | the project's active bundle, or 204 |
| `GET /revocations` | every poll | revoked policy hashes |

`LinkDecision = { localId, at, action, kind, type, target, actor, decision, mode, wouldBe, reasons,
missing, approvalId, receiptId, ms }`. In shadow mode `decision` is `allow` (what the agent was told)
and `wouldBe`, `reasons` and `missing` are the real decision's. `approval` is sent with a decision
held for approval while that approval is pending: `{ id, action, request, reasons, createdAt }`.

## 2. Never in the way of a decision

`check()` writes the decision, its receipt and the outbox row in one SQLite transaction and
answers. The sender runs on its own timer. When a round fails (network error, timeout of 10 s,
any non-2xx answer including 401) it waits 1 s, then 2, 4, 8 ... capped at 5 minutes, and says
hello again before the next round. Meanwhile Guard keeps deciding with what it has locally;
decisions queue in the outbox (it survives restarts) and go up when the cloud answers.
`GET /v1/link` (agent or approver token) and the console show the state: connected or not, last
error, next attempt, queued decisions, refused items.

Every answer is read with a 5 MB cap (larger answers fail the round without being read whole).
Strings from the cloud that reach Guard's log (ids, names, error texts) are JSON-escaped and
truncated, so the cloud cannot forge log lines.

## 3. Trust rules (what the cloud can and cannot do)

The cloud never produces an `allow` and never holds Guard's key. What it sends is checked:

1. **Approvals** are applied only if all hold:
   - the approval has exactly the fields `approvalId, action, approve, approver {id, name, email},
     reason, decidedAt, keyId, guardKeyId, signature` (and optionally `webauthn`);
   - `keyId` is the key id of `link.cloudApprovalKey` and `signature` is a valid Ed25519 signature,
     by that key, of `canonical({approvalId, action, approve, approver, reason, decidedAt, keyId, guardKeyId})`
     (canonical JSON of `src/guard/util.ts`: sorted keys, no spaces). The key is **pinned in the
     config**; the key the cloud announces in hello is only compared, and a mismatch is shown;
   - `approvalId` is **Guard's own** `apr_` id (the one sent up with the held decision; the cloud keeps
     its own ids internally), and Guard holds a **pending** approval with that id **for that action**;
   - `guardKeyId` is **this Guard's** key id. Action and approval ids are hashes of the request, so
     two Guards holding the same request share them; the signed `guardKeyId` keeps an approval (and
     its passkey assertion) made for one Guard from being replayed to another;
   - `decidedAt` is not earlier than when Guard held the action (the pending approval's `createdAt`);
   - if the request's type is listed in `link.requirePasskey`, `webauthn` is present and is a valid
     WebAuthn assertion by a passkey listed in `link.approverKeysFile` (section 4).

   A refused approval is logged, shown in the console and skipped (the cursor moves on). An
   accepted one decides the pending approval once (`approved` or `denied`), records the approver
   as the name in `approved(A, P)`: on a passkey route the keys-file entry of the passkey that
   signed (`email`, else `name`, else `userId`), never the cloud's word; otherwise the approver's
   email, else their id. It keeps the signed approval in
   the database. The next decision on that action runs with the `approved(A, P)` fact, so its
   receipt records who approved; the fact's `contentHash` is the hash of the signed approval.
2. **Route modes** from the cloud apply only if `link.remoteModes` is true; otherwise the config's
   `routes` win. With `remoteModes`, a compromised cloud console could put a route in shadow mode
   (the agent is then told allow): turn it on only if the console's admins may make that call.
3. **Bundles** from the cloud are used only if `link.remoteBundles` is true **and** the bundle passes
   the same check as a local one: signed by a key in `trustedKeys`, not expired, program matching
   its policyHash, not denied. The cloud cannot sign bundles for you unless you put its key in
   `trustedKeys`. **No rollback:** the bundle must also be issued strictly after the bundle in use
   (`manifest.issuedAt`), since an older, validly signed bundle may be a looser policy. A bundle from
   the cloud survives restarts (kept in the database) only while it is newer than the local bundle
   file; otherwise the file wins and the stored one is listed as refused. Refused bundles are logged
   and listed in `GET /v1/link`.
4. **Revocations** are added to the deny list and never removed by the cloud. A revoked policy
   makes every check `hold` until a valid bundle replaces it. At most 1,000 are taken from one
   answer and 10,000 kept in all, de-duplicated; what is over the cap is logged and listed.
5. **Local approvals** with the approver token are refused (403) on `requirePasskey` route types:
   there, only a passkey approval through the cloud counts. Other routes can still be approved
   locally, and the cloud is told (`/approval-states`).
6. The link token only authenticates Guard to the cloud. Leaked, it lets someone send decisions to
   the cloud in this Guard's name (polluting the cloud's log and report) and read what the cloud
   would send this Guard; it gives no power over Guard itself. Revoke it in the console.

## 4. Passkey approvals

For route types in `requirePasskey`, an approval needs a person's passkey, not just the cloud's
word. The challenge the approver's authenticator signs is

`base64url(sha256(canonical({approvalId, action, approve, approver, reason, decidedAt, keyId, guardKeyId})))`

(`approvalChallenge()` in `link-protocol.ts`; the cloud imports it). `webauthn` is
`{ credentialId, publicKey (SPKI, base64), alg (-7 ES256 or -8 EdDSA), authenticatorData,
clientDataJSON, signature }` (the last three base64url). Guard checks, with WebCrypto only:

- `credentialId` is in the approver keys file, with the same public key and algorithm, and, when the
  file gives a `userId`, it equals `approver.id`;
- `clientDataJSON` is JSON with `type` `"webauthn.get"`, `challenge` equal to the expected one, and
  `origin` one of `link.origins`;
- `authenticatorData` starts with SHA-256 of `link.rpId` (the console's RP id) and has the
  user-present flag set;
- the signature over `authenticatorData || sha256(clientDataJSON)` verifies (ES256 signatures are DER,
  converted to raw r||s).

Not checked: the signature counter. `requirePasskey` without `rpId` and `origins` is a configuration
error: Guard refuses to start.

The **approver keys file** is the customer's: Guard reads it at each passkey approval; the cloud can
export it (`GET /api/projects/:p/approver-keys`) but never writes it. Format:

```json
{ "keys": [ { "credentialId": "<base64url>", "publicKey": "<SPKI base64>", "alg": -7,
              "userId": "u_123", "name": "Maria", "email": "maria@example.com" } ] }
```

Review it like any access list: adding a key there is what lets a person approve. A missing or
unreadable file refuses every passkey approval.

## 5. Setup from the console

1. In the cloud console, open the project, **Guards > Add Guard**. Copy the link token (shown once)
   and the cloud approval key.
2. Add to `guard.config.json`:

   ```json
   "link": {
     "url": "https://cloud.snayu.ai",
     "tokenEnv": "SNAYU_LINK_TOKEN",
     "cloudApprovalKey": "<base64 Ed25519 public key from the console>",
     "remoteModes": false,
     "remoteBundles": false,
     "requirePasskey": ["refund"],
     "approverKeysFile": "approver-keys.json",
     "rpId": "<RP id from the Guard setup page>",
     "origins": ["<origin from the Guard setup page>"]
   }
   ```

   `url` must be https (plain http only to 127.0.0.1 or localhost, for development). Relative paths
   are relative to the config file. `requirePasskey` needs `approverKeysFile` (download it from
   **Approvers > Export keys** and review it) and the console's WebAuthn `rpId` and `origins`
   (shown on the Guard setup page).
3. Start Guard with the token in the environment (never on the command line):
   `SNAYU_LINK_TOKEN=slk_... SNAYU_GUARD_TOKEN=... SNAYU_GUARD_APPROVER_TOKEN=... ovb guard serve --config guard.config.json`.
   `serve` refuses to start if the config has a link and the variable is unset, or if the link token
   equals the agent or approver token.
4. The console shows the Guard as connected after its first hello; the local console's status line
   says the same from Guard's side.

To rotate the cloud approval key, update `cloudApprovalKey` and restart; until then the cloud's new
approvals are refused (and the status says the keys differ). To unlink, remove the `link` block:
queued decisions stay in the outbox table.
