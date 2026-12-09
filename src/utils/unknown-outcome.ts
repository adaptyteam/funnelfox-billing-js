import { APIError, NetworkError } from '../errors';

/**
 * Failures after which the backend may or may not have processed the request: no answer (network, timeout), a
 * 5xx, or a 2xx whose body could not be parsed. Sending such a request again is only safe with an idempotency key.
 */
export function isUnknownOutcomeError(error: unknown): boolean {
  if (error instanceof NetworkError) {
    return true;
  }
  if (!(error instanceof APIError) || error.statusCode === null) {
    return false;
  }
  return (
    error.statusCode >= 500 ||
    (error.statusCode >= 200 && error.statusCode < 300)
  );
}
