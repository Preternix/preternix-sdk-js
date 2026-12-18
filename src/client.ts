import { loadCompat } from './compat.js';
import { PreternixAuthError, PreternixValidationError } from './errors.js';
import {
  ACTORS,
  PREVIOUS_ACTORS,
  type ActorInfo,
  type ActorName,
  type PreviousActor,
  type PreviousActorInfo,
} from './generated/catalog.js';
import type { ActorInputs } from './generated/inputs.js';
import { createResources, type Resources } from './generated/resources.js';
import { Transport } from './http.js';
import {
  DEFAULTS,
  type AttachOptions,
  type CallOptions,
  type ClientOptions,
  type CompatMode,
  type DatasetItem,
  type DropInOptions,
  type InputWarning,
  type RunOptions,
} from './options.js';
import { Run, parseRun, type RunSettings } from './run.js';
import {
  checkBool,
  checkBuild,
  checkCap,
  checkCompat,
  checkCount,
  checkInput,
  checkMemory,
  checkTimeout,
  checkWait,
} from './validate.js';

interface Resolved {
  maxTotalChargeUsd: number | undefined;
  memoryMbytes: number;
  timeoutSecs: number | undefined;
  waitSecs: number | undefined;
  abortOnTimeout: boolean;
  build: string | undefined;
}

/** Runs one Preternix Actor by name, Store name or Actor ID. */
export interface ActorHandle<N extends ActorName = ActorName> {
  readonly info: ActorInfo;
  /** Starts the run and waits for it to finish (unless `waitSecs` says otherwise). */
  call(input?: ActorInputs[N], options?: CallOptions<N>): Promise<Run<DatasetItem>>;
  /** Starts the run and returns at once. Same as `call` with `waitSecs: 0`. */
  start(input?: ActorInputs[N], options?: CallOptions<N>): Promise<Run<DatasetItem>>;
}

/** Runs the Preternix replacement of an Actor you used before, with your saved input and its column names. */
export interface DropIn {
  readonly previousActor: PreviousActorInfo;
  readonly actor: ActorInfo;
  /** Your saved input for the previous Actor, rewritten for the Preternix Actor, with a warning per changed option. */
  convertInput(input?: Record<string, unknown>): Promise<{ input: Record<string, unknown>; warnings: InputWarning[] }>;
  /** Converts the input, runs the Preternix Actor and returns rows with the previous Actor's column names. */
  call(input?: Record<string, unknown>, options?: DropInOptions): Promise<Run<DatasetItem>>;
}

const ID_RE = /^[A-Za-z0-9]{17}$/;
const ACTOR_KEYS: ReadonlyMap<string, ActorInfo> = new Map(
  Object.values(ACTORS).flatMap((a) => [[a.name, a], [a.storeName, a], [a.id, a]] as [string, ActorInfo][]),
);
const PREVIOUS_KEYS: ReadonlyMap<string, PreviousActorInfo> = new Map(
  Object.values(PREVIOUS_ACTORS).flatMap((p) => [[p.actor.toLowerCase(), p], [p.actorId, p]] as [string, PreviousActorInfo][]),
);

/** "owner/name", "owner~name", an Apify Store or Console URL, or an Actor ID, as one lookup key. */
function actorKey(ref: string): string {
  let key = ref.trim().replace(/^https?:\/\/(www\.|console\.)?apify\.com\//i, '').replace(/^(actors|acts)\//i, '');
  key = key.replace(/[?#].*$/, '').replace(/\/+$/, '');
  return ID_RE.test(key) ? key : key.replace('~', '/').toLowerCase();
}

/** The Preternix Actor for a name (`google-maps-scraper`), Store name (`deepmine/google-maps-scraper`) or Actor ID. */
export function resolveActor(ref: string): ActorInfo {
  const info = typeof ref === 'string' ? ACTOR_KEYS.get(actorKey(ref)) : undefined;
  if (!info) {
    throw new PreternixValidationError(
      `Unknown Preternix Actor "${String(ref)}". Known Actors: ${Object.keys(ACTORS).join(', ')}.`);
  }
  return info;
}

/** The Actor you used before, by `owner/name`, `owner~name`, Store URL or Actor ID. */
export function resolvePreviousActor(ref: string): PreviousActorInfo {
  const info = typeof ref === 'string' ? PREVIOUS_KEYS.get(actorKey(ref)) : undefined;
  if (!info) {
    throw new PreternixValidationError(
      `No Preternix drop-in is listed for "${String(ref)}". Supported: ${Object.keys(PREVIOUS_ACTORS).join(', ')}.`);
  }
  return info;
}

function envToken(): string | undefined {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.['APIFY_TOKEN'] || undefined;
}

/** The typed resource methods (`client.googleMaps.search`, `client.tiktok.search`, ...). */
export interface PreternixClient extends Resources {}

/**
 * Typed client for Preternix Actors on Apify. Every call uses the Actor's immutable ID, a 512 MB default memory
 * and a spend cap per run.
 */
export class PreternixClient {
  readonly #transport: Transport;
  readonly #defaults: Resolved;

  constructor(options: ClientOptions = {}) {
    const rawToken = options.token ?? envToken();
    const token = typeof rawToken === 'string' ? rawToken.trim() : undefined;
    if (!token) {
      throw new PreternixAuthError('No Apify API token. Pass { token } or set the APIFY_TOKEN environment variable.');
    }
    const fetchImpl = options.fetch ?? (globalThis as { fetch?: typeof fetch }).fetch;
    if (typeof fetchImpl !== 'function') {
      throw new PreternixValidationError('No fetch function. Use Node.js 18.17 or newer, or pass { fetch }.');
    }
    checkCount('maxRetries', options.maxRetries, 0, 20);
    checkCount('retryDelayMs', options.retryDelayMs, 0);
    checkCount('maxRetryDelayMs', options.maxRetryDelayMs, 0);
    const requestTimeoutSecs = options.requestTimeoutSecs ?? DEFAULTS.requestTimeoutSecs;
    if (!(typeof requestTimeoutSecs === 'number' && requestTimeoutSecs > 0 && Number.isFinite(requestTimeoutSecs))) {
      throw new PreternixValidationError(`requestTimeoutSecs must be more than 0, got ${String(requestTimeoutSecs)}.`);
    }
    if (/\s/.test(token)) {
      throw new PreternixAuthError('Pass one Apify API token without spaces or a Bearer prefix.');
    }
    this.#defaults = {
      maxTotalChargeUsd: checkCap(options.maxTotalChargeUsd === undefined ? DEFAULTS.maxTotalChargeUsd : options.maxTotalChargeUsd),
      memoryMbytes: checkMemory(options.memoryMbytes ?? DEFAULTS.memoryMbytes),
      timeoutSecs: checkTimeout(options.timeoutSecs),
      waitSecs: undefined,
      abortOnTimeout: checkBool('abortOnTimeout', options.abortOnTimeout) ?? DEFAULTS.abortOnTimeout,
      build: undefined,
    };
    this.#transport = new Transport({
      token,
      baseUrl: (options.baseUrl ?? DEFAULTS.baseUrl).replace(/\/+$/, ''),
      maxRetries: options.maxRetries ?? DEFAULTS.maxRetries,
      retryDelayMs: options.retryDelayMs ?? DEFAULTS.retryDelayMs,
      maxRetryDelayMs: options.maxRetryDelayMs ?? DEFAULTS.maxRetryDelayMs,
      requestTimeoutMs: Math.round(requestTimeoutSecs * 1000),
      fetch: fetchImpl,
      userAgent: options.userAgent,
    });
    Object.assign(this, createResources((name, input, callOptions) => this.#invoke(name, input, callOptions)));
  }

  #resolve(options: RunOptions | undefined): Resolved {
    const o = options ?? {};
    return {
      maxTotalChargeUsd: o.maxTotalChargeUsd === undefined ? this.#defaults.maxTotalChargeUsd : checkCap(o.maxTotalChargeUsd),
      memoryMbytes: o.memoryMbytes === undefined ? this.#defaults.memoryMbytes : checkMemory(o.memoryMbytes),
      timeoutSecs: o.timeoutSecs === undefined ? this.#defaults.timeoutSecs : checkTimeout(o.timeoutSecs),
      waitSecs: checkWait(o.waitSecs),
      abortOnTimeout: checkBool('abortOnTimeout', o.abortOnTimeout) ?? this.#defaults.abortOnTimeout,
      build: checkBuild(o.build),
    };
  }

  async #invoke(name: ActorName, input: object | undefined, options: CallOptions<ActorName> | undefined): Promise<Run<DatasetItem>> {
    const info = resolveActor(name);
    const run = this.#resolve(options);
    const body = checkInput(input);
    const compat = checkCompat(options?.compat);
    const compatActor = options?.compatActor;
    if (compatActor !== undefined && !info.compatActors.includes(compatActor)) {
      throw new PreternixValidationError(
        `compatActor ${String(compatActor)} has no column map for ${info.storeName}. Available: ${info.compatActors.join(', ') || 'none'}.`);
    }
    if (compat && info.compatActors.length === 0) {
      throw new PreternixValidationError(`${info.storeName} has no column map, so compat is not available. Run it without compat.`);
    }
    return this.#start(info, body, run, { compat, compatActor: compat ? compatActor ?? info.compatActors[0] : compatActor, inputWarnings: [] });
  }

  async #start(
    info: ActorInfo,
    input: Record<string, unknown>,
    run: Resolved,
    extra: { compat: CompatMode | false; compatActor: PreviousActor | undefined; inputWarnings: readonly InputWarning[] },
  ): Promise<Run<DatasetItem>> {
    const response = await this.#transport.request({
      method: 'POST',
      path: `/acts/${encodeURIComponent(info.id)}/runs`,
      query: {
        memory: run.memoryMbytes,
        timeout: run.timeoutSecs,
        maxTotalChargeUsd: run.maxTotalChargeUsd,
        build: run.build,
      },
      body: input,
      retry: 'unsent',
    });
    const settings: RunSettings = {
      waitSecs: run.waitSecs !== undefined && run.waitSecs > 0 ? run.waitSecs : undefined,
      timeoutSecs: run.timeoutSecs,
      abortOnTimeout: run.abortOnTimeout,
      ...extra,
    };
    const started = new Run<DatasetItem>(this.#transport, parseRun(response.data), settings);
    return run.waitSecs === 0 ? started : started.wait();
  }

  /** Any of the SDK's Actors by name (`google-maps-scraper`), Store name or immutable Actor ID. */
  actor<N extends ActorName>(ref: N | string): ActorHandle<N> {
    const info = resolveActor(ref);
    const call = (input?: object, options?: CallOptions<N>) =>
      this.#invoke(info.name, input, options as CallOptions<ActorName> | undefined);
    return Object.freeze({
      info,
      call,
      start: (input?: object, options?: CallOptions<N>) => call(input, { ...options, waitSecs: 0 }),
    }) as ActorHandle<N>;
  }

  /** Reattaches to a run you started earlier, e.g. after `waitSecs: 0` or a PreternixTimeoutError. */
  async run(runId: string, options: AttachOptions = {}): Promise<Run<DatasetItem>> {
    if (typeof runId !== 'string' || !runId.trim()) throw new PreternixValidationError('runId is empty. Pass run.id from a previous run or copy the run ID from Apify Console.');
    const compat = checkCompat(options.compat);
    const response = await this.#transport.request({ method: 'GET', path: `/actor-runs/${encodeURIComponent(runId.trim())}`, retry: 'always' });
    const waitSecs = checkWait(options.waitSecs);
    return new Run<DatasetItem>(this.#transport, parseRun(response.data), {
      waitSecs: waitSecs !== undefined && waitSecs > 0 ? waitSecs : undefined,
      timeoutSecs: checkTimeout(options.timeoutSecs),
      abortOnTimeout: checkBool('abortOnTimeout', options.abortOnTimeout) ?? this.#defaults.abortOnTimeout,
      compat,
      compatActor: options.compatActor,
      inputWarnings: [],
    });
  }

  /**
   * The Preternix replacement of an Actor you used before. Your saved input is converted for it and rows come back
   * with the previous Actor's column names, so existing code keeps working.
   */
  dropIn(previousActor: PreviousActor | string): DropIn {
    const previous = resolvePreviousActor(previousActor);
    const actor = ACTORS[previous.replacedBy];
    const convertInput = async (input?: Record<string, unknown>) => {
      const body = checkInput(input);
      const mapper = await loadCompat();
      const job = mapper.toPreternixInput(previous.actor, body);
      if (job.actorId !== actor.id) throw new Error(`Column map targets ${job.actorId}, catalog says ${actor.id}.`);
      return { input: job.input, warnings: job.warnings.map((w) => ({ field: w.field, reason: w.reason })) };
    };
    return Object.freeze({
      previousActor: previous,
      actor,
      convertInput,
      call: async (input?: Record<string, unknown>, options: DropInOptions = {}) => {
        const run = this.#resolve(options);
        const compat = options.compat === undefined ? 'rival' : checkCompat(options.compat);
        const job = await convertInput(input);
        return this.#start(actor, job.input, run, { compat, compatActor: previous.actor, inputWarnings: job.warnings });
      },
    });
  }
}
