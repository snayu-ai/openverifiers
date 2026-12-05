/**
 * `ovb guard ...` and `ovb receipt verify`, called from src/cli.ts.
 *
 *   ovb guard keygen [--dir DIR]
 *   ovb guard bundle POLICY.ov --name N --version V [--days 7] [--key DIR] [--scenario policy] --out bundle.json
 *   ovb guard serve --config guard.config.json [--port N]
 *   ovb guard check --config guard.config.json request.json
 *   ovb receipt verify receipt.json --bundle bundle.json [--key PUB]
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { compilePolicy, DEFAULT_DAYS, makeBundle, POLICY_SCENARIO } from "./bundle.ts";
import { loadConfig } from "./config.ts";
import { Guard } from "./guard.ts";
import { keygen, loadKeys, PUBLIC_FILE, readPublicKey } from "./keys.ts";
import { verifyReceipt } from "./receipt.ts";
import { DEFAULT_PORT, serve } from "./server.ts";

export const GUARD_USAGE = `       ovb guard keygen [--dir DIR]
       ovb guard bundle POLICY.ov --name N --version V [--days 7] [--key DIR] [--scenario policy] --out bundle.json
       ovb guard serve --config guard.config.json [--port N]
       ovb guard check --config guard.config.json request.json
       ovb receipt verify receipt.json --bundle bundle.json [--key PUB]`;

const DEFAULT_KEY_DIR = ".snayu/keys";

/** Flags `--name value` and positional arguments; null on a malformed command line. */
function parse(args: string[], flags: readonly string[]): { opts: Record<string, string>; pos: string[] } | null {
  const opts: Record<string, string> = {};
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const v = args[i + 1];
      if (!flags.includes(k) || v === undefined || k in opts) return null;
      opts[k] = v;
      i++;
    } else pos.push(a);
  }
  return { opts, pos };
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
    const p = parse(rest, ["config", "port"]);
    if (!p || p.pos.length || !p.opts.config) return usage();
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
    const guard = await Guard.open(p.opts.config);
    const server = serve(guard, { agent, approver }, port);
    console.log(`listening http://127.0.0.1:${server.port}`);
    const problems = await guard.bundleProblems();
    const m = guard.bundle.manifest;
    console.error(`guard: policy ${m?.name} ${m?.version}, Guard key ${guard.key.keyId}, adapters: ${[...guard.registry.keys()].join(", ") || "none registered"}`);
    for (const x of problems) console.error(`guard: WARNING bundle invalid, every check will hold: ${x}`);
    const stop = () => {
      server.stop(true);
      guard.close();
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    return 0;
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
