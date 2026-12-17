import { PreternixApiError, PreternixAuthError, PreternixBudgetError } from './errors.js';
import { VERSION } from './version.js';

export type QueryValue = string | number | boolean | undefined;

export interface RequestSpec {
  method: 'GET' | 'POST';
  /** Path after `/v2`, e.g. `/acts/tCSAxbHnQ5BBxJOFK/runs`. */
  path: string;
  query?: Readonly<Record<string, QueryValue>>;
  body?: unknown;
  /**
   * `always`: safe to repeat (reads and aborts). `unsent`: repeat only when Apify certainly never received the
   * request (HTTP 429, or the connection was never opened), so a run start can never create two runs.
   */
  retry: 'always' | 'unsent';
  /** Overrides the request time limit, in milliseconds. */
  timeoutMs?: number;
}

export interface ApiResponse {
  status: number;
  headers: Headers;
  data: unknown;
}

export interface TransportConfig {
  token: string;
  baseUrl: string;
  maxRetries: number;
  retryDelayMs: number;
  maxRetryDelayMs: number;
  requestTimeoutMs: number;
  fetch: typeof fetch;
  userAgent: string | undefined;
}

const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
/** Connection errors that happen before a request is sent, so repeating it cannot start a second run. */
const UNSENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'ENETUNREACH', 'EHOSTUNREACH']);
const BUDGET_TYPE = /usage|charge|credit|payment|billing|balance/i;
const MAX_RETRY_AFTER_MS = 60_000;

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function errorCode(err: unknown): string | undefined {
  for (let cur: unknown = err, depth = 0; cur && depth < 4; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    cur = (cur as { cause?: unknown }).cause;
  }
  return undefined;
}

function retryAfterMs(headers: Headers): number | undefined {
  const raw = headers.get('retry-after');
  if (!raw) return undefined;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, MAX_RETRY_AFTER_MS);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.min(Math.max(0, at - Date.now()), MAX_RETRY_AFTER_MS);
}

export class Transport {
  readonly #cfg: TransportConfig;

  constructor(cfg: TransportConfig) {
    this.#cfg = cfg;
  }

  /** Time limit of one request in milliseconds. */
  get requestTimeoutMs(): number {
    return this.#cfg.requestTimeoutMs;
  }

  /** Removes the token from any text that may reach logs or error messages. */
  redact(text: string): string {
    return this.#cfg.token ? text.split(this.#cfg.token).join('***') : text;
  }

  #url(spec: RequestSpec): string {
    const url = new URL(`${this.#cfg.baseUrl}/v2${spec.path}`);
    for (const [key, value] of Object.entries(spec.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  #backoff(attempt: number): number {
    const base = Math.min(this.#cfg.maxRetryDelayMs, this.#cfg.retryDelayMs * 2 ** attempt);
    return Math.round(base * (0.5 + Math.random() * 0.5));
  }

  async request(spec: RequestSpec): Promise<ApiResponse> {
    const url = this.#url(spec);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#cfg.token}`,
      Accept: 'application/json',
      'User-Agent': `preternix-sdk-js/${VERSION}${this.#cfg.userAgent ? ` ${this.#cfg.userAgent}` : ''}`,
    };
    let body: string | undefined;
    if (spec.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(spec.body);
    }
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.#cfg.fetch(url, {
          method: spec.method,
          headers,
          ...(body === undefined ? {} : { body }),
          signal: AbortSignal.timeout(spec.timeoutMs ?? this.#cfg.requestTimeoutMs),
        });
      } catch (err) {
        const code = errorCode(err);
        const unsent = code !== undefined && UNSENT_CODES.has(code);
        if ((spec.retry === 'always' || unsent) && attempt < this.#cfg.maxRetries) {
          await sleep(this.#backoff(attempt));
          continue;
        }
        throw this.#networkError(spec, err, unsent);
      }
      if (response.ok) return { status: response.status, headers: response.headers, data: await this.#body(response) };

      const { type, message } = await this.#apiError(response);
      if (response.status === 401 || response.status === 403) {
        throw new PreternixAuthError(
          `Apify refused the token (HTTP ${response.status}${message ? `: ${message}` : ''}). Check APIFY_TOKEN and its permissions.`,
          { httpStatus: response.status, type },
        );
      }
      if (response.status === 402 || (type !== undefined && BUDGET_TYPE.test(type))) {
        throw new PreternixBudgetError(
          `Apify did not start the run because the account cannot pay for it${message ? `: ${message}` : '.'} Check your balance and usage limits in Apify Console.`,
          { httpStatus: response.status, type },
        );
      }
      const retryable = response.status === 429 || (spec.retry === 'always' && RETRY_STATUSES.has(response.status));
      if (retryable && attempt < this.#cfg.maxRetries) {
        await sleep(retryAfterMs(response.headers) ?? this.#backoff(attempt));
        continue;
      }
      throw new PreternixApiError(
        `Apify answered HTTP ${response.status} to ${spec.method} ${spec.path}${type ? ` (${type})` : ''}${message ? `: ${message}` : '.'}`
          + (spec.retry === 'unsent' && response.status >= 500 ? ' The run may have started. Check Apify Console for the run ID before retrying to avoid a second charge.' : ''),
        { httpStatus: response.status, type },
      );
    }
  }

  #networkError(spec: RequestSpec, err: unknown, unsent: boolean): PreternixApiError {
    const reason = err instanceof Error ? (err.name === 'TimeoutError' ? 'no answer in time' : err.message) : String(err);
    const hint = spec.retry === 'unsent' && !unsent
      ? ' The run may have started. Check Apify Console for the run ID before retrying to avoid a second charge.'
      : '';
    return new PreternixApiError(this.redact(`Could not reach Apify for ${spec.method} ${spec.path} (${reason}).${hint}`), { cause: err });
  }

  async #body(response: Response): Promise<unknown> {
    const text = await response.text();
    if (!text) return undefined;
    try {
      return JSON.parse(text) as unknown;
    } catch (err) {
      throw new PreternixApiError(`Apify sent a response that is not JSON (HTTP ${response.status}).`, { httpStatus: response.status, cause: err });
    }
  }

  async #apiError(response: Response): Promise<{ type: string | undefined; message: string }> {
    let text = '';
    try {
      text = await response.text();
    } catch {
      // No body: the status code says enough.
    }
    let type: string | undefined;
    let message = '';
    try {
      const error = (JSON.parse(text) as { error?: { type?: unknown; message?: unknown } }).error;
      if (typeof error?.type === 'string') type = error.type;
      if (typeof error?.message === 'string') message = error.message;
    } catch {
      message = text.slice(0, 300);
    }
    return { type, message: this.redact(message.trim()).slice(0, 500) };
  }
}
