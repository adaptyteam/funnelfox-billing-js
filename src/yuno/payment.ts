import type APIClient from '../api-client';
import { APIError } from '../errors';
import {
  API_ENDPOINTS,
  ORDER_STATUS_POLL_ATTEMPTS,
  ORDER_STATUS_POLL_INTERVAL_MS,
  PENDING_ORDER_POLL_ATTEMPTS,
  PENDING_ORDER_POLL_INTERVAL_MS,
} from '../constants';
import { createIdempotencyKey } from '../utils/idempotency-key';

export type Pair = { checkout_session: string; token: string };
export type Binding = {
  order_id: string;
  yuno_attempt_id: string;
  yuno_checkout_proof: string;
  yuno_submission_hash: string;
};
type Terminal = 'failed' | 'cancelled' | 'succeeded';
type Outcome = 'processing' | 'failed' | 'succeeded';
type Evidence = Terminal | 'created' | undefined;

export function opaque(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 65535 &&
    !!value.trim() &&
    !value.includes('\0') &&
    !/[\uD800-\uDFFF]/u.test(value)
  );
}

export async function submissionHash(pair: Pair) {
  if (!opaque(pair.token) || !opaque(pair.checkout_session))
    throw new Error('Invalid card response');
  const bytes = new TextEncoder().encode(
    pair.checkout_session + '\0' + pair.token
  );
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

function evidence(response: unknown, binding: Binding): Evidence {
  const envelope = response as {
    status?: string;
    data?: Record<string, unknown>;
  };
  const data = envelope?.data;
  if (
    envelope?.status !== 'success' ||
    !data ||
    data.order_id !== binding.order_id ||
    data.yuno_attempt_id !== binding.yuno_attempt_id ||
    data.yuno_submission_hash !== binding.yuno_submission_hash ||
    (data.action_required_token != null && data.action_required_token !== '')
  )
    return;
  const { checkout_status: state, yuno_creation: creation } = data;
  if (creation === 'created') {
    if (state === 'processing') return 'created';
    if (state === 'succeeded') return state;
  }
  if (
    (creation === 'created' || creation === 'closed') &&
    (state === 'failed' || state === 'cancelled')
  )
    return state;
}

const pollLimit = ORDER_STATUS_POLL_ATTEMPTS + PENDING_ORDER_POLL_ATTEMPTS;

export class Payment {
  private create = new AbortController();
  private read?: AbortController;
  private active?: Promise<Outcome>;
  private timer?: ReturnType<typeof setTimeout>;
  private polls = 0;
  private nextPollAt = 0;
  private retryAt = 0;
  private refresh = false;
  private closed = false;
  private outcome: Outcome = 'processing';

  constructor(
    private client: APIClient,
    private binding: Binding,
    private onCreated: () => void,
    private onPending: () => void,
    private onTerminal: (result: Terminal) => void
  ) {}

  submit(pair: Pair, email?: string) {
    const body = {
      ...this.binding,
      yuno_payment_method_token: pair.token,
      yuno_checkout_session: pair.checkout_session,
      idempotency_key: createIdempotencyKey() ?? undefined,
      email_address: email,
    };
    void this.post(API_ENDPOINTS.CREATE_PAYMENT, body, this.create, 10000).then(
      result => {
        if (this.closed || !result) return;
        if (result === 'created') this.onCreated();
        else {
          this.onCreated = undefined;
          if (this.active) this.refresh = true;
          else void this.check();
        }
      }
    );
    void this.check();
  }

  private async post(
    endpoint: string,
    body: object,
    controller: AbortController,
    ms: number
  ): Promise<Evidence> {
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      const response = await this.client.requestOnce(endpoint, {
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal,
        body: JSON.stringify(body),
      });
      if (!controller.signal.aborted && !this.closed)
        return evidence(response, this.binding);
    } catch (error) {
      if (
        !controller.signal.aborted &&
        error instanceof APIError &&
        error.retryAfterMs
      )
        this.retryAt = Math.max(this.retryAt, Date.now() + error.retryAfterMs);
    } finally {
      clearTimeout(timer);
    }
  }

  check(): Promise<Outcome> {
    if (this.closed) return Promise.resolve(this.outcome);
    if (this.active) return this.active;
    clearTimeout(this.timer);
    const now = Date.now();
    if (now < this.retryAt) {
      if (this.polls < pollLimit)
        this.schedule(Math.max(this.nextPollAt, this.retryAt) - now);
      return Promise.resolve('processing');
    }
    const read = new AbortController();
    this.read = read;
    const scheduled = now >= this.nextPollAt && this.polls < pollLimit;
    let resolve: (value: Outcome) => void;
    this.active = new Promise<Outcome>(done => {
      resolve = done;
    });
    read.signal.addEventListener('abort', () => resolve('processing'), {
      once: true,
    });
    void this.post(API_ENDPOINTS.ORDER_STATUS, this.binding, read, 5000).then(
      result => {
        this.read = undefined;
        const fresh = this.refresh;
        this.refresh = false;
        if (!this.closed && !read.signal.aborted && result) {
          if (result === 'created') {
            this.onCreated?.();
          } else {
            this.outcome = result === 'succeeded' ? 'succeeded' : 'failed';
            this.stop();
            this.onTerminal(result);
          }
        }
        resolve(this.outcome);
        this.active = undefined;
        if (this.closed) return;
        if (scheduled) {
          this.polls++;
          const interval =
            this.polls < ORDER_STATUS_POLL_ATTEMPTS
              ? ORDER_STATUS_POLL_INTERVAL_MS
              : PENDING_ORDER_POLL_INTERVAL_MS;
          this.nextPollAt = Date.now() + interval;
          if (this.polls === ORDER_STATUS_POLL_ATTEMPTS) this.onPending();
        }
        if (this.closed || this.active || this.polls >= pollLimit) return;
        const waitUntil = Math.max(fresh ? 0 : this.nextPollAt, this.retryAt);
        if (waitUntil <= Date.now()) void this.check();
        else this.schedule(waitUntil - Date.now());
      }
    );
    return this.active;
  }

  /** Gives a payment the buyer returned to a fresh run of status checks. */
  resume() {
    this.polls = Math.min(this.polls, ORDER_STATUS_POLL_ATTEMPTS);
    return this.check();
  }

  private schedule(ms: number) {
    this.timer = setTimeout(() => void this.check(), ms);
  }

  stop() {
    this.closed = true;
    clearTimeout(this.timer);
    this.create.abort();
    this.read?.abort();
    this.binding = undefined;
  }
}
