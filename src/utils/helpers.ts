/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * @fileoverview Helper utilities for Funnefox SDK
 */

import type { InputMetadata } from '@primer-io/checkout-web';
import type { TaxBehavior, TaxBreakdownEntryResponse, TaxInfo } from '../types';
import { currencyMinorUnits, fromMinorUnits } from './currency';

// Mirrors Stripe Elements: a card number that can never become valid is reported while the buyer
// types, an incomplete value only after they leave the field, and an empty one only after a submit
// attempt. Primer reports every error on every keystroke, even for fields the buyer has not reached
// yet, and its expiry codes cannot tell a typo from a half-typed date ("1" is already
// expiryYearInvalid, "01/2" is cardExpired), so expiry errors wait for the buyer to leave the field.
const HOSTED_INPUT_ERRORS_SHOWN_WHILE_TYPING = new Set(['cardInvalid']);
const HOSTED_INPUT_ERRORS_FOR_EMPTY_FIELD = new Set([
  'cardRequired',
  'expiryRequired',
  'cvvRequired',
]);

export function getVisibleHostedInputError(
  input: Pick<
    InputMetadata,
    'error' | 'errorCode' | 'active' | 'touched' | 'submitted'
  >
): string | null {
  if (!input.error) {
    return null;
  }
  if (
    input.errorCode &&
    HOSTED_INPUT_ERRORS_SHOWN_WHILE_TYPING.has(input.errorCode)
  ) {
    return input.error;
  }
  if (input.active) {
    return null;
  }
  if (input.submitted) {
    return input.error;
  }
  if (
    input.errorCode &&
    HOSTED_INPUT_ERRORS_FOR_EMPTY_FIELD.has(input.errorCode)
  ) {
    return null;
  }
  return input.touched ? input.error : null;
}

export function resolveTaxDisplay(source: {
  tax_behavior?: TaxBehavior;
  tax_amount?: number;
  tax_inclusive_amount?: number;
  tax_breakdown?: TaxBreakdownEntryResponse[];
  update_total_in_funnel?: boolean;
  recurring_amount_total?: number | null;
  recurring_tax_amount?: number | null;
}): Pick<
  TaxInfo,
  | 'taxAmount'
  | 'taxBehavior'
  | 'taxRate'
  | 'taxBreakdown'
  | 'updateTotalInFunnel'
  | 'recurringAmountTotal'
  | 'recurringTaxAmount'
> {
  return {
    ...resolveTaxAmount(source),
    ...resolveTaxBreakdown(source.tax_breakdown),
    ...(source.update_total_in_funnel != null
      ? { updateTotalInFunnel: source.update_total_in_funnel }
      : {}),
    ...(source.recurring_amount_total != null
      ? { recurringAmountTotal: source.recurring_amount_total }
      : {}),
    ...(source.recurring_tax_amount != null
      ? { recurringTaxAmount: source.recurring_tax_amount }
      : {}),
  };
}

function resolveTaxBreakdown(
  breakdown?: TaxBreakdownEntryResponse[]
): Pick<TaxInfo, 'taxRate' | 'taxBreakdown'> {
  if (!Array.isArray(breakdown)) {
    return {};
  }
  const taxBreakdown = breakdown.map(entry => ({
    amount: entry.amount,
    percentage: entry.percentage,
    inclusive: entry.inclusive,
    taxType: entry.tax_type,
    country: entry.country,
    subdivision: entry.subdivision,
    taxabilityReason: entry.taxability_reason,
  }));
  const percentages = taxBreakdown.map(entry => Number(entry.percentage));
  if (!percentages.length || !percentages.every(Number.isFinite)) {
    return { taxBreakdown };
  }
  const taxRate = Number(
    percentages.reduce((sum, percentage) => sum + percentage, 0).toFixed(6)
  );
  return { taxBreakdown, taxRate };
}

function resolveTaxAmount(source: {
  tax_behavior?: TaxBehavior;
  tax_amount?: number;
  tax_inclusive_amount?: number;
}): Pick<TaxInfo, 'taxAmount' | 'taxBehavior'> {
  const taxBehavior =
    source.tax_behavior ??
    ((source.tax_amount ?? 0) > 0 ? 'exclusive' : undefined);
  if (taxBehavior === 'inclusive') {
    return { taxBehavior, taxAmount: source.tax_inclusive_amount ?? 0 };
  }
  if (taxBehavior === 'exclusive') {
    return { taxBehavior, taxAmount: source.tax_amount ?? 0 };
  }
  return { taxAmount: 0 };
}

export function formatCurrencyAmount(
  minorAmount: number,
  currency: string
): string {
  const code = currency?.trim().toUpperCase() || 'USD';
  try {
    const formatter = new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: code,
    });
    return formatter.format(fromMinorUnits(minorAmount, code));
  } catch {
    const digits = currencyMinorUnits(code);
    return `${fromMinorUnits(minorAmount, code).toFixed(digits)} ${code}`;
  }
}

export function debounce<T extends (...args: any[]) => void>(
  func: T,
  wait: number
) {
  let timeout: any;
  return function executedFunction(this: any, ...args: Parameters<T>) {
    const later = () => {
      clearTimeout(timeout);
      func.apply(this, args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

export function deepClone<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') return obj;
  if (obj instanceof Date) return new Date(obj.getTime()) as any;
  if (obj instanceof Array) return (obj as any).map(deepClone);
  if (typeof obj === 'object') {
    const cloned: any = {};
    for (const key in obj as any) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        cloned[key] = deepClone((obj as any)[key]);
      }
    }
    return cloned;
  }
  return obj as any;
}

export function merge<T extends object>(...objects: Array<Partial<T>>): T {
  const result: any = {};
  for (const obj of objects) {
    if (obj && typeof obj === 'object') {
      for (const key in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, key)) {
          if (
            typeof obj[key] === 'object' &&
            !Array.isArray(obj[key]) &&
            obj[key] !== null
          ) {
            result[key] = merge(result[key] || {}, obj[key] as any);
          } else {
            result[key] = obj[key];
          }
        }
      }
    }
  }
  return result as T;
}

export function generateId(prefix: string = ''): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substr(2, 5);
  return `${prefix}${timestamp}_${random}`;
}

/**
 * Generates a UUID v4 compliant string (RFC 4122).
 * Meets Airwallex requirements:
 * - Maximum 128 characters (UUID is 36 chars)
 * - Only contains: a-z, A-Z, 0-9, underscore, hyphen
 * - No prefix + timestamp pattern
 * - Not a short series of numbers
 *
 * @returns UUID v4 string (e.g., "a3bb189e-8bf9-3888-9912-ace4e6543002")
 */
export function generateUUID(): string {
  // Use crypto.randomUUID if available (modern browsers)
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }

  // Fallback: manual UUID v4 generation
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function safeJsonParse<T = any>(
  jsonString: string,
  defaultValue: T | null = null
): T | null {
  try {
    return JSON.parse(jsonString) as T;
  } catch {
    return defaultValue;
  }
}

export function safeJsonStringify(
  obj: any,
  defaultValue: string = '{}'
): string {
  try {
    return JSON.stringify(obj);
  } catch {
    return defaultValue;
  }
}

export function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

export function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function retry<T>(
  fn: () => Promise<T>,
  maxAttempts: number = 3,
  baseDelay: number = 1000,
  delayFor?: (error: unknown) => number | null,
  signal?: AbortSignal
): Promise<T> {
  let lastError: any;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) throw new Error('Request cancelled');
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts || signal?.aborted) throw lastError;
      const delay = delayFor?.(error) ?? baseDelay * Math.pow(2, attempt - 1);
      if (!signal) await sleep(delay);
      else
        await new Promise<void>(resolve => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
          };
          const timer = setTimeout(done, delay);
          signal.addEventListener('abort', done);
        });
    }
  }
  throw lastError;
}

export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string = 'Operation timed out',
  signal?: AbortSignal
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    };
    const cancel = () => {
      cleanup();
      reject(new Error(message));
    };
    const timer = setTimeout(cancel, timeoutMs);
    signal?.addEventListener('abort', cancel);
    if (signal?.aborted) cancel();
    promise.then(resolve, reject).then(cleanup);
  });
}
