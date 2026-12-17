import type { DatasetItem, RunStatus } from './options.js';
import type { Run } from './run.js';

export interface ErrorDetails {
  /** HTTP status Apify answered with, when the error came from the API. */
  httpStatus?: number | undefined;
  /** Apify error type, e.g. `not-enough-usage-to-run-paid-actor`. */
  type?: string | undefined;
  cause?: unknown;
}

/** Base class of every error the SDK throws. */
export class PreternixError extends Error {
  override name = 'PreternixError';
  readonly httpStatus: number | undefined;
  readonly type: string | undefined;

  constructor(message: string, details: ErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.httpStatus = details.httpStatus;
    this.type = details.type;
  }
}

/** No token, or Apify refused the token (HTTP 401 or 403). Never retried. */
export class PreternixAuthError extends PreternixError {
  override name = 'PreternixAuthError';
}

/** Apify refused to start the run because the account cannot pay for it (HTTP 402 or a usage limit). Never retried. */
export class PreternixBudgetError extends PreternixError {
  override name = 'PreternixBudgetError';
}

/** An option or input the SDK can tell is wrong before sending anything. */
export class PreternixValidationError extends PreternixError {
  override name = 'PreternixValidationError';
}

/** Any other API failure: invalid input, unknown Actor, rate limits or network errors after every retry. */
export class PreternixApiError extends PreternixError {
  override name = 'PreternixApiError';
}

/**
 * The run ended without succeeding (FAILED, ABORTED or TIMED-OUT). Rows it saved before it stopped were charged
 * and stay readable: `for await (const row of error.run.items())`.
 */
export class PreternixRunError extends PreternixError {
  override name = 'PreternixRunError';
  readonly run: Run<DatasetItem>;

  constructor(message: string, run: Run<DatasetItem>, details: ErrorDetails = {}) {
    super(message, details);
    this.run = run;
  }

  get runStatus(): RunStatus {
    return this.run.status;
  }
}

/** The SDK stopped waiting before the run finished. `aborted` tells whether the SDK aborted the run. */
export class PreternixTimeoutError extends PreternixRunError {
  override name = 'PreternixTimeoutError';
  readonly aborted: boolean;

  constructor(message: string, run: Run<DatasetItem>, aborted: boolean, details: ErrorDetails = {}) {
    super(message, run, details);
    this.aborted = aborted;
  }
}
