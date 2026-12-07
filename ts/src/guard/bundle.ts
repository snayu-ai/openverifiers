/**
 * Policy bundles (GUARD.md section 5): `{ manifest, program, signature }`.
 *
 * A policy `.ov` file is lowered to the kernel's RawOV JSON by the Python front end
 * (`scripts/ov2raw.py`). The front end needs one scenario to lower, so a policy file holds a
 * scenario named `policy` with no request facts; Guard adds those per request.
 *
 * The lowering is untrusted (backlog T0: it has given false PROVEN answers on equation
 * solving with division). Guard policies use comparisons and arithmetic on known values,
 * which the kernel evaluates and its checker re-checks; nothing is solved.
 */

import { isAbsolute, join, relative, resolve } from "node:path";
import { programFromJson } from "../canon.ts";

export * from "./manifest.ts";

export const TS_DIR = resolve(import.meta.dir, "..", "..");
export const POLICY_SCENARIO = "policy";

/**
 * Lower a policy `.ov` file with the Python front end. Runs, from `ts/`:
 * `uv run --project .. python scripts/ov2raw.py FILE.ov --scenario policy` (no shell).
 * The path is passed relative to `ts/` (e.g. `../drafts/policies/guard/refund.ov`), so spans
 * (and the policy hash) do not depend on where the repository is checked out.
 */
export async function compilePolicy(file: string, scenario = POLICY_SCENARIO): Promise<unknown> {
  const abs = resolve(file);
  const rel = relative(TS_DIR, abs);
  const arg = isAbsolute(rel) ? abs : rel;
  const proc = Bun.spawn(["uv", "run", "--project", "..", "python", join("scripts", "ov2raw.py"), arg, "--scenario", scenario], {
    cwd: TS_DIR,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`ov2raw failed on ${file} (exit ${code}):\n${err.trim()}`);
  const json = JSON.parse(out);
  programFromJson(json); // refuse anything that is not a canonical program
  return json;
}

