# Snayu Guard v0: security questionnaire answers

Honest answers for the open-source v0 (local Guard, `ts/GUARD.md`). Nothing here describes the future
hosted product. Details: `THREAT-MODEL-GUARD.md` (threats and gaps) and `RECEIPTS.md` (what a receipt proves).

**Certifications and audits**

- *SOC 2, ISO 27001?* No. Snayu holds none. v0 is software you run yourself; there is no Snayu-operated
  service to certify.
- *Penetration test?* Not yet. An internal adversarial suite, written from the design contract by someone other
  than the builder, exists (`ts/test/adversarial`). It is not a third-party test, and its results are listed in
  the threat model as open or mitigated.
- *Bug bounty or disclosure policy?* Not yet. Report to [SECURITY CONTACT: to be filled in before release].

**Deployment and data**

- *Where does it run?* On your machine or server, as a local process bound to 127.0.0.1 (default port 7341).
  Snayu operates nothing.
- *What data leaves our environment?* By default, none. No telemetry, no phone-home. Data leaves only through
  adapters you configure that call a remote API (for example a read-only Stripe or GitHub query), which send the
  identifiers they look up, to that provider, using your credentials.
- *What data does Guard store?* Decisions, receipts, approvals and their facts in a local SQLite file
  (`.snayu/guard.db`). Receipts hold facts (amounts, order ids, file paths, test names) and SHA-256 hashes of
  the source records, not the raw records.
- *Do you train on our data? Do you use a subprocessor?* Guard sends nothing to Snayu, so no. Guard itself does
  not call an AI model to decide; the decision is rule evaluation plus an independent checker. Policies may be
  drafted with an LLM by you; see "Policy" below.
- *Data residency, encryption at rest?* Everything stays on your disk. Guard does not encrypt the database;
  use disk encryption and file permissions.

**Access control**

- *How is the API authenticated?* Two static bearer tokens you set in environment variables: the agent token
  (`tokenEnv`) for checks and reads, and a separate approver token (`approverTokenEnv`) for approvals. Guard
  refuses to start if either is unset or both are equal. No users, roles, SSO or MFA in v0.
- *Can an agent approve its own request?* Not with the agent token: the approvals route answers 403. It can if
  it also obtains the approver token, so keep that token out of the agent's environment. It is a shared secret,
  not a per-person identity: the approver name is a free string and v0 does not tell approvers apart.
- *Network exposure?* Loopback only; the console is served from the same local server. Do not proxy it to a
  network without adding your own authentication and TLS; Guard has no TLS in v0.
- *Browser attacks?* Mutating routes need the bearer token, so a web page cannot use them without it; no CORS
  headers are sent. The console's own authentication and hardening headers are still being checked.

**Keys and signing**

- *What is signed?* Policy bundles (Ed25519 over the manifest, with the program's hash) and receipts (Ed25519).
- *Where are keys?* In the configured key directory on the Guard host, as files. No HSM, no KMS, no passphrase
  in v0. Protect the directory (mode 0700 for the Guard user), keep the bundle signing key off the machine
  where the agent runs if you can.
- *Rotation and revocation?* Replace the key and the `trustedKeys` list in the config; bundles expire in 7 days by
  default; a local deny list holds revoked bundle hashes. No central revocation in v0.
- *What if a key is stolen?* The thief can sign policies or receipts that verify. Rotate, revoke the bundles,
  and treat receipts issued since the theft as untrusted.

**Policy and decisions**

- *Is the policy checked mathematically?* The kernel evaluates the compiled policy and an independent checker
  verifies the trace. The step from `.ov` source to the compiled program is untrusted Python in v0 and has
  produced wrong answers on equation solving with division and fractional powers. Guard policies are limited
  to comparisons and arithmetic on known values, which are not affected. We do not claim "kernel-checked"
  without this caveat.
- *Can a bad policy cause harm?* Yes: Guard enforces what the policy says. v0 has no policy linter. Review
  policies like code, test them with examples, and do not deploy an LLM-drafted policy unreviewed.
- *Is it fail-closed?* Yes: an error, timeout, expired or badly signed bundle, or an unreachable source gives
  `hold`, never `allow`. The cost is that an outage of Guard or a source system pauses the gated agent actions.
- *Does Guard stop an agent from doing the action anyway?* No. Guard answers; it does not execute and holds no
  write credentials. A caller or an agent that goes around Guard is not stopped by Guard. Real enforcement needs
  the credential for the action to sit with an executor that demands a valid receipt.
- *Can the agent fake the evidence?* Facts the agent supplies are renamed `claimed_*` and never count as
  evidence. An agent with write access to the source system (ledger, tests, CI config) can still change what
  Guard reads. That is a documented limit; mitigate with separate credentials and a second independent source.

**Logging, retention, audit**

- *What is logged?* Every decision with its request, facts, verdict, reasons and receipt; approvals with the
  approver string. Failed authentication attempts: not guaranteed in v0.
- *Tamper evidence?* Each receipt is signed. The database is not hash-chained in v0, so deleted rows are not
  detected.
- *Retention?* None enforced; rows stay until you delete them. You own the retention policy and the backups.
- *Can an auditor re-check a decision?* Yes, offline: `ovb receipt verify` with the receipt, the bundle and the
  public key. A receipt shows that the decision follows from the stated facts and the policy; it does not show
  the facts were true at the source.

**Software supply chain and operations**

- *Dependencies?* Bun runtime and the project's own TypeScript kernel and checker; no additional runtime
  dependencies are planned for Guard. Pin versions yourself; there is no signed release process yet.
- *Vulnerability management, SLAs, uptime?* None. Open source, best effort, no support contract in v0.
- *Business continuity, backups?* Yours: Guard is a local process and a file.
- *Incident contact:* [SECURITY CONTACT: placeholder, to be filled in before release].
