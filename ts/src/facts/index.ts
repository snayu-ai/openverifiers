/** The built-in fact adapters, keyed by adapter name (GUARD.md section 3). */

import type { Adapter } from "./types.ts";
import { gitAdapter } from "./git.ts";
import { githubAdapter } from "./github.ts";
import { httpAdapter } from "./http.ts";
import { jsonAdapter } from "./json.ts";
import { junitAdapter } from "./junit.ts";
import { ledgerAdapter } from "./ledger.ts";
import { sarifAdapter } from "./sarif.ts";
import { stripeAdapter } from "./stripe.ts";
import { testsAdapter } from "./tests.ts";

export { gitAdapter, githubAdapter, httpAdapter, jsonAdapter, junitAdapter, ledgerAdapter, sarifAdapter, stripeAdapter, testsAdapter };
export type { GitInput } from "./git.ts";
export type { GithubInput } from "./github.ts";
export type { HttpInput } from "./http.ts";
export type { JsonInput, JsonMapping, JsonArgSpec } from "./json.ts";
export type { JunitInput } from "./junit.ts";
export type { LedgerInput } from "./ledger.ts";
export type { SarifInput } from "./sarif.ts";
export type { StripeInput } from "./stripe.ts";
export type { TestsInput } from "./tests.ts";

export const builtinAdapters: Record<string, Adapter<any>> = {
  git: gitAdapter,
  tests: testsAdapter,
  junit: junitAdapter,
  sarif: sarifAdapter,
  github: githubAdapter,
  http: httpAdapter,
  stripe: stripeAdapter,
  ledger: ledgerAdapter,
  json: jsonAdapter,
};
