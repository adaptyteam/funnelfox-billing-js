/**
 * @jest-environment jsdom
 */

import CheckoutInstance from '../src/checkout';
import {
  EVENTS,
  ORDER_STATUS_POLL_ATTEMPTS,
  ORDER_STATUS_POLL_INTERVAL_MS,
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

function buildCheckout() {
  const checkout = new CheckoutInstance({
    orgId: 'org',
    checkoutConfig: {
      customer: {},
    } as unknown as CheckoutConfigWithCallbacks,
  });
  checkout.orderId = 'o1';
  const resumePaymentOnce = jest.fn();
  const orderStatus = jest.fn();
  checkout.apiClient.resumePaymentOnce = resumePaymentOnce;
  checkout.apiClient.orderStatus = orderStatus;
  const events = {
    success: jest.fn(),
    failure: jest.fn(),
    pending: jest.fn(),
  };
  checkout.on(EVENTS.SUCCESS, events.success);
  checkout.on(EVENTS.PURCHASE_FAILURE, events.failure);
  checkout.on(EVENTS.PURCHASE_PENDING, events.pending);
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

describe('standard checkout resume_payment', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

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
    expect(t.handler.handleFailure).toHaveBeenCalledTimes(1);
    expect(t.events.success).not.toHaveBeenCalled();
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

  test('another method paying the same order is held back before its sheet opens, until the order settles', async () => {
    const card = buildCheckout();
    const wallet = buildCheckout();
    card.resumePaymentOnce.mockRejectedValue(
      new NetworkError('Request timed out')
    );
    card.orderStatus.mockResolvedValue(answer('processing'));
    const shouldStart = (checkout: CheckoutInstance) =>
      (
        checkout as unknown as {
          getCheckoutOptions: (o: object) => {
            onTokenizeShouldStart: (d: {
              paymentMethodType: string;
            }) => boolean;
          };
        }
      )
        .getCheckoutOptions({})
        .onTokenizeShouldStart({ paymentMethodType: 'GOOGLE_PAY' });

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
