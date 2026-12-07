/**
 * A running Guard: its configuration, bundle, key, store and adapters, behind one `check`.
 * The HTTP server and `ovb guard check` both use it.
 */

import { readFileSync } from "node:fs";
import { type AnyAdapter, defaultAdapters } from "./adapters.ts";
import { type Bundle, verifyBundle } from "./bundle.ts";
import { type GuardConfig, loadConfig } from "./config.ts";
import { decide, type DecisionResult, type Mode } from "./decide.ts";
import { type GuardRequest, parseRequest } from "./derive.ts";
import { fixtureAdapter } from "./fixture.ts";
import { type KeyPair, loadOrCreateKeys } from "./keys.ts";
import { Store } from "./store.ts";

export class Guard {
  private constructor(
    readonly config: GuardConfig,
    readonly bundle: Bundle,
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
    return new Guard(config, bundle, key, new Store(config.db), registry);
  }

  /** Problems with the bundle now (empty if valid). Every check re-verifies it anyway. */
  async bundleProblems(): Promise<string[]> {
    const r = await verifyBundle(this.bundle, { trustedKeys: this.config.trustedKeys, deny: this.config.deny });
    return r.ok ? [] : r.problems;
  }

  /** The mode of a request type's route: the config's `routes`, default enforce. */
  routeMode(type: string): Mode {
    return this.config.routes[type] ?? "enforce";
  }

  /** Parse (throws BadRequest), decide, record. */
  async check(body: unknown): Promise<DecisionResult & { request: GuardRequest }> {
    const req = parseRequest(body);
    const d = await decide(
      {
        bundle: this.bundle,
        trust: { trustedKeys: this.config.trustedKeys, deny: this.config.deny },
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
    return { ...d, request: req };
  }

  close(): void {
    this.store.close();
  }
}
