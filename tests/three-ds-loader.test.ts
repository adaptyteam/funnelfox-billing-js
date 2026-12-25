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
        },
      }),
    };
  }),
}));

const respond = (data: Record<string, unknown>) =>
  ({
    ok: true,
    json: () => Promise.resolve({ status: 'success', data }),
  }) as Response;

const actionRequired = () =>
  respond({
    order_id: 'order-123',
    checkout_status: 'pending',
    action_required_token: '3ds-token',
  });

async function startCardPayment() {
  configure({ baseUrl: 'https://api.example.com', orgId: 'test-org' });
  (global.fetch as jest.Mock).mockResolvedValue(
    respond({ client_token: 'test-token', order_id: 'order-123' })
  );
  const checkout = await createCheckout({
    priceId: 'price-123',
    customer: { externalId: 'user-1', email: 'test@example.com' },
    container: '#test-container',
  });
  const loader: boolean[] = [];
  const failures: unknown[] = [];
  checkout.on('loader-change', state => loader.push(state));
  checkout.on('purchase-failure', error => failures.push(error));
  const wrapper = (PrimerWrapper as unknown as jest.Mock).mock.results
    .map(result => result.value)
    .find(instance => instance.renderCheckout.mock.calls.length > 0);
  const [, primerOptions, { onSubmit }] = wrapper.renderCheckout.mock.calls[0];
  const handler = {
    handleFailure: jest.fn(),
    handleSuccess: jest.fn(),
    continueWithNewClientToken: jest.fn(),
  };
  const isFormDisabled = () => wrapper.disableButtons.mock.calls.at(-1)?.[0];
  primerOptions.onTokenizeShouldStart({ paymentMethodType: 'PAYMENT_CARD' });
  return {
    checkout,
    loader,
    failures,
    primerOptions,
    onSubmit,
    handler,
    isFormDisabled,
  };
}

async function reach3ds() {
  const payment = await startCardPayment();
  (global.fetch as jest.Mock).mockResolvedValueOnce(actionRequired());
  await payment.primerOptions.onTokenizeSuccess(
    { token: 't' },
    payment.handler
  );
  return payment;
}

function rejectUnhandled(reason: unknown) {
  const event = new Event('unhandledrejection') as PromiseRejectionEvent;
  Object.defineProperty(event, 'reason', { value: reason });
  window.dispatchEvent(event);
}

describe('loader during the 3DS step', () => {
  let current: Awaited<ReturnType<typeof startCardPayment>> | undefined;

  beforeEach(() => (PrimerWrapper as unknown as jest.Mock).mockClear());
  afterEach(async () => {
    await current?.checkout.destroy();
    current = undefined;
  });

  function expectReleased(payment: typeof current) {
    expect(payment?.loader.at(-1)).toBe(false);
    expect(payment?.isFormDisabled()).toBe(false);
    expect(payment?.checkout.getStatus().state).toBe('ready');
  }

  test('goes off after a payment without 3DS', async () => {
    const payment = (current = await startCardPayment());
    (global.fetch as jest.Mock).mockResolvedValueOnce(
      respond({ order_id: 'order-123', checkout_status: 'failed' })
    );
    await payment.primerOptions.onTokenizeSuccess(
      { token: 't' },
      payment.handler
    );
    expectReleased(payment);
  });

  test('stays on, with the form disabled, while 3DS runs', async () => {
    const payment = (current = await reach3ds());
    expect(payment.handler.continueWithNewClientToken).toHaveBeenCalledWith(
      '3ds-token'
    );
    expect(payment.loader).not.toContain(false);
    expect(payment.isFormDisabled()).toBe(true);
    expect(payment.checkout.getStatus().state).toBe('action_required');
  });

  test.each(['succeeded', 'failed'])(
    'goes off once, after the resumed payment is %s',
    async status => {
      const payment = (current = await reach3ds());
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        respond({ order_id: 'order-123', checkout_status: status })
      );
      await payment.primerOptions.onResumeSuccess(
        { resumeToken: 'r' },
        payment.handler
      );
      expect(payment.loader.filter(state => !state)).toHaveLength(1);
      expectReleased(payment);
    }
  );

  test('goes off without an error when the shopper closes the 3DS window', async () => {
    const payment = (current = await reach3ds());
    payment.primerOptions.onResumeError({
      code: 'RESUME_ERROR',
      message: "Can't fetch resume key",
      stack: 'PROCESSOR_3DS',
    });
    expect(payment.failures).toHaveLength(0);
    expectReleased(payment);
  });

  test('goes off with an error when Primer cannot resume', async () => {
    const payment = (current = await reach3ds());
    payment.primerOptions.onResumeError({
      code: 'RESUME_ERROR',
      message: 'Cannot do step',
    });
    expect(payment.failures).toHaveLength(1);
    expectReleased(payment);
  });

  test('goes off with an error when 3DS run by Primer throws, which Primer reports to nobody', async () => {
    const payment = (current = await reach3ds());
    rejectUnhandled(new Error('unrelated'));
    expect(payment.loader.at(-1)).toBe(true);
    const error = Object.assign(new Error('Cannot perform threeDS'), {
      code: 'THREE_DS_AUTH_FAILED',
    });
    rejectUnhandled(error);
    rejectUnhandled(error);
    expect(payment.failures).toHaveLength(1);
    expect(payment.loader.filter(state => !state)).toHaveLength(1);
    expectReleased(payment);
  });

  test('goes off when Primer rejects the 3DS token before the tokenize handler returns', async () => {
    const payment = (current = await startCardPayment());
    (global.fetch as jest.Mock).mockResolvedValueOnce(actionRequired());
    payment.handler.continueWithNewClientToken.mockImplementation(() =>
      payment.primerOptions.onResumeError({ code: 'RESUME_ERROR' })
    );
    await payment.primerOptions.onTokenizeSuccess(
      { token: 't' },
      payment.handler
    );
    expectReleased(payment);
  });

  test('goes off when the checkout is destroyed', async () => {
    const payment = await reach3ds();
    await payment.checkout.destroy();
    expect(payment.loader.at(-1)).toBe(false);
  });

  test('refuses a second payment and a price change while 3DS runs', async () => {
    const payment = (current = await reach3ds());
    payment.onSubmit(true);
    expect(
      payment.primerOptions.onTokenizeShouldStart({
        paymentMethodType: 'PAYMENT_CARD',
      })
    ).toBe(false);
    payment.onSubmit(false);
    expect(payment.loader).not.toContain(false);
    expect(payment.checkout.getStatus().state).toBe('action_required');
    await expect(payment.checkout.updatePrice('price-456')).rejects.toThrow(
      'Cannot update price while payment is processing'
    );
  });

  test.each(['onTokenizeError', 'onCheckoutFail'])(
    'stays on when another method reports %s while 3DS runs',
    async callback => {
      const payment = (current = await reach3ds());
      payment.primerOptions[callback]({ code: 'TOKENIZATION_ERROR' });
      expect(payment.failures).toHaveLength(1);
      expect(payment.loader).not.toContain(false);
      expect(payment.isFormDisabled()).toBe(true);
      expect(payment.checkout.getStatus().state).toBe('action_required');
    }
  );

  test('does not start for a checkout destroyed while create_payment runs', async () => {
    const payment = await startCardPayment();
    let answer: (response: Response) => void = () => undefined;
    (global.fetch as jest.Mock).mockReturnValueOnce(
      new Promise<Response>(resolve => (answer = resolve))
    );
    const run = payment.primerOptions.onTokenizeSuccess(
      { token: 't' },
      payment.handler
    );
    await payment.checkout.destroy();
    const addListener = jest.spyOn(window, 'addEventListener');
    answer(actionRequired());
    await run;
    expect(addListener).not.toHaveBeenCalledWith(
      'unhandledrejection',
      expect.anything()
    );
    addListener.mockRestore();
  });

  test('stays processing, with the price locked, while create_payment runs', async () => {
    const payment = (current = await startCardPayment());
    let answer: (response: Response) => void = () => undefined;
    (global.fetch as jest.Mock).mockReturnValueOnce(
      new Promise<Response>(resolve => (answer = resolve))
    );
    payment.onSubmit(true);
    const run = payment.primerOptions.onTokenizeSuccess(
      { token: 't' },
      payment.handler
    );
    payment.onSubmit(false);
    expect(payment.checkout.getStatus().state).toBe('processing');
    await expect(payment.checkout.updatePrice('price-456')).rejects.toThrow(
      'Cannot update price while payment is processing'
    );
    answer(respond({ order_id: 'order-123', checkout_status: 'failed' }));
    await run;
    expectReleased(payment);
  });

  test('lets the shopper pay again after a closed 3DS window', async () => {
    const payment = (current = await reach3ds());
    payment.primerOptions.onResumeError({
      code: 'RESUME_ERROR',
      message: "Can't fetch resume key",
      stack: 'PROCESSOR_3DS',
    });
    expect(
      payment.primerOptions.onTokenizeShouldStart({
        paymentMethodType: 'PAYMENT_CARD',
      })
    ).toBe(true);
    (global.fetch as jest.Mock).mockResolvedValueOnce(actionRequired());
    await payment.primerOptions.onTokenizeSuccess(
      { token: 't2' },
      payment.handler
    );
    expect(payment.loader.at(-1)).toBe(true);
    expect(payment.isFormDisabled()).toBe(true);
  });
});
