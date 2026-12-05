/**
 * The fact-adapter protocol: how the outside world becomes facts the kernel can use.
 * Contract from GUARD.md section 3. Untrusted: adapters only report what a source said; the
 * kernel and checker decide what follows from it.
 */

/** A symbol (plain string), an exact integer, a string literal, or an exact decimal. */
export type FactArg = string | number | { str: string } | { num: string };

export interface FactSource {
  /** Adapter name, such as "git", "stripe", "ledger". */
  adapter: string;
  /** Adapter version, so a receipt says which code read the source. */
  version: string;
  /** Where the record lives: "git:/repo@a1b2c3", "stripe:charge/ch_123", "file:/ledger.csv#L12". */
  uri: string;
  /** ISO 8601 time the record was read. */
  fetchedAt: string;
  /** "sha256:<hex>" of the raw record bytes the fact came from. */
  contentHash: string;
}

export interface FactRecord {
  pred: string;
  args: FactArg[];
  /** A stated negative fact (`not pred(args)`), when the source says so explicitly. */
  neg?: boolean;
  source: FactSource;
}

export interface AdapterError {
  adapter: string;
  message: string;
  /** True when trying again later may succeed (network, rate limit). */
  retriable: boolean;
}

export interface AdapterResult {
  facts: FactRecord[];
  errors: AdapterError[];
}

export interface Adapter<Input> {
  name: string;
  version: string;
  /** Read the source and report facts. Never throws for a source failure: report an error. */
  collect(input: Input, signal?: AbortSignal): Promise<AdapterResult>;
}
