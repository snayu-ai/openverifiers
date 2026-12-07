/**
 * A running Guard: its configuration, bundle, key, store and adapters, behind one `check`.
 * The HTTP server and `ovb guard check` both use it. With a `link` in the config, each decision
 * is also queued for Snayu Cloud, and state the link received (revocations; route modes and a
 * bundle, when the config allows them) is loaded from the store.
 */

import { readFileSync } from "node:fs";
import { type AnyAdapter, defaultAdapters } from "./adapters.ts";
import { type Bundle, bundleHash, type TrustOptions, verifyBundle } from "./bundle.ts";
import { type GuardConfig, loadConfig } from "./config.ts";
import { decide, type DecisionResult, type Mode } from "./decide.ts";
import { type GuardRequest, parseRequest } from "./derive.ts";
import { fixtureAdapter } from "./fixture.ts";
import { type KeyPair, loadOrCreateKeys } from "./keys.ts";
import type { AdapterHealth } from "./link-protocol.ts";
import { Store } from "./store.ts";

/** Keys in the store's link_state table. */
export const STATE = { routes: "remote_routes", revocations: "revocations", bundle: "remote_bundle", cursor: "approvals_cursor", rejected: "rejected_count" } as const;

/** True if `a` was issued strictly after `b` (bundles only move forward: no rollback). */
export function newerBundle(a: Bundle, b: Bundle): boolean {
  const ta = Date.parse(a.manifest.issuedAt);
  const tb = Date.parse(b.manifest.issuedAt);
  return !Number.isNaN(ta) && (Number.isNaN(tb) || ta > tb);
}

export class Guard {
  /** Route modes from the cloud (used only when link.remoteModes is true). */
  remoteRoutes: Record<string, Mode> = {};
  /** Policy hashes revoked by the cloud: always added to the deny list (see addRevocations). */
  revoked: string[] = [];
  private revokedSet = new Set<string>();
  private trustCache: { n: number; trust: TrustOptions } | null = null;
  /** Things refused while opening (a stored cloud bundle that lost to the local file); the link lists them. */
  startupRefusals: { what: string; id: string; reason: string; at: string }[] = [];
  /** Per adapter: its last success and failure. */
  readonly adapterHealth = new Map<string, AdapterHealth>();
  /** Called after each decision is recorded (the link uses it to send soon). */
  onDecision: (() => void) | null = null;
  /** The link's status, when one is running (shown by GET /v1/link). */
  linkStatus: (() => unknown) | null = null;

  private constructor(
    readonly config: GuardConfig,
    public bundle: Bundle,
    readonly key: KeyPair,
    readonly store: Store,
    readonly registry: Map<string, AnyAdapter>,
  ) {}

  static async open(configPath: string, opts: { registry?: Map<string, AnyAdapter> } = {}): Promise<Guard> {
    const config = loadConfig(configPath);
    const bundle = JSON.parse(readFileSync(config.bundle, "utf8")) as Bundle;
    const key = await loadOrCreateKeys(config.keyDir);
    const registry = new Map(opts.registry ?? defaultAdapters);
    if (config.fixtureAdapter && !registry.has("fixture")) registry.set("fixture", fixtureAdapter);
    const guard = new Guard(config, bundle, key, new Store(config.db), registry);
    if (config.link) {
      guard.store.outbox = true;
      guard.addRevocations(guard.store.getState<string[]>(STATE.revocations) ?? [], Number.POSITIVE_INFINITY);
      guard.remoteRoutes = guard.store.getState<Record<string, Mode>>(STATE.routes) ?? {};
      const remote = config.link.remoteBundles ? guard.store.getState<Bundle>(STATE.bundle) : null;
      // a stored cloud bundle wins only if valid and newer than the local file (no rollback, CONTRACT 8.1)
      if (remote && (await verifyBundle(remote, guard.trust())).ok) {
        if (newerBundle(remote, bundle)) guard.bundle = remote;
        else if (bundleHash(remote) !== bundleHash(bundle)) {
          const m = remote.manifest;
          guard.startupRefusals.push({ what: "bundle", id: `${m.name} ${m.version}`.slice(0, 120), reason: `stored cloud bundle issued ${m.issuedAt} is not newer than the local bundle file (issued ${bundle.manifest.issuedAt}): the local file is used`, at: new Date().toISOString() });
        }
      }
    }
    return guard;
  }

  /** The keys that may sign bundles, and the deny list (the config's plus the cloud's revocations). */
  trust(): TrustOptions {
    if (this.trustCache?.n !== this.revoked.length) this.trustCache = { n: this.revoked.length, trust: { trustedKeys: this.config.trustedKeys, deny: [...this.config.deny, ...this.revoked] } };
    return this.trustCache.trust;
  }

  /** Add revoked policy hashes (de-duplicated), keeping at most `max` in all. Returns what was added and how many were dropped. */
  addRevocations(hashes: readonly string[], max: number): { added: string[]; dropped: number } {
    const added: string[] = [];
    let dropped = 0;
    for (const h of hashes) {
      if (this.revokedSet.has(h)) continue;
      if (this.revokedSet.size >= max) {
        dropped++;
        continue;
      }
      this.revokedSet.add(h);
      added.push(h);
    }
    if (added.length) this.revoked = [...this.revoked, ...added];
    return { added, dropped };
  }

  /** Problems with the bundle now (empty if valid). Every check re-verifies it anyway. */
  async bundleProblems(): Promise<string[]> {
    const r = await verifyBundle(this.bundle, this.trust());
    return r.ok ? [] : r.problems;
  }

  /**
   * The mode of a request type's route: the cloud's, if the config sets link.remoteModes and
   * the cloud names the type; else the config's `routes`; default enforce.
   */
  routeMode(type: string): Mode {
    if (this.config.link?.remoteModes && this.remoteRoutes[type]) return this.remoteRoutes[type];
    return this.config.routes[type] ?? "enforce";
  }

  /** The effective route modes (for the cloud's hello). */
  routes(): Record<string, Mode> {
    const out: Record<string, Mode> = { ...this.config.routes };
    if (this.config.link?.remoteModes) Object.assign(out, this.remoteRoutes);
    return out;
  }

  /** Parse (throws BadRequest), decide, record. */
  async check(body: unknown): Promise<DecisionResult & { request: GuardRequest }> {
    const req = parseRequest(body);
    const d = await decide(
      {
        bundle: this.bundle,
        trust: this.trust(),
        adapters: this.config.adapters,
        registry: this.registry,
        timeoutMs: this.config.timeoutMs,
        baseDir: this.config.dir,
        key: this.key,
        approvals: (a) => this.store.approvalsFor(a),
        mode: this.routeMode(req.type),
      },
      req,
    );
    this.store.record(req, d);
    this.noteAdapters(req.type, d);
    this.onDecision?.();
    return { ...d, request: req };
  }

  /** Update adapter health from a decision's receipt (facts and errors name their adapter). */
  private noteAdapters(type: string, d: DecisionResult): void {
    if (!d.receipt) return;
    const at = d.receipt.issuedAt;
    const mine = (name: string, reported: string) => reported === name || reported.startsWith(`${name}.`);
    for (const call of this.config.adapters[type] ?? []) {
      const h = this.adapterHealth.get(call.adapter) ?? { name: call.adapter, lastOkAt: null, lastError: null, lastErrorAt: null, facts: 0 };
      const err = d.receipt.errors.find((e) => mine(call.adapter, e.adapter));
      if (err) {
        h.lastError = err.message.slice(0, 500);
        h.lastErrorAt = at;
      } else {
        h.lastOkAt = at;
        h.facts = d.receipt.facts.filter((f) => mine(call.adapter, f.source.adapter)).length;
      }
      this.adapterHealth.set(call.adapter, h);
    }
  }

  close(): void {
    this.store.close();
  }
}
