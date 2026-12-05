/** The built-in fact adapters, keyed by adapter name (GUARD.md section 3). */

import type { Adapter } from "./types.ts";
import { gitAdapter } from "./git.ts";
import { junitAdapter } from "./junit.ts";
import { ledgerAdapter } from "./ledger.ts";
import { stripeAdapter } from "./stripe.ts";
import { testsAdapter } from "./tests.ts";

export { gitAdapter, junitAdapter, ledgerAdapter, stripeAdapter, testsAdapter };
export type { GitInput } from "./git.ts";
export type { JunitInput } from "./junit.ts";
export type { LedgerInput } from "./ledger.ts";
export type { StripeInput } from "./stripe.ts";
export type { TestsInput } from "./tests.ts";

export const builtinAdapters: Record<string, Adapter<any>> = {
  git: gitAdapter,
  tests: testsAdapter,
  junit: junitAdapter,
  ledger: ledgerAdapter,
  stripe: stripeAdapter,
};
