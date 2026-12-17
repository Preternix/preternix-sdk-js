import type { ActorName, CompatActors, PreviousActor } from './generated/catalog.js';

/** One dataset row. Rows are plain JSON objects. */
export type DatasetItem = Record<string, unknown>;

/**
 * Column names for the `compat` option.
 * - `rival`: only the columns of the Actor you used before, in its shapes (a drop-in for existing pipelines).
 * - `merge`: every Preternix column, plus the column names of the Actor you used before next to them.
 */
export type CompatMode = 'rival' | 'merge';

export type RunStatus =
  | 'READY'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'TIMING-OUT'
  | 'TIMED-OUT'
  | 'ABORTING'
  | 'ABORTED';

export const TERMINAL_STATUSES: ReadonlySet<string> = new Set(['SUCCEEDED', 'FAILED', 'TIMED-OUT', 'ABORTED']);

/** Defaults every run starts with unless you change them on the client or on the call. */
export const DEFAULTS = Object.freeze({
  baseUrl: 'https://api.apify.com',
  /** Spend cap per run in USD. Pass `null` or `Infinity` to run without a cap. */
  maxTotalChargeUsd: 5,
  memoryMbytes: 512,
  abortOnTimeout: true,
  maxRetries: 4,
  retryDelayMs: 500,
  maxRetryDelayMs: 15_000,
  requestTimeoutSecs: 90,
  pageSize: 1000,
  /** Extra wait after `timeoutSecs` for Apify to mark a run TIMED-OUT before the SDK stops waiting. */
  timeoutGraceSecs: 30,
});

export interface ClientOptions {
  /** Apify API token. Defaults to the `APIFY_TOKEN` environment variable. */
  token?: string | undefined;
  /** Apify API address. Defaults to `https://api.apify.com`. */
  baseUrl?: string | undefined;
  /** Default spend cap per run in USD, sent to Apify as `maxTotalChargeUsd`. Default 5. `null` or `Infinity` turns it off. */
  maxTotalChargeUsd?: number | null | undefined;
  /** Default run memory in MB. Default 512. */
  memoryMbytes?: number | undefined;
  /** Default run time limit in seconds. Default: the Actor's own setting. */
  timeoutSecs?: number | undefined;
  /** Abort a run when the SDK stops waiting for it. Default true. */
  abortOnTimeout?: boolean | undefined;
  /** Retries for rate limits, server errors and dropped connections. Default 4. */
  maxRetries?: number | undefined;
  /** First retry delay in milliseconds; each retry doubles it. Default 500. */
  retryDelayMs?: number | undefined;
  /** Longest retry delay in milliseconds. Default 15000. */
  maxRetryDelayMs?: number | undefined;
  /** Time limit for one HTTP request in seconds. Default 90. */
  requestTimeoutSecs?: number | undefined;
  /** A `fetch` implementation. Defaults to the global `fetch`. */
  fetch?: typeof fetch | undefined;
  /** Text added to the User-Agent header, e.g. `my-app/2.1`. */
  userAgent?: string | undefined;
}

export interface RunOptions {
  /** Spend cap for this run in USD. `null` or `Infinity` turns it off. Default: the client setting (5). */
  maxTotalChargeUsd?: number | null | undefined;
  /** Run memory in MB, a power of 2 from 128 to 32768. Default 512. */
  memoryMbytes?: number | undefined;
  /** Run time limit in seconds, enforced by Apify. Default: the Actor's own setting. */
  timeoutSecs?: number | undefined;
  /**
   * How long to wait for the run to finish, in seconds. `0` returns as soon as the run has started.
   * Default: until it finishes, or `timeoutSecs` plus 30 seconds when a time limit is set.
   */
  waitSecs?: number | undefined;
  /** Abort the run when the SDK stops waiting for it, so it stops charging. Default true. */
  abortOnTimeout?: boolean | undefined;
  /** Actor build tag or number, e.g. `latest`. Default: the Actor's default build. */
  build?: string | undefined;
}

export interface CallOptions<N extends ActorName = ActorName> extends RunOptions {
  /** Return rows with the column names of the Actor you used before. Off by default. */
  compat?: CompatMode | false | undefined;
  /** Which Actor's column names `compat` returns. Default: the first one listed for this Actor. */
  compatActor?: CompatActors[N] | undefined;
}

/** Options for `client.run(runId)`, which reattaches to a run started earlier. */
export interface AttachOptions {
  compat?: CompatMode | false | undefined;
  compatActor?: PreviousActor | undefined;
  waitSecs?: number | undefined;
  abortOnTimeout?: boolean | undefined;
  /** The run's time limit, so `wait()` knows how long to wait by default. */
  timeoutSecs?: number | undefined;
}

export interface DropInOptions extends RunOptions {
  /** Default `rival`. Pass `false` for plain Preternix rows. */
  compat?: CompatMode | false | undefined;
}

export interface WaitOptions {
  /** Seconds to wait. Default: the run's call options. */
  waitSecs?: number | undefined;
  /** Abort the run when the wait ends first. Default: the run's call options. */
  abortOnTimeout?: boolean | undefined;
}

export interface ItemsOptions {
  /** Rows per request. Default 1000. */
  pageSize?: number | undefined;
  /** Most rows to return. Default: every row. */
  limit?: number | undefined;
  /** Rows to skip from the start of the dataset. Default 0. */
  offset?: number | undefined;
  /** Only these top-level fields of each Preternix row. */
  fields?: readonly string[] | undefined;
  /** Overrides the run's `compat` setting for these rows. */
  compat?: CompatMode | false | undefined;
  /** Overrides the run's `compatActor` setting for these rows. */
  compatActor?: PreviousActor | undefined;
}

/** An input option the SDK changed or left out when converting a saved input, with the reason. */
export interface InputWarning {
  readonly field: string;
  readonly reason: string;
}

/** The Apify run object. Fields the SDK reads are typed; every other field is kept as Apify sent it. */
export interface RunInfo {
  readonly id: string;
  readonly actId: string;
  readonly status: RunStatus;
  readonly statusMessage?: string | null;
  readonly startedAt?: string;
  readonly finishedAt?: string | null;
  readonly defaultDatasetId: string;
  readonly defaultKeyValueStoreId?: string;
  readonly options?: {
    readonly build?: string;
    readonly timeoutSecs?: number;
    readonly memoryMbytes?: number;
    readonly maxTotalChargeUsd?: number;
    readonly [key: string]: unknown;
  };
  readonly chargedEventCounts?: Readonly<Record<string, number>>;
  readonly pricingInfo?: {
    readonly pricingModel?: string;
    readonly pricingPerEvent?: {
      readonly actorChargeEvents?: Readonly<Record<string, { readonly eventPriceUsd?: number; readonly eventTitle?: string }>>;
    };
    readonly [key: string]: unknown;
  };
  readonly usageTotalUsd?: number;
  readonly [key: string]: unknown;
}
