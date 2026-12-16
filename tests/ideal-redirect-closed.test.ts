/**
 * @jest-environment jsdom
 */

import { configure, createCheckout } from '../src';
import { CheckoutConfig } from '../src/types';
import PrimerWrapper from '../src/primer-wrapper';

jest.mock('../src/primer-wrapper', () => {
  return jest.fn().mockImplementation(() => ({
    ensurePrimerAvailable: jest.fn(),
    ensurePrimerLoaded: jest.fn().mockResolvedValue(undefined),
    renderCheckout: jest.fn().mockResolvedValue(undefined),
    destroy: jest.fn().mockResolvedValue(undefined),
    disableButtons: jest.fn(),
    validateContainer: jest.fn().mockReturnValue(document.createElement('div')),
  }));
});

jest.mock('../src/skins/default', () => ({
  __esModule: true,
  default: jest.fn(async (checkoutConfig: CheckoutConfig) => {
    const container = document.querySelector(
      checkoutConfig.container
    ) as HTMLElement;
    const element = () => {
      const node = document.createElement('div');
      container.appendChild(node);
      return node;
    };
    return {
      onLoaderChange: jest.fn(),
      onError: jest.fn(),
      onStatusChange: jest.fn(),
      onSuccess: jest.fn(),
      onDestroy: jest.fn(),
      onInputError: jest.fn(),
      onStartPurchase: jest.fn(),
      onPurchaseFailure: jest.fn(),
      onPurchaseCompleted: jest.fn(),
      onMethodsAvailable: jest.fn(),
      getCheckoutOptions: jest.fn().mockReturnValue({
        cardElements: {
          cardNumber: element(),
          expiryDate: element(),
          cvv: element(),
          cardholderName: element(),
          button: document.createElement('button'),
        },
        paymentButtonElements: {
          paypal: element(),
          googlePay: element(),
          applePay: element(),
          ideal: element(),
        },
      }),
    };
  }),
}));

async function setUpCheckout() {
  configure({ baseUrl: 'https://api.example.com', orgId: 'test-org' });
  (global.fetch as jest.Mock).mockResolvedValue({
    ok: true,
    json: () =>
      Promise.resolve({
        status: 'success',
        data: { client_token: 'test-token', order_id: 'order-123' },
      }),
  } as Response);

  const checkout = await createCheckout({
    priceId: 'price-123',
    customer: { externalId: 'user-1', email: 'test@example.com' },
    container: '#test-container',
  });
  const failures = jest.fn();
  const successes = jest.fn();
  checkout.on('purchase-failure', failures);
  checkout.on('success', successes);

  const renderCheckout = (PrimerWrapper as unknown as jest.Mock).mock.results
    .map(result => result.value)
    .find(
      instance => (instance.renderCheckout as jest.Mock).mock.calls.length > 0
    ).renderCheckout as jest.Mock;
  const primerOptions = renderCheckout.mock.calls[0][1];

  return { checkout, failures, successes, primerOptions };
}

function answer(data: Record<string, unknown>) {
  return {
    ok: true,
    json: () => Promise.resolve({ status: 'success', data }),
  } as Response;
}

const idealTap = { paymentMethodType: 'ADYEN_IDEAL' };
const pending = { order_id: 'order-123', checkout_status: 'processing' };

/** The buyer is sent to the bank's page: Billing answers create_payment with the redirect. */
async function sendToBank(
  primerOptions: Awaited<ReturnType<typeof setUpCheckout>>['primerOptions'],
  orderId = 'order-123'
) {
  (global.fetch as jest.Mock).mockResolvedValueOnce(
    answer({ order_id: orderId, action_required_token: 'redirect-token' })
  );
  primerOptions.onTokenizeShouldStart(idealTap);
  primerOptions.onTokenizeStart();
  const primerHandler = {
    handleFailure: jest.fn(),
    handleSuccess: jest.fn(),
    continueWithNewClientToken: jest.fn(),
  };
  await primerOptions.onTokenizeSuccess({ token: 'pm-token' }, primerHandler);
  expect(primerHandler.continueWithNewClientToken).toHaveBeenCalledWith(
    'redirect-token'
  );
}

/** Longer than the whole closed-page check (5 polls, 2 s apart). */
const settle = () => jest.advanceTimersByTimeAsync(15000);
const close = (
  primerOptions: Awaited<ReturnType<typeof setUpCheckout>>['primerOptions']
) => primerOptions.onPaymentMethodAction('PAYMENT_METHOD_UNSELECTED');
const fetchCalls = () => (global.fetch as jest.Mock).mock.calls.length;
const resumeHandler = () => ({
  handleFailure: jest.fn(),
  handleSuccess: jest.fn(),
});

describe('iDEAL bank page closed', () => {
  beforeEach(() => {
    (PrimerWrapper as unknown as jest.Mock).mockClear();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('an unpaid attempt ends as not completed, in the checkout texts', async () => {
    const { checkout, failures, successes, primerOptions } =
      await setUpCheckout();
    checkout.setTexts({ paymentNotCompleted: 'Betaling niet voltooid' });
    await sendToBank(primerOptions);
    (global.fetch as jest.Mock).mockResolvedValue(answer(pending));

    close(primerOptions);
    expect(checkout.isInState('processing')).toBe(true);
    await settle();

    expect(successes).not.toHaveBeenCalled();
    expect(failures).toHaveBeenCalledTimes(1);
    expect(failures.mock.calls[0][0].message).toBe('Betaling niet voltooid');
    expect(failures.mock.calls[0][0].orderId).toBe('order-123');
    expect(checkout.isInState('ready')).toBe(true);
  });

  test('a payment finished just before the close is reported as success', async () => {
    const { checkout, failures, successes, primerOptions } =
      await setUpCheckout();
    await sendToBank(primerOptions);
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce(answer(pending))
      .mockResolvedValue(
        answer({ order_id: 'order-123', checkout_status: 'succeeded' })
      );

    close(primerOptions);
    await settle();

    expect(failures).not.toHaveBeenCalled();
    expect(successes).toHaveBeenCalledTimes(1);
    expect(successes).toHaveBeenCalledWith({
      orderId: 'order-123',
      status: 'succeeded',
    });
    expect(checkout.isInState('completed')).toBe(true);
  });

  test('a declined order ends with its decline, not as not completed', async () => {
    const { checkout, failures, primerOptions } = await setUpCheckout();
    await sendToBank(primerOptions);
    (global.fetch as jest.Mock).mockResolvedValue(
      answer({
        order_id: 'order-123',
        checkout_status: 'failed',
        failed_message_for_user: 'Declined by the bank',
      })
    );

    close(primerOptions);
    await settle();

    expect(failures).toHaveBeenCalledTimes(1);
    expect(failures.mock.calls[0][0].message).toBe('Declined by the bank');
    expect(checkout.isInState('ready')).toBe(true);
  });

  test('coming back through the bank page is not a closed page', async () => {
    const { failures, primerOptions } = await setUpCheckout();
    await sendToBank(primerOptions);
    (global.fetch as jest.Mock).mockResolvedValue(
      answer({ order_id: 'order-123', checkout_status: 'succeeded' })
    );
    await primerOptions.onResumeSuccess(
      { resumeToken: 'resume-token' },
      resumeHandler()
    );
    const calls = fetchCalls();

    close(primerOptions);
    await settle();

    expect(fetchCalls()).toBe(calls);
    expect(failures).not.toHaveBeenCalled();
  });

  test('a return through the bank page during the check wins over the close', async () => {
    const { checkout, failures, successes, primerOptions } =
      await setUpCheckout();
    await sendToBank(primerOptions);
    (global.fetch as jest.Mock).mockResolvedValue(answer(pending));

    close(primerOptions);
    await jest.advanceTimersByTimeAsync(1000);
    (global.fetch as jest.Mock).mockResolvedValue(
      answer({ order_id: 'order-123', checkout_status: 'succeeded' })
    );
    await primerOptions.onResumeSuccess(
      { resumeToken: 'resume-token' },
      resumeHandler()
    );
    await settle();

    expect(failures).not.toHaveBeenCalled();
    expect(successes).toHaveBeenCalledTimes(1);
    expect(checkout.isInState('ready')).toBe(true);
  });

  test.each([
    ['a resume error', 'onResumeError'],
    ['a checkout failure', 'onCheckoutFail'],
    ['a tokenize error', 'onTokenizeError'],
  ])(
    'after %s a later unselect is not a closed bank page',
    async (_, callback) => {
      const { failures, primerOptions } = await setUpCheckout();
      await sendToBank(primerOptions);
      primerOptions[callback]({ code: 'ERROR', message: 'failed' });
      failures.mockClear();
      const calls = fetchCalls();

      close(primerOptions);
      await settle();

      expect(fetchCalls()).toBe(calls);
      expect(failures).not.toHaveBeenCalled();
    }
  );

  test('a new attempt after the bank page drops the redirect', async () => {
    const { failures, primerOptions } = await setUpCheckout();
    await sendToBank(primerOptions);
    // the buyer turns to the card: Primer starts a new attempt without a closed-page signal first
    primerOptions.onTokenizeShouldStart({ paymentMethodType: 'PAYMENT_CARD' });
    primerOptions.onTokenizeStart();
    const calls = fetchCalls();

    close(primerOptions);
    await settle();

    expect(fetchCalls()).toBe(calls);
    expect(failures).not.toHaveBeenCalled();
  });

  test('destroying the checkout during the check reports nothing', async () => {
    const { checkout, failures, successes, primerOptions } =
      await setUpCheckout();
    await sendToBank(primerOptions);
    (global.fetch as jest.Mock).mockResolvedValue(answer(pending));

    close(primerOptions);
    await jest.advanceTimersByTimeAsync(1000);
    await checkout.destroy();
    const calls = fetchCalls();
    await settle();

    expect(fetchCalls()).toBe(calls);
    expect(failures).not.toHaveBeenCalled();
    expect(successes).not.toHaveBeenCalled();
  });

  test('a retry after the close checks the order of the retry', async () => {
    const { failures, primerOptions } = await setUpCheckout();
    await sendToBank(primerOptions);
    (global.fetch as jest.Mock).mockResolvedValue(answer(pending));
    close(primerOptions);
    await settle();
    expect(failures).toHaveBeenCalledTimes(1);

    // Billing declines the waiting order and answers the retry with a new one
    await sendToBank(primerOptions, 'order-456');
    (global.fetch as jest.Mock).mockResolvedValue(
      answer({ order_id: 'order-456', checkout_status: 'processing' })
    );
    close(primerOptions);
    await settle();

    expect(failures).toHaveBeenCalledTimes(2);
    expect(failures.mock.calls[1][0].orderId).toBe('order-456');
    const polled = (global.fetch as jest.Mock).mock.calls
      .slice(-5)
      .map(([, init]) => JSON.parse(init.body).order_id);
    expect(polled).toEqual(Array(5).fill('order-456'));
  });

  test.each([
    ['a resume error', 'onResumeError'],
    ['a checkout failure', 'onCheckoutFail'],
  ])(
    '%s during the check ends it and leaves the checkout ready',
    async (_, callback) => {
      const { checkout, failures, primerOptions } = await setUpCheckout();
      await sendToBank(primerOptions);
      (global.fetch as jest.Mock).mockResolvedValue(answer(pending));

      close(primerOptions);
      await jest.advanceTimersByTimeAsync(1000);
      primerOptions[callback]({ code: 'ERROR', message: 'failed' });
      await settle();

      expect(failures).toHaveBeenCalledTimes(1);
      expect(failures.mock.calls[0][0].message).toBe('failed');
      expect(checkout.isInState('ready')).toBe(true);
    }
  );

  test('a return through the bank page after the check found it paid is not paid twice', async () => {
    const { checkout, successes, primerOptions } = await setUpCheckout();
    await sendToBank(primerOptions);
    (global.fetch as jest.Mock).mockResolvedValue(
      answer({ order_id: 'order-123', checkout_status: 'succeeded' })
    );
    close(primerOptions);
    await settle();
    expect(successes).toHaveBeenCalledTimes(1);
    const calls = fetchCalls();

    const handler = resumeHandler();
    await primerOptions.onResumeSuccess({ resumeToken: 'late' }, handler);

    expect(handler.handleSuccess).toHaveBeenCalledTimes(1);
    expect(fetchCalls()).toBe(calls);
    expect(successes).toHaveBeenCalledTimes(1);
    expect(checkout.isInState('completed')).toBe(true);
  });

  test('a cancelled order is a payment not completed', async () => {
    const { checkout, failures, primerOptions } = await setUpCheckout();
    await sendToBank(primerOptions);
    (global.fetch as jest.Mock).mockResolvedValue(
      answer({ order_id: 'order-123', checkout_status: 'cancelled' })
    );

    close(primerOptions);
    await settle();

    expect(failures).toHaveBeenCalledTimes(1);
    expect(failures.mock.calls[0][0].message).toBe(
      'The payment was not completed. Please try again.'
    );
    expect(checkout.isInState('ready')).toBe(true);
  });
});
