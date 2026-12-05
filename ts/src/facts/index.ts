/** The built-in fact adapters, keyed by adapter name (GUARD.md section 3). */

import type { Adapter } from "./types.ts";
import { gitAdapter } from "./git.ts";
import { junitAdapter } from "./junit.ts";
import { testsAdapter } from "./tests.ts";

export { gitAdapter, junitAdapter, testsAdapter };
export type { GitInput } from "./git.ts";
export type { JunitInput } from "./junit.ts";
export type { TestsInput } from "./tests.ts";

export const builtinAdapters: Record<string, Adapter<any>> = {
  git: gitAdapter,
  tests: testsAdapter,
  junit: junitAdapter,
};
