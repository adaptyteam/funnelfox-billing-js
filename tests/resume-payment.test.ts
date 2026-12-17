/**
 * @jest-environment jsdom
 */

import CheckoutInstance from '../src/checkout';
import {
  EVENTS,
  ORDER_STATUS_POLL_ATTEMPTS,
  ORDER_STATUS_POLL_INTERVAL_MS,
  PENDING_ORDER_POLL_ATTEMPTS,
  PENDING_ORDER_POLL_INTERVAL_MS,
  RESUME_PAYMENT_TIMEOUT_MS,
} from '../src/constants';
import { APIError, NetworkError } from '../src/errors';
import type {
  CheckoutConfigWithCallbacks,
  CreatePaymentResponse,
} from '../src/types';

jest.mock('../src/primer-wrapper', () =>
  jest.fn(() => ({
    disableButtons: jest.fn(),
    destroy: jest.fn().mockResolvedValue(undefined),
  }))
);

const answer = (
  checkoutStatus: string,
  extra: Record<string, unknown> = {}
): CreatePaymentResponse =>
  ({
    status: 'success',
    data: {
      order_id: 'o1',
      action_required_token: '',
      checkout_status: checkoutStatus,
      failed_message_for_user: '',
      ...extra,
    },
  }) as CreatePaymentResponse;

const built: CheckoutInstance[] = [];

/** With `realResume`, resume_payment goes through the real API client to the mocked `fetch`. */
function buildCheckout({ realResume = false } = {}) {
  const checkout = new CheckoutInstance({
    orgId: 'org',
    baseUrl: 'https://billing.test',
    checkoutConfig: {
      customer: {},
    } as unknown as CheckoutConfigWithCallbacks,
  });
  built.push(checkout);
  checkout.orderId = 'o1';
  const resumePaymentOnce = jest.fn();
  const orderStatus = jest.fn();
  if (realResume) {
    resumePaymentOnce.mockImplementation(
      checkout.apiClient.resumePaymentOnce.bind(checkout.apiClient)
    );
  }
  checkout.apiClient.resumePaymentOnce = resumePaymentOnce;
  checkout.apiClient.orderStatus = orderStatus;
  const events = {
    success: jest.fn(),
    failure: jest.fn(),
    pending: jest.fn(),
    states: [] as string[],
  };
  checkout.on(EVENTS.SUCCESS, events.success);
  checkout.on(EVENTS.PURCHASE_FAILURE, events.failure);
  checkout.on(EVENTS.PURCHASE_PENDING, events.pending);
  checkout.on(EVENTS.STATUS_CHANGE, (state: string) =>
    events.states.push(state)
  );
  const handler = { handleSuccess: jest.fn(), handleFailure: jest.fn() };
  const resume = () =>
    (
      checkout as unknown as {
        handleResumeSuccess: (d: unknown, h: unknown) => Promise<void>;
      }
    ).handleResumeSuccess({ resumeToken: 'rt' }, handler);
  const tokenize = () =>
    (
      checkout as unknown as {
        handleTokenizeSuccess: (d: unknown, h: unknown) => Promise<void>;
      }
    ).handleTokenizeSuccess({ token: 'pt' }, handler);
  return {
    checkout,
    resumePaymentOnce,
    orderStatus,
    events,
    handler,
    resume,
    tokenize,
  };
}

async function settle(ms: number) {
  await jest.advanceTimersByTimeAsync(ms);
}

const lockBusy = () =>
  new APIError('The payment is still being processed.', 409, {
    errorCode: 'lock_busy',
  });

const fetchMock = global.fetch as jest.MockedFunction<typeof fetch>;

const fetchAnswer = (body: unknown) =>
  ({ ok: true, status: 200, json: () => Promise.resolve(body) }) as Response;

const resumeRequests = () =>
  fetchMock.mock.calls.filter(([url]) =>
    String(url).endsWith('/v1/checkout/resume_payment')
  );

const shouldStart = (checkout: CheckoutInstance) =>
  (
    checkout as unknown as {
      getCheckoutOptions: (o: object) => {
        onTokenizeShouldStart: (d: { paymentMethodType: string }) => boolean;
      };
    }
  )
    .getCheckoutOptions({})
    .onTokenizeShouldStart({ paymentMethodType: 'GOOGLE_PAY' });

describe('standard checkout resume_payment', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(async () => {
    for (const checkout of built.splice(0)) {
      await checkout.destroy();
    }
    fetchMock.mockReset();
    jest.useRealTimers();
  });

  test('is sent once, with the resume timeout, and a known answer ends it', async () => {
    const t = buildCheckout();
    t.resumePaymentOnce.mockResolvedValue(answer('succeeded'));

    await t.resume();

    expect(t.resumePaymentOnce).toHaveBeenCalledTimes(1);
    expect(t.resumePaymentOnce).toHaveBeenCalledWith(
      { orderId: 'o1', resumeToken: 'rt' },
      RESUME_PAYMENT_TIMEOUT_MS
    );
    expect(t.orderStatus).not.toHaveBeenCalled();
    expect(t.events.success).toHaveBeenCalledTimes(1);
    expect(t.handler.handleSuccess).toHaveBeenCalledTimes(1);
  });

  test('a definite refusal is reported without asking the order', async () => {
    const t = buildCheckout();
    t.resumePaymentOnce.mockRejectedValue(
      new APIError("request didn't finish correctly", 400)
    );

    await t.resume();

    expect(t.orderStatus).not.toHaveBeenCalled();
    expect(t.events.failure).toHaveBeenCalledTimes(1);
    expect(t.handler.handleFailure).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['a timeout', new NetworkError('Request timed out')],
    ['a 5xx', new APIError('Bad gateway', 502)],
  ])(
    'after %s the order is read, never resumed again: delayed success',
    async (_name, error) => {
      const t = buildCheckout();
      t.resumePaymentOnce.mockRejectedValue(error);
      t.orderStatus
        .mockResolvedValueOnce(answer('processing'))
        .mockResolvedValue(answer('succeeded'));

      await t.resume();
      await settle(ORDER_STATUS_POLL_INTERVAL_MS * 2);

      expect(t.resumePaymentOnce).toHaveBeenCalledTimes(1);
      expect(t.orderStatus).toHaveBeenCalledTimes(2);
      expect(t.events.success).toHaveBeenCalledTimes(1);
      expect(t.handler.handleSuccess).toHaveBeenCalledTimes(1);
      expect(t.events.failure).not.toHaveBeenCalled();
    }
  );

  test('a processing answer is followed by a decline read from the order', async () => {
    const t = buildCheckout();
    t.resumePaymentOnce.mockResolvedValue(answer('processing'));
    t.orderStatus.mockResolvedValue(
      answer('failed', {
        failed_message_for_user: 'Insufficient funds.',
        decline_code: 'INSUFFICIENT_FUNDS',
      })
    );

    await t.resume();
    await settle(0);

    expect(t.resumePaymentOnce).toHaveBeenCalledTimes(1);
    expect(t.events.failure).toHaveBeenCalledTimes(1);
    expect(t.events.failure.mock.calls[0][0].declineCode).toBe(
      'INSUFFICIENT_FUNDS'
    );
    expect(t.events.failure.mock.calls[0][0].message).toBe(
      'Insufficient funds.'
    );
    expect(t.handler.handleFailure).toHaveBeenCalledTimes(1);
    expect(t.handler.handleFailure).toHaveBeenCalledWith('Insufficient funds.');
    expect(t.events.success).not.toHaveBeenCalled();
    expect(t.events.states).toEqual(['processing', 'error', 'ready']);
  });

  test('a decline read from the order ends in the same states as a direct decline', async () => {
    const t = buildCheckout();
    t.resumePaymentOnce.mockResolvedValue(
      answer('failed', { failed_message_for_user: 'Insufficient funds.' })
    );

    await t.resume();

    expect(t.handler.handleFailure).toHaveBeenCalledWith('Insufficient funds.');
    expect(t.events.states).toEqual(['processing', 'error', 'ready']);
  });

  test.each([
    ['409 lock_busy', lockBusy(), 1000],
    [
      '429 with Retry-After',
      new APIError('Rate limit', 429, { retryAfterMs: 3000 }),
      3000,
    ],
  ])(
    'a %s refusal is resent once with the same token, after its pause',
    async (_name, refusal, pauseMs) => {
      const t = buildCheckout();
      t.resumePaymentOnce
        .mockRejectedValueOnce(refusal)
        .mockResolvedValue(answer('succeeded'));

      const resuming = t.resume();
      await settle(pauseMs - 1);
      expect(t.resumePaymentOnce).toHaveBeenCalledTimes(1);
      await settle(1);
      await resuming;

      expect(t.resumePaymentOnce).toHaveBeenCalledTimes(2);
      expect(t.resumePaymentOnce.mock.calls[1]).toEqual(
        t.resumePaymentOnce.mock.calls[0]
      );
      expect(t.resumePaymentOnce.mock.calls[1][0]).toEqual({
        orderId: 'o1',
        resumeToken: 'rt',
      });
      expect(t.orderStatus).not.toHaveBeenCalled();
      expect(t.events.success).toHaveBeenCalledTimes(1);
      expect(t.handler.handleSuccess).toHaveBeenCalledTimes(1);
      expect(t.events.failure).not.toHaveBeenCalled();
    }
  );

  test('lock_busy on every attempt falls back to reading the order', async () => {
    const t = buildCheckout();
    t.resumePaymentOnce.mockRejectedValue(lockBusy());
    t.orderStatus.mockResolvedValue(answer('succeeded'));

    const resuming = t.resume();
    await settle(1000 + 2000 + 4000);
    await resuming;
    await settle(0);

    expect(t.resumePaymentOnce).toHaveBeenCalledTimes(4);
    expect(t.orderStatus).toHaveBeenCalledTimes(1);
    expect(t.events.success).toHaveBeenCalledTimes(1);
    expect(t.handler.handleSuccess).toHaveBeenCalledTimes(1);
    expect(t.events.failure).not.toHaveBeenCalled();
  });

  test('a request with no answer in 30 s is read from the order, and its late answer is ignored', async () => {
    const t = buildCheckout({ realResume: true });
    let answerLate: (response: Response) => void = () => undefined;
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>(resolve => {
          answerLate = resolve;
        })
    );
    t.orderStatus.mockResolvedValue(answer('succeeded'));

    const resuming = t.resume();
    await settle(RESUME_PAYMENT_TIMEOUT_MS - 1);
    expect(t.orderStatus).not.toHaveBeenCalled();
    await settle(1);
    await resuming;
    await settle(0);

    expect(resumeRequests()).toHaveLength(1);
    expect(t.orderStatus).toHaveBeenCalledTimes(1);
    expect(t.events.success).toHaveBeenCalledTimes(1);
    expect(t.handler.handleSuccess).toHaveBeenCalledTimes(1);

    answerLate(fetchAnswer(answer('failed')));
    await settle(ORDER_STATUS_POLL_INTERVAL_MS);

    expect(resumeRequests()).toHaveLength(1);
    expect(t.events.success).toHaveBeenCalledTimes(1);
    expect(t.handler.handleSuccess).toHaveBeenCalledTimes(1);
    expect(t.events.failure).not.toHaveBeenCalled();
    expect(t.handler.handleFailure).not.toHaveBeenCalled();
  });

  test('a network error is read from the order, never resent', async () => {
    const t = buildCheckout({ realResume: true });
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    t.orderStatus
      .mockResolvedValueOnce(answer('processing'))
      .mockResolvedValue(answer('succeeded'));

    await t.resume();
    await settle(ORDER_STATUS_POLL_INTERVAL_MS);

    expect(resumeRequests()).toHaveLength(1);
    expect(t.orderStatus).toHaveBeenCalledTimes(2);
    expect(t.events.success).toHaveBeenCalledTimes(1);
    expect(t.handler.handleSuccess).toHaveBeenCalledTimes(1);
    expect(t.events.failure).not.toHaveBeenCalled();
  });

  test('an order still processing when every poll ran out stays pending and locked, with no outcome', async () => {
    const t = buildCheckout();
    t.resumePaymentOnce.mockRejectedValue(
      new NetworkError('Request timed out')
    );
    t.orderStatus.mockResolvedValue(answer('processing'));
    const createPayment = jest.fn();
    t.checkout.apiClient.createPayment = createPayment;

    await t.resume();
    await settle(
      ORDER_STATUS_POLL_INTERVAL_MS * ORDER_STATUS_POLL_ATTEMPTS +
        PENDING_ORDER_POLL_INTERVAL_MS * PENDING_ORDER_POLL_ATTEMPTS
    );
    const polls = ORDER_STATUS_POLL_ATTEMPTS + PENDING_ORDER_POLL_ATTEMPTS;
    expect(t.orderStatus).toHaveBeenCalledTimes(polls);

    await settle(PENDING_ORDER_POLL_INTERVAL_MS * 10);
    expect(t.orderStatus).toHaveBeenCalledTimes(polls);
    expect(t.events.pending).toHaveBeenCalledTimes(1);
    expect(t.events.success).not.toHaveBeenCalled();
    expect(t.events.failure).not.toHaveBeenCalled();
    expect(t.handler.handleSuccess).not.toHaveBeenCalled();
    expect(t.handler.handleFailure).not.toHaveBeenCalled();
    expect(t.checkout.getStatus().state).toBe('processing');

    await t.tokenize();
    expect(createPayment).not.toHaveBeenCalled();

    t.orderStatus.mockResolvedValue(answer('succeeded'));
    await expect(t.checkout.checkOrderStatus()).resolves.toBe('succeeded');
    expect(t.handler.handleSuccess).toHaveBeenCalledTimes(1);
  });

  test('an order still processing past the status window is pending, and blocks a new payment', async () => {
    const t = buildCheckout();
    t.resumePaymentOnce.mockRejectedValue(
      new NetworkError('Request timed out')
    );
    t.orderStatus.mockResolvedValue(answer('processing'));
    const createPayment = jest.fn();
    t.checkout.apiClient.createPayment = createPayment;

    await t.resume();
    await settle(ORDER_STATUS_POLL_INTERVAL_MS * ORDER_STATUS_POLL_ATTEMPTS);

    expect(t.events.pending).toHaveBeenCalledWith({ orderId: 'o1' });
    expect(t.events.success).not.toHaveBeenCalled();
    expect(t.events.failure).not.toHaveBeenCalled();
    expect(t.handler.handleFailure).not.toHaveBeenCalled();
    expect(t.handler.handleSuccess).not.toHaveBeenCalled();
    expect(t.resumePaymentOnce).toHaveBeenCalledTimes(1);

    const second = { handleSuccess: jest.fn(), handleFailure: jest.fn() };
    await (
      t.checkout as unknown as {
        handleTokenizeSuccess: (d: unknown, h: unknown) => Promise<void>;
      }
    ).handleTokenizeSuccess({ token: 'pt' }, second);
    expect(createPayment).not.toHaveBeenCalled();
    expect(second.handleFailure).toHaveBeenCalledWith(
      'The previous payment is still processing. Please check back later.'
    );

    t.orderStatus.mockResolvedValue(answer('succeeded'));
    await expect(t.checkout.checkOrderStatus()).resolves.toBe('succeeded');
    expect(t.events.success).toHaveBeenCalledTimes(1);
    expect(t.handler.handleSuccess).toHaveBeenCalledTimes(1);
    expect(t.handler.handleFailure).not.toHaveBeenCalled();
    await t.checkout.destroy();
  });

  test('another method paying the same order is held back from the moment the resume is sent, before onPending', async () => {
    const card = buildCheckout();
    const wallet = buildCheckout();
    let answerResume: (response: CreatePaymentResponse) => void = () =>
      undefined;
    card.resumePaymentOnce.mockReturnValue(
      new Promise(resolve => {
        answerResume = resolve;
      })
    );
    card.orderStatus.mockResolvedValue(answer('processing'));

    const resuming = card.resume();
    expect(shouldStart(wallet.checkout)).toBe(false);

    answerResume(answer('processing'));
    await resuming;
    await settle(ORDER_STATUS_POLL_INTERVAL_MS);
    expect(card.events.pending).not.toHaveBeenCalled();
    expect(shouldStart(wallet.checkout)).toBe(false);
    expect(wallet.events.failure).toHaveBeenCalledTimes(2);

    card.orderStatus.mockResolvedValue(answer('succeeded'));
    await settle(ORDER_STATUS_POLL_INTERVAL_MS);
    expect(card.events.success).toHaveBeenCalledTimes(1);
    expect(card.events.pending).not.toHaveBeenCalled();
    expect(shouldStart(wallet.checkout)).toBe(true);
  });

  test('a resume refused outright leaves the other methods free', async () => {
    const card = buildCheckout();
    const wallet = buildCheckout();
    card.resumePaymentOnce.mockRejectedValue(
      new APIError("request didn't finish correctly", 400)
    );

    await card.resume();

    expect(card.events.failure).toHaveBeenCalledTimes(1);
    expect(shouldStart(wallet.checkout)).toBe(true);
  });

  test('another method paying the same order is held back before its sheet opens, until the order settles', async () => {
    const card = buildCheckout();
    const wallet = buildCheckout();
    card.resumePaymentOnce.mockRejectedValue(
      new NetworkError('Request timed out')
    );
    card.orderStatus.mockResolvedValue(answer('processing'));

    await card.resume();
    await settle(ORDER_STATUS_POLL_INTERVAL_MS * ORDER_STATUS_POLL_ATTEMPTS);
    expect(card.events.pending).toHaveBeenCalledTimes(1);

    expect(shouldStart(wallet.checkout)).toBe(false);
    expect(wallet.events.failure).toHaveBeenCalledTimes(1);

    card.orderStatus.mockResolvedValue(answer('succeeded'));
    await card.checkout.checkOrderStatus();
    expect(shouldStart(wallet.checkout)).toBe(true);

    await card.checkout.destroy();
    await wallet.checkout.destroy();
  });

  test('a destroyed pending checkout no longer holds the order', async () => {
    const card = buildCheckout();
    const other = buildCheckout();
    card.resumePaymentOnce.mockRejectedValue(
      new NetworkError('Request timed out')
    );
    card.orderStatus.mockResolvedValue(answer('processing'));

    await card.resume();
    await settle(ORDER_STATUS_POLL_INTERVAL_MS * ORDER_STATUS_POLL_ATTEMPTS);
    await card.checkout.destroy();

    const createPayment = jest.fn().mockResolvedValue(answer('succeeded'));
    other.checkout.apiClient.createPayment = createPayment;
    await other.tokenize();
    expect(createPayment).toHaveBeenCalledTimes(1);
    await other.checkout.destroy();
  });
});
