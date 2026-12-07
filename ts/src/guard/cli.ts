/**
 * `ovb guard ...` and `ovb receipt verify`, called from src/cli.ts.
 *
 *   ovb guard keygen [--dir DIR]
 *   ovb guard bundle POLICY.ov --name N --version V [--days 7] [--key DIR] [--scenario policy] --out bundle.json
 *   ovb guard serve --config guard.config.json [--port N] [--host 127.0.0.1]
 *   ovb guard check --config guard.config.json request.json
 *   ovb guard report --config guard.config.json [--since 7d] [--json]
 *   ovb receipt verify receipt.json --bundle bundle.json [--key PUB]
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { compilePolicy, DEFAULT_DAYS, makeBundle, POLICY_SCENARIO } from "./bundle.ts";
import { loadConfig } from "./config.ts";
import { Guard } from "./guard.ts";
import { keygen, loadKeys, PUBLIC_FILE, readPublicKey } from "./keys.ts";
import { Link } from "./link.ts";
import { verifyReceipt } from "./receipt.ts";
import { buildReport, formatReport, type ReportInput } from "./report.ts";
import { DEFAULT_PORT, serve } from "./server.ts";
import { Store } from "./store.ts";

export const GUARD_USAGE = `       ovb guard keygen [--dir DIR]
       ovb guard bundle POLICY.ov --name N --version V [--days 7] [--key DIR] [--scenario policy] --out bundle.json
       ovb guard serve --config guard.config.json [--port N] [--host 127.0.0.1]
       ovb guard check --config guard.config.json request.json
       ovb guard report --config guard.config.json [--since 7d|24h|ISO-TIME] [--json]
       ovb receipt verify receipt.json --bundle bundle.json [--key PUB]`;

const DEFAULT_KEY_DIR = ".snayu/keys";

/** Flags `--name value`, switches `--name` and positional arguments; null on a malformed command line. */
function parse(args: string[], flags: readonly string[], switches: readonly string[] = []): { opts: Record<string, string>; pos: string[] } | null {
  const opts: Record<string, string> = {};
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (switches.includes(k)) {
        if (k in opts) return null;
        opts[k] = "true";
        continue;
      }
      const v = args[i + 1];
      if (!flags.includes(k) || v === undefined || k in opts) return null;
      opts[k] = v;
      i++;
    } else pos.push(a);
  }
  return { opts, pos };
}

/** `7d`, `24h`, `30m` before `now`, or an ISO time. */
export function sinceTime(s: string, now: Date): Date | null {
  const m = /^(\d{1,5})([dhm])$/.exec(s);
  if (m) return new Date(now.getTime() - Number(m[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000 }[m[2] as "d" | "h" | "m"]);
  const t = Date.parse(s);
  return /^\d{4}-\d{2}-\d{2}/.test(s) && !Number.isNaN(t) ? new Date(t) : null;
}

/** The report's input from Guard's own store (decisions after `to` are included: they can resolve a hold). */
export function reportInput(store: Store, from: Date, to: Date): ReportInput {
  const since = from.toISOString();
  const decisions = store.decisionsSince(since);
  return {
    from: since,
    to: to.toISOString(),
    decisions: decisions.map((d) => ({ id: d.id, at: d.at, action: d.action, kind: d.kind as ReportInput["decisions"][number]["kind"], type: d.type, mode: d.mode, decision: d.decision, wouldBe: d.wouldBe, ms: d.ms })),
    approvals: store.approvalsSince(since),
    overrides: decisions.filter((d) => d.override !== null).map((d) => ({ decisionId: d.id })),
    receipts: null,
  };
}

function usage(): number {
  console.error(`usage:\n${GUARD_USAGE}`);
  return 2;
}

export async function guardMain(argv: string[]): Promise<number> {
  const [group, cmd, ...rest] = argv;
  if (group === "receipt" && cmd === "verify") {
    const p = parse(rest, ["bundle", "key"]);
    if (!p || p.pos.length !== 1 || !p.opts.bundle) return usage();
    const keyArg = p.opts.key ?? `${DEFAULT_KEY_DIR}/${PUBLIC_FILE}`;
    if (!p.opts.key && !existsSync(keyArg)) {
      console.error(`no --key given and no ${keyArg}`);
      return 2;
    }
    const receipt = JSON.parse(readFileSync(p.pos[0]!, "utf8"));
    const bundle = JSON.parse(readFileSync(p.opts.bundle, "utf8"));
    const r = await verifyReceipt(receipt, bundle, readPublicKey(keyArg));
    if (r.ok) {
      console.log("ok");
      console.log(r.statement);
      return 0;
    }
    console.log("FAILED");
    for (const x of r.problems) console.log(`  ${x}`);
    return 1;
  }
  if (group !== "guard") return usage();
  if (cmd === "keygen") {
    const p = parse(rest, ["dir"]);
    if (!p || p.pos.length) return usage();
    const dir = p.opts.dir ?? DEFAULT_KEY_DIR;
    const k = await keygen(dir);
    console.log(JSON.stringify({ dir, keyId: k.keyId, publicKey: k.publicKey }));
    return 0;
  }
  if (cmd === "bundle") {
    const p = parse(rest, ["name", "version", "days", "key", "out", "scenario"]);
    if (!p || p.pos.length !== 1 || !p.opts.name || !p.opts.version || !p.opts.out) return usage();
    const days = p.opts.days === undefined ? DEFAULT_DAYS : Number(p.opts.days);
    if (!Number.isFinite(days) || days <= 0) return usage();
    const key = await loadKeys(p.opts.key ?? DEFAULT_KEY_DIR);
    const program = await compilePolicy(p.pos[0]!, p.opts.scenario ?? POLICY_SCENARIO);
    const b = await makeBundle(program, { name: p.opts.name, version: p.opts.version, days }, key);
    writeFileSync(p.opts.out, JSON.stringify(b, null, 1) + "\n");
    console.log(JSON.stringify({ out: p.opts.out, ...b.manifest }));
    return 0;
  }
  if (cmd === "serve") {
    const p = parse(rest, ["config", "port", "host"]);
    if (!p || p.pos.length || !p.opts.config) return usage();
    const host = p.opts.host ?? "127.0.0.1";
    if (!["127.0.0.1", "0.0.0.0", "::1", "::"].includes(host)) {
      console.error("--host must be 127.0.0.1 (default), ::1, or 0.0.0.0 / :: inside a container (publish the port on the host's loopback only)");
      return 2;
    }
    const port = p.opts.port === undefined ? DEFAULT_PORT : Number(p.opts.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) return usage();
    const config = loadConfig(p.opts.config);
    const agent = process.env[config.tokenEnv];
    const approver = process.env[config.approverTokenEnv];
    if (!agent) {
      console.error(`refusing to start: set ${config.tokenEnv} to the agent's API token`);
      return 2;
    }
    if (!approver) {
      console.error(`refusing to start: set ${config.approverTokenEnv} to the approver token (a separate credential from ${config.tokenEnv})`);
      return 2;
    }
    if (agent === approver) {
      console.error(`refusing to start: ${config.tokenEnv} and ${config.approverTokenEnv} hold the same value; an agent could approve its own requests`);
      return 2;
    }
    const linkToken = config.link ? process.env[config.link.tokenEnv] : undefined;
    if (config.link && !linkToken) {
      console.error(`refusing to start: the config links to ${config.link.url}; set ${config.link.tokenEnv} to the link token from the console`);
      return 2;
    }
    if (linkToken && (linkToken === agent || linkToken === approver)) {
      console.error(`refusing to start: ${config.link!.tokenEnv} must differ from the agent and approver tokens`);
      return 2;
    }
    const guard = await Guard.open(p.opts.config);
    const server = serve(guard, { agent, approver }, port, host);
    console.log(`listening http://127.0.0.1:${server.port}`);
    const link = config.link && linkToken ? new Link(guard, linkToken) : null;
    link?.start();
    if (link) console.error(`guard: linked to ${config.link!.url} (outbound only; decisions queue locally while it is unreachable)`);
    const problems = await guard.bundleProblems();
    const m = guard.bundle.manifest;
    console.error(`guard: policy ${m?.name} ${m?.version}, Guard key ${guard.key.keyId}, adapters: ${[...guard.registry.keys()].join(", ") || "none registered"}`);
    for (const x of problems) console.error(`guard: WARNING bundle invalid, every check will hold: ${x}`);
    const stop = async () => {
      await link?.stop();
      server.stop(true);
      guard.close();
      process.exit(0);
    };
    process.on("SIGINT", () => void stop());
    process.on("SIGTERM", () => void stop());
    return 0;
  }
  if (cmd === "report") {
    const p = parse(rest, ["config", "since"], ["json"]);
    if (!p || p.pos.length || !p.opts.config) return usage();
    const now = new Date();
    const from = sinceTime(p.opts.since ?? "7d", now);
    if (!from) return usage();
    const config = loadConfig(p.opts.config);
    const store = new Store(config.db);
    try {
      const report = buildReport(reportInput(store, from, new Date(now.getTime() + 1)));
      console.log(p.opts.json ? JSON.stringify(report, null, 1) : formatReport(report));
      return 0;
    } finally {
      store.close();
    }
  }
  if (cmd === "check") {
    const p = parse(rest, ["config"]);
    if (!p || p.pos.length !== 1 || !p.opts.config) return usage();
    const guard = await Guard.open(p.opts.config);
    try {
      const { request: _r, ...d } = await guard.check(JSON.parse(readFileSync(p.pos[0]!, "utf8")));
      console.log(JSON.stringify(d, null, 1));
      return d.decision === "allow" ? 0 : 1;
    } finally {
      guard.close();
    }
  }
  return usage();
}
