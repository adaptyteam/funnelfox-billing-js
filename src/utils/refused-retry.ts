import { APIError } from '../errors';
import { sleep } from './helpers';

export const LOCK_BUSY = 'lock_busy';
export const RETRY_DELAYS_MS = [1000, 2000, 4000];

export function isLockBusyError(error: unknown): boolean {
  return (
    error instanceof APIError &&
    error.statusCode === 409 &&
    error.errorCode === LOCK_BUSY
  );
}

/**
 * Answers the backend gives before doing anything: its wait for the user's lock ran out, or the request was rate
 * limited. Sending the same request again is safe even when it is not idempotent.
 */
export function isRefusedBeforeProcessing(error: unknown): boolean {
  if (isLockBusyError(error)) {
    return true;
  }
  return error instanceof APIError && error.statusCode === 429;
}

/** Retry-After only lengthens the scheduled pause, never shortens it. */
export function retryPauseMs(error: unknown, delayMs: number): number {
  if (error instanceof APIError && error.retryAfterMs) {
    return Math.max(delayMs, error.retryAfterMs);
  }
  return delayMs;
}

/**
 * Sends the request again after the 1/2/4 s pauses while the backend refuses it before doing anything. Any other
 * answer or failure, and the refusal of the last attempt, goes to the caller.
 */
export async function sendWhileRefused<T>(send: () => Promise<T>): Promise<T> {
  for (const delay of RETRY_DELAYS_MS) {
    try {
      return await send();
    } catch (error) {
      if (!isRefusedBeforeProcessing(error)) {
        throw error;
      }
      await sleep(retryPauseMs(error, delay));
    }
  }
  return send();
}
