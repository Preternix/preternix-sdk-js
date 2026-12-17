import { loadCompat } from './compat.js';
import { PreternixApiError, PreternixRunError, PreternixTimeoutError, PreternixValidationError } from './errors.js';
import { ACTORS, type ActorInfo, type ActorName, type PreviousActor } from './generated/catalog.js';
import { sleep, type Transport } from './http.js';
import { checkCompat, checkCount } from './validate.js';
import {
  DEFAULTS,
  TERMINAL_STATUSES,
  type CompatMode,
  type DatasetItem,
  type InputWarning,
  type ItemsOptions,
  type RunInfo,
  type RunStatus,
  type WaitOptions,
} from './options.js';

const MAX_WAIT_FOR_FINISH_SECS = 60;
const IDLE_POLL_MS = 250;
const MAX_PAGE_SIZE = 250_000;

const ACTOR_BY_ID: ReadonlyMap<string, ActorInfo> = new Map(Object.values(ACTORS).map((a) => [a.id, a]));

/** The Preternix Actor behind an Actor ID, if it is one of the SDK's Actors. */
export function actorById(id: string): ActorInfo | undefined {
  return ACTOR_BY_ID.get(id);
}

/** @internal How a run was started. */
export interface RunSettings {
  /** Seconds `wait()` waits by default; undefined waits until the run finishes. */
  waitSecs: number | undefined;
  timeoutSecs: number | undefined;
  abortOnTimeout: boolean;
  compat: CompatMode | false;
  compatActor: PreviousActor | undefined;
  inputWarnings: readonly InputWarning[];
}

/** @internal Checks the run object Apify sent. */
export function parseRun(data: unknown): RunInfo {
  const run = (data as { data?: unknown } | undefined)?.data as Record<string, unknown> | undefined;
  if (!run || typeof run !== 'object'
    || typeof run['id'] !== 'string' || typeof run['actId'] !== 'string'
    || typeof run['status'] !== 'string' || typeof run['defaultDatasetId'] !== 'string') {
    throw new PreternixApiError('Apify sent a run object without id, actId, status or defaultDatasetId.');
  }
  return run as unknown as RunInfo;
}

/** One Actor run on Apify. Read its rows with `items()` or `collect()`, wait with `wait()`, stop it with `abort()`. */
export class Run<Row extends DatasetItem = DatasetItem> {
  readonly #transport: Transport;
  readonly #settings: RunSettings;
  #info: RunInfo;

  /** @internal Use the client methods to start or reattach runs. */
  constructor(transport: Transport, info: RunInfo, settings: RunSettings) {
    this.#transport = transport;
    this.#info = info;
    this.#settings = settings;
  }

  /** The Apify run object as last read. */
  get info(): RunInfo {
    return this.#info;
  }

  /** Run ID to save if you need to reattach later. */
  get id(): string {
    return this.#info.id;
  }

  /** The immutable Actor ID the run belongs to. */
  get actorId(): string {
    return this.#info.actId;
  }

  /** The Preternix Actor, when the run belongs to one of the SDK's Actors. */
  get actorName(): ActorName | undefined {
    return actorById(this.#info.actId)?.name;
  }

  /** Last observed Apify status. Call refresh() for an update. */
  get status(): RunStatus {
    return this.#info.status;
  }

  /** ID of the default dataset containing the saved rows. */
  get datasetId(): string {
    return this.#info.defaultDatasetId;
  }

  /** Whether the run has stopped, including failure, timeout or cancellation. */
  get finished(): boolean {
    return TERMINAL_STATUSES.has(this.#info.status);
  }

  /** Whether Apify reported a successful run. */
  get succeeded(): boolean {
    return this.#info.status === 'SUCCEEDED';
  }

  /** Input options the SDK changed or left out when it converted a saved input (`dropIn`). */
  get inputWarnings(): readonly InputWarning[] {
    return this.#settings.inputWarnings;
  }

  /** Link to the run and its logs in Apify Console. */
  get consoleUrl(): string {
    return `https://console.apify.com/view/runs/${this.#info.id}`;
  }

  /** The spend cap Apify applied to this run, in USD. */
  get maxTotalChargeUsd(): number | undefined {
    const cap = this.#info.options?.maxTotalChargeUsd;
    return typeof cap === 'number' ? cap : undefined;
  }

  /** What the run has charged so far, in USD, from its charged event counts and event prices. */
  get chargedUsd(): number | undefined {
    const counts = this.#info.chargedEventCounts;
    const events = this.#info.pricingInfo?.pricingPerEvent?.actorChargeEvents;
    if (!counts || !events) return undefined;
    let total = 0;
    for (const [event, count] of Object.entries(counts)) {
      const price = events[event]?.eventPriceUsd;
      if (typeof count !== 'number' || typeof price !== 'number') return undefined;
      total += count * price;
    }
    return Math.round(total * 1e6) / 1e6;
  }

  /**
   * True when the spend cap stopped the run early: what is left of the cap cannot pay for one more row.
   * The rows you got are complete and charged; raise `maxTotalChargeUsd` to get more.
   */
  get budgetReached(): boolean {
    const cap = this.maxTotalChargeUsd;
    const charged = this.chargedUsd;
    const events = this.#info.pricingInfo?.pricingPerEvent?.actorChargeEvents;
    if (cap === undefined || charged === undefined || !events) return false;
    const primary = actorById(this.#info.actId)?.primaryEvent;
    const prices = Object.values(events).map((e) => e.eventPriceUsd).filter((p): p is number => typeof p === 'number' && p > 0);
    const rowPrice = (primary !== undefined ? events[primary]?.eventPriceUsd : undefined) ?? (prices.length ? Math.min(...prices) : undefined);
    return rowPrice !== undefined && charged + rowPrice > cap + 1e-9;
  }

  /** Reads the run again. `waitForFinish` (0 to 60 seconds) lets Apify hold the answer until the run ends. */
  async refresh(waitForFinish = 0): Promise<this> {
    checkCount('waitForFinish', waitForFinish, 0, MAX_WAIT_FOR_FINISH_SECS);
    const response = await this.#transport.request({
      method: 'GET',
      path: `/actor-runs/${encodeURIComponent(this.id)}`,
      query: { waitForFinish: waitForFinish > 0 ? waitForFinish : undefined },
      retry: 'always',
      timeoutMs: Math.max(this.#transport.requestTimeoutMs, (waitForFinish + 30) * 1000),
    });
    this.#info = parseRun(response.data);
    return this;
  }

  /**
   * Waits until the run finishes. Resolves when it SUCCEEDED; throws PreternixRunError when it FAILED, was
   * ABORTED or TIMED-OUT, and PreternixTimeoutError when the wait ends first (aborting the run unless
   * `abortOnTimeout` is false).
   */
  async wait(options: WaitOptions = {}): Promise<this> {
    const timeoutSecs = this.#settings.timeoutSecs;
    const waitSecs = options.waitSecs ?? this.#settings.waitSecs
      ?? (timeoutSecs !== undefined ? timeoutSecs + DEFAULTS.timeoutGraceSecs : undefined);
    const abortOnTimeout = options.abortOnTimeout ?? this.#settings.abortOnTimeout;
    if (waitSecs !== undefined && !(waitSecs >= 0)) {
      throw new PreternixValidationError(`waitSecs must be 0 or more, got ${String(waitSecs)}.`);
    }
    const deadline = waitSecs === undefined ? Infinity : Date.now() + waitSecs * 1000;
    let polled = false;
    while (!this.finished) {
      const remaining = deadline - Date.now();
      if (remaining <= 0 && polled) {
        await this.#stopWaiting(abortOnTimeout, waitSecs ?? 0);
        break;
      }
      polled = true;
      const waitForFinish = Math.max(0, Math.min(MAX_WAIT_FOR_FINISH_SECS, Math.floor(remaining / 1000)));
      await this.refresh(waitForFinish);
      if (!this.finished && waitForFinish === 0) await sleep(Math.max(0, Math.min(IDLE_POLL_MS, deadline - Date.now())));
    }
    if (!this.succeeded) {
      const note = this.#info.statusMessage ? `: ${this.#info.statusMessage}` : '';
      throw new PreternixRunError(
        `Run ${this.id} ended with status ${this.status}${note}. Rows it saved before it stopped are still readable with error.run.items(). Log: ${this.consoleUrl}`,
        this as Run<DatasetItem>,
      );
    }
    return this;
  }

  /**
   * The wait ran out: aborts the run (unless told not to) and throws PreternixTimeoutError. Returns normally only
   * when the run finished on its own just before the abort, so `wait()` reports its real outcome.
   */
  async #stopWaiting(abort: boolean, waitSecs: number): Promise<void> {
    const self = this as Run<DatasetItem>;
    if (!abort) {
      throw new PreternixTimeoutError(
        `Stopped waiting for run ${this.id} after ${waitSecs} s. It is still ${this.status}: reattach with client.run('${this.id}') or stop it with run.abort().`,
        self, false);
    }
    try {
      await this.abort();
    } catch (err) {
      try {
        await this.refresh();
      } catch {
        // Keep the abort error below.
      }
      if (this.finished) return;
      throw new PreternixTimeoutError(
        `Stopped waiting for run ${this.id} after ${waitSecs} s and could not abort it (${err instanceof Error ? err.message : String(err)}). Abort it in Apify Console so it stops charging: ${this.consoleUrl}`,
        self, false, { cause: err });
    }
    if (this.status !== 'ABORTED' && this.status !== 'ABORTING' && this.finished) return;
    throw new PreternixTimeoutError(
      `Stopped waiting for run ${this.id} after ${waitSecs} s and aborted it so it stops charging. Rows it saved before that are still readable with error.run.items().`,
      self, true);
  }

  /** Aborts the run. `gracefully` gives the Actor a few seconds to save its state first. */
  async abort(options: { gracefully?: boolean | undefined } = {}): Promise<this> {
    const response = await this.#transport.request({
      method: 'POST',
      path: `/actor-runs/${encodeURIComponent(this.id)}/abort`,
      query: { gracefully: options.gracefully ? true : undefined },
      retry: 'always',
    });
    this.#info = parseRun(response.data);
    return this;
  }

  #compatFor(options: ItemsOptions): { mode: CompatMode; actor: PreviousActor } | undefined {
    const mode = options.compat !== undefined ? checkCompat(options.compat) : this.#settings.compat;
    if (mode === false) return undefined;
    const allowed: readonly PreviousActor[] = actorById(this.#info.actId)?.compatActors ?? [];
    const actor = options.compatActor ?? this.#settings.compatActor ?? allowed[0];
    if (actor === undefined || !allowed.includes(actor)) {
      throw new PreternixValidationError(
        `compat has no column map for ${String(actor)} on this Actor. Available: ${allowed.join(', ') || 'none'}.`);
    }
    return { mode, actor };
  }

  /**
   * Every row of the run's dataset, one page at a time. With `compat`, rows come back with the column names of the
   * Actor you used before.
   */
  async *items(options: ItemsOptions = {}): AsyncGenerator<Row, void, undefined> {
    const pageSize = options.pageSize ?? DEFAULTS.pageSize;
    checkCount('pageSize', pageSize, 1, MAX_PAGE_SIZE);
    checkCount('limit', options.limit, 0);
    checkCount('offset', options.offset, 0);
    const compat = this.#compatFor(options);
    const mapper = compat ? await loadCompat() : undefined;
    let offset = options.offset ?? 0;
    let remaining = options.limit ?? Infinity;
    while (remaining > 0) {
      const limit = Math.min(pageSize, remaining);
      const response = await this.#transport.request({
        method: 'GET',
        path: `/datasets/${encodeURIComponent(this.datasetId)}/items`,
        query: {
          format: 'json',
          skipHidden: true,
          offset,
          limit,
          fields: options.fields?.length ? options.fields.join(',') : undefined,
        },
        retry: 'always',
      });
      const rows = response.data ?? [];
      if (!Array.isArray(rows) || rows.some((r) => r === null || typeof r !== 'object' || Array.isArray(r))) {
        throw new PreternixApiError(`Dataset ${this.datasetId} sent rows that are not JSON objects.`);
      }
      const page = mapper && compat ? mapper.normalizeRows(compat.actor, rows, { mode: compat.mode }) : rows;
      for (const row of page) yield row as Row;
      offset += rows.length;
      remaining -= rows.length;
      const total = Number(response.headers.get('x-apify-pagination-total') ?? NaN);
      if (rows.length < limit || (Number.isFinite(total) && offset >= total)) break;
    }
  }

  /** Every row of the run's dataset as one array. Same options as `items()`. */
  async collect(options: ItemsOptions = {}): Promise<Row[]> {
    const rows: Row[] = [];
    for await (const row of this.items(options)) rows.push(row);
    return rows;
  }

  toJSON(): RunInfo {
    return this.#info;
  }
}
