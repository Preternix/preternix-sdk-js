import { PreternixValidationError } from './errors.js';
import type { CompatMode } from './options.js';

export function checkCount(name: string, value: number | undefined, min: number, max = Number.MAX_SAFE_INTEGER): void {
  if (value !== undefined && !(Number.isInteger(value) && value >= min && value <= max)) {
    throw new PreternixValidationError(`${name} must be a whole number from ${min} to ${max}, got ${String(value)}.`);
  }
}

/** A spend cap in USD, or undefined for no cap (`null` or `Infinity`). */
export function checkCap(value: unknown): number | undefined {
  if (value === null || value === Infinity) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new PreternixValidationError(
      `maxTotalChargeUsd must be more than 0 USD, or null for no spend cap, got ${String(value)}.`);
  }
  return value;
}

export function checkMemory(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 128 || value > 32768 || (value & (value - 1)) !== 0) {
    throw new PreternixValidationError(`memoryMbytes must be a power of 2 from 128 to 32768, got ${String(value)}.`);
  }
  return value;
}

export function checkTimeout(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new PreternixValidationError(`timeoutSecs must be more than 0, got ${String(value)}.`);
  }
  return Math.ceil(value);
}

export function checkWait(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || Number.isNaN(value) || value < 0) {
    throw new PreternixValidationError(`waitSecs must be 0 or more, got ${String(value)}.`);
  }
  return value;
}

export function checkBool(name: string, value: unknown): boolean | undefined {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new PreternixValidationError(`${name} must be true or false, got ${String(value)}.`);
  }
  return value;
}

export function checkBuild(value: unknown): string | undefined {
  if (value !== undefined && (typeof value !== 'string' || !value.trim())) {
    throw new PreternixValidationError(`build must be a build tag or number such as "latest", got ${String(value)}.`);
  }
  return value;
}

export function checkCompat(value: unknown): CompatMode | false {
  if (value === undefined || value === false) return false;
  if (value !== 'rival' && value !== 'merge') {
    throw new PreternixValidationError(`compat must be 'rival', 'merge' or false, got ${JSON.stringify(value)}.`);
  }
  return value;
}

export function checkInput(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new PreternixValidationError('The Actor input must be a JSON object.');
  }
  return value as Record<string, unknown>;
}
