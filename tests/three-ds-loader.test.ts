/**
 * @jest-environment jsdom
 */
import { configure, createCheckout } from '../src';
import { CheckoutConfig } from '../src/types';
import PrimerWrapper from '../src/primer-wrapper';
import CheckoutInstance from '../src/checkout';

jest.mock('../src/assets/loader/loader.html', () => ({
  __esModule: true,
  default: '<div class="ff-sdk-loader-container"></div>',
}));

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

const actionRequired = (token = '3ds-token') =>
  respond({
    order_id: 'order-123',
    checkout_status: 'pending',
    action_required_token: token,
  });

async function startCardPayment(
  session = { order: 'order-123', token: 'test-token', user: 'user-1' }
) {
  configure({ baseUrl: 'https://api.example.com', orgId: 'test-org' });
  (global.fetch as jest.Mock).mockResolvedValue(
    respond({ client_token: session.token, order_id: session.order })
  );
  const checkout = await createCheckout({
    priceId: 'price-123',
    customer: { externalId: session.user, email: 'test@example.com' },
    container: '#test-container',
  });
  const loader: boolean[] = [];
  const failures: unknown[] = [];
  checkout.on('loader-change', state => loader.push(state));
  checkout.on('purchase-failure', error => failures.push(error));
  // The newest rendered wrapper belongs to this checkout when a test opens several.
  const wrapper = (PrimerWrapper as unknown as jest.Mock).mock.results
    .map(result => result.value)
    .filter(instance => instance.renderCheckout.mock.calls.length > 0)
    .at(-1);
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

  test('destroy removes only its blocked initialization loader, even on container reuse', async () => {
    const container = document.querySelector('#test-container')!;
    const other = document.createElement('div');
    other.className = 'ff-sdk-loader-container';
    document.body.prepend(other);
    const old = new CheckoutInstance({
      orgId: 'org',
      checkoutConfig: {
        container: '#test-container',
        priceId: 'p',
        customer: { externalId: 'old' },
      },
    });
    let answer: (value: Response) => void;
    (global.fetch as jest.Mock).mockReturnValueOnce(
      new Promise(resolve => (answer = resolve))
    );
    const init = old.initialize();
    expect(container.querySelector('.ff-sdk-loader-container')).not.toBeNull();
    const cleanup = old.destroy();
    expect(container.querySelector('.ff-sdk-loader-container')).toBeNull();
    expect(other.isConnected).toBe(true);
    const replacement = other.cloneNode();
    container.appendChild(replacement);
    answer(respond({ order_id: 'old', client_token: 'old' }));
    await expect(init).rejects.toThrow();
    await cleanup;
    expect(replacement.isConnected).toBe(true);
    other.remove();
  });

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

  const threeDsFailed = () =>
    Object.assign(new Error('Cannot perform threeDS'), {
      code: 'THREE_DS_AUTH_FAILED',
    });
  const statusCalls = () =>
    (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
      String(url).includes('/order_status')
    );
  const flush = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  test('an unrelated global rejection is ignored', async () => {
    const payment = (current = await reach3ds());
    const calls = (global.fetch as jest.Mock).mock.calls.length;
    rejectUnhandled(new Error('unrelated'));
    await flush();
    expect(payment.loader).not.toContain(false);
    expect(payment.isFormDisabled()).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(calls);
  });

  test('a 3DS rejection only asks Billing early and never fails on its own', async () => {
    const payment = (current = await reach3ds());
    (global.fetch as jest.Mock).mockResolvedValue(
      respond({ order_id: 'order-123', checkout_status: 'pending' })
    );
    rejectUnhandled(threeDsFailed());
    rejectUnhandled(threeDsFailed());
    await flush();
    expect(statusCalls()).toHaveLength(1);
    expect(payment.failures).toHaveLength(0);
    expect(payment.handler.handleFailure).not.toHaveBeenCalled();
    expect(payment.isFormDisabled()).toBe(true);
    expect(payment.checkout.getStatus().state).toBe('processing');
  });

  test('a 3DS rejection fails the payment once Billing confirms the decline', async () => {
    const payment = (current = await reach3ds());
    (global.fetch as jest.Mock).mockResolvedValue(
      respond({ order_id: 'order-123', checkout_status: 'failed' })
    );
    rejectUnhandled(threeDsFailed());
    await flush();
    expect(payment.failures).toHaveLength(1);
    expect(payment.isFormDisabled()).toBe(false);
    expect(payment.loader.at(-1)).toBe(false);
  });

  test('one page-wide 3DS rejection does not release another checkout', async () => {
    const a = await reach3ds();
    const b = await startCardPayment({
      order: 'order-456',
      token: 'other-session',
      user: 'user-2',
    });
    try {
      (global.fetch as jest.Mock).mockResolvedValueOnce(
        respond({
          order_id: 'order-456',
          checkout_status: 'pending',
          action_required_token: 'other-token',
        })
      );
      await b.primerOptions.onTokenizeSuccess({ token: 't' }, b.handler);
      (global.fetch as jest.Mock).mockImplementation(
        async (url: string, init?: RequestInit) => {
          const body = String(init?.body ?? '');
          if (
            String(url).includes('/order_status') &&
            body.includes('order-456')
          )
            return respond({
              order_id: 'order-456',
              checkout_status: 'pending',
            });
          return respond({ order_id: 'order-123', checkout_status: 'failed' });
        }
      );
      rejectUnhandled(threeDsFailed());
      await flush();
      expect(a.failures).toHaveLength(1);
      expect(a.isFormDisabled()).toBe(false);
      expect(b.failures).toHaveLength(0);
      expect(b.handler.handleFailure).not.toHaveBeenCalled();
      expect(b.isFormDisabled()).toBe(true);
      expect(b.checkout.getStatus().state).toBe('processing');
    } finally {
      await a.checkout.destroy();
      await b.checkout.destroy();
    }
  });

  test('a separate checkout on the same order cannot pay while 3DS runs (funnel card + wallets)', async () => {
    const card = await reach3ds();
    // A funnel mounts wallets as another checkout (own group or bare initMethod)
    // that shares the cached order and client session.
    const wallet = await startCardPayment();
    try {
      expect(wallet.isFormDisabled()).toBe(true);
      const calls = (global.fetch as jest.Mock).mock.calls.length;
      expect(
        wallet.primerOptions.onTokenizeShouldStart({
          paymentMethodType: 'GOOGLE_PAY',
        })
      ).toBe(false);
      await wallet.primerOptions.onTokenizeSuccess(
        { token: 'gp' },
        wallet.handler
      );
      expect(global.fetch).toHaveBeenCalledTimes(calls);
      expect(wallet.handler.handleFailure).toHaveBeenCalled();
      expect(card.isFormDisabled()).toBe(true);

      (global.fetch as jest.Mock).mockResolvedValue(
        respond({ order_id: 'order-123', checkout_status: 'failed' })
      );
      rejectUnhandled(threeDsFailed());
      await flush();
      expect(card.failures).toHaveLength(1);
      expect(wallet.isFormDisabled()).toBe(false);
    } finally {
      await card.checkout.destroy();
      await wallet.checkout.destroy();
    }
  });

  test('another checkout of the same buyer on its own order cannot pay while 3DS runs (card + Google Pay)', async () => {
    const card = await reach3ds();
    // The funnel's wallet method group holds its own order and client session.
    const wallet = await startCardPayment({
      order: 'order-456',
      token: 'other-token',
      user: 'user-1',
    });
    // A different buyer on the page is not blocked.
    const stranger = await startCardPayment({
      order: 'order-789',
      token: 'stranger-token',
      user: 'user-2',
    });
    try {
      expect(wallet.isFormDisabled()).toBe(true);
      expect(
        wallet.primerOptions.onTokenizeShouldStart({
          paymentMethodType: 'GOOGLE_PAY',
        })
      ).toBe(false);
      const calls = (global.fetch as jest.Mock).mock.calls.length;
      await wallet.primerOptions.onTokenizeSuccess(
        { token: 'gp' },
        wallet.handler
      );
      expect(global.fetch).toHaveBeenCalledTimes(calls);
      expect(wallet.handler.handleFailure).toHaveBeenCalled();
      expect(stranger.isFormDisabled()).not.toBe(true);

      await card.checkout.destroy();
      expect(wallet.isFormDisabled()).toBe(false);
    } finally {
      await card.checkout.destroy();
      await wallet.checkout.destroy();
      await stranger.checkout.destroy();
    }
  });

  test('destroying the paying checkout releases the page lock', async () => {
    const card = await reach3ds();
    const wallet = await startCardPayment();
    try {
      expect(wallet.isFormDisabled()).toBe(true);
      await card.checkout.destroy();
      expect(wallet.isFormDisabled()).toBe(false);
    } finally {
      await wallet.checkout.destroy();
    }
  });

  test('a destroyed checkout drops its 3DS rejection listener', async () => {
    const payment = await reach3ds();
    const removed = jest.spyOn(window, 'removeEventListener');
    await payment.checkout.destroy();
    expect(removed).toHaveBeenCalledWith(
      'unhandledrejection',
      expect.any(Function)
    );
    removed.mockRestore();
    const calls = (global.fetch as jest.Mock).mock.calls.length;
    rejectUnhandled(threeDsFailed());
    await flush();
    expect(global.fetch).toHaveBeenCalledTimes(calls);
  });

  describe('Billing recovery', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());
    const handler = () => ({
      handleFailure: jest.fn(),
      handleSuccess: jest.fn(),
      continueWithNewClientToken: jest.fn(),
    });
    const status = (checkout_status: string) =>
      respond({ order_id: 'order-123', checkout_status });

    test.each([
      'action',
      'processing',
      'succeeded',
      'reject',
      'resume',
      'status',
    ])(
      'blocked teardown invalidates delayed %s and submit callbacks immediately',
      async path => {
        const p =
          path === 'resume' || path === 'status'
            ? await reach3ds()
            : await startCardPayment();
        const wrapper = (PrimerWrapper as unknown as jest.Mock).mock.results
          .map(r => r.value)
          .find(w => w.renderCheckout.mock.calls.length);
        let release: () => void;
        wrapper.destroy.mockReturnValue(
          new Promise<void>(resolve => (release = resolve))
        );
        const fetch = (global.fetch as jest.Mock).mockClear();
        let answer: (r: Response) => void;
        let reject: (e: Error) => void;
        fetch.mockReturnValueOnce(
          new Promise((resolve, fail) => {
            answer = resolve;
            reject = fail;
          })
        );
        const next = handler();
        const run =
          path === 'resume'
            ? p.primerOptions.onResumeSuccess({ resumeToken: 'r' }, next)
            : path === 'status'
              ? jest.advanceTimersByTimeAsync(30000)
              : p.primerOptions.onTokenizeSuccess({ token: 'pm' }, next);
        if (path === 'status') await run;
        else await jest.advanceTimersByTimeAsync(0);
        expect(fetch).toHaveBeenCalledTimes(1);
        const destroyed = jest.fn();
        p.checkout.on('destroy', destroyed);
        const cleanup = p.checkout.destroy();
        expect(p.checkout.getStatus()).toMatchObject({
          isDestroyed: true,
          orderId: null,
          state: 'destroyed',
        });
        expect(destroyed).toHaveBeenCalledTimes(1);
        const count = wrapper.disableButtons.mock.calls.length;
        p.onSubmit(true);
        p.onSubmit(false);
        if (path === 'reject') reject(new Error('late'));
        else
          answer(
            path === 'action'
              ? actionRequired()
              : status(path === 'processing' ? path : 'succeeded')
          );
        await run;
        await p.primerOptions.onResumeSuccess({ resumeToken: 'stale' }, next);
        await jest.advanceTimersByTimeAsync(60000);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(next.handleFailure).not.toHaveBeenCalled();
        expect(next.handleSuccess).not.toHaveBeenCalled();
        expect(next.continueWithNewClientToken).not.toHaveBeenCalled();
        expect(wrapper.disableButtons).toHaveBeenCalledTimes(count);
        expect(p.loader.filter(v => !v)).toHaveLength(1);
        expect(jest.getTimerCount()).toBe(0);
        release();
        await cleanup;
      }
    );

    test('without an onPending handler the loader stays and Billing is checked quietly for 3 minutes', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockResolvedValue(status('processing'));
      await p.primerOptions.onTokenizeSuccess({ token: 'pm' }, p.handler);
      await jest.advanceTimersByTimeAsync(30000);
      // The first 30 s are the usual 2-second checks; the loader stays on after them.
      const afterFast = fetch.mock.calls.length;
      expect(p.loader).not.toContain(false);
      expect(p.isFormDisabled()).toBe(true);
      await jest.advanceTimersByTimeAsync(60000);
      expect(fetch.mock.calls.length - afterFast).toBe(6);
      expect(p.loader).not.toContain(false);
      // Billing settles during the quiet checks: success, no second payment.
      fetch.mockResolvedValue(status('succeeded'));
      await jest.advanceTimersByTimeAsync(10000);
      expect(p.handler.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.failures).toHaveLength(0);
      expect(
        fetch.mock.calls.filter(([url]) =>
          String(url).includes('create_payment')
        )
      ).toHaveLength(1);
    });

    test('without an onPending handler the loader goes off after 3 minutes, locks kept', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockResolvedValue(status('processing'));
      await p.primerOptions.onTokenizeSuccess({ token: 'pm' }, p.handler);
      await jest.advanceTimersByTimeAsync(179000);
      expect(p.loader).not.toContain(false);
      await jest.advanceTimersByTimeAsync(2000);
      expect(p.loader.at(-1)).toBe(false);
      expect(p.isFormDisabled()).toBe(true);
      expect(p.failures).toHaveLength(0);
      fetch.mockResolvedValueOnce(status('succeeded'));
      await expect(p.checkout.checkOrderStatus()).resolves.toBe('succeeded');
    });

    test('a lost resume_payment answer is checked with Billing, not shown as a decline', async () => {
      const p = (current = await reach3ds());
      const fetch = global.fetch as jest.Mock;
      fetch.mockImplementation(async (url: string) => {
        if (String(url).includes('resume_payment'))
          throw new TypeError('Failed to fetch');
        return status('succeeded');
      });
      const resumeHandler = handler();
      await p.primerOptions.onResumeSuccess?.(
        { resumeToken: 'r' },
        resumeHandler
      );
      await jest.advanceTimersByTimeAsync(0);
      expect(p.failures).toHaveLength(0);
      expect(resumeHandler.handleFailure).not.toHaveBeenCalled();
      expect(resumeHandler.handleSuccess).toHaveBeenCalledTimes(1);
      expect(
        fetch.mock.calls.filter(([url]) =>
          String(url).includes('resume_payment')
        )
      ).toHaveLength(1);
    });

    const createCalls = (fetch: jest.Mock) =>
      fetch.mock.calls.filter(([url]) =>
        String(url).includes('create_payment')
      );

    test('a lost create_payment answer is checked with Billing: a payment that went through succeeds', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockImplementation(async (url: string) => {
        if (
          String(url).includes('create_payment') &&
          createCalls(fetch).length <= 3
        )
          throw new TypeError('Failed to fetch');
        return status('succeeded');
      });
      const run = p.primerOptions.onTokenizeSuccess({ token: 'pm' }, p.handler);
      await jest.advanceTimersByTimeAsync(10000);
      await run;
      await jest.advanceTimersByTimeAsync(0);
      // The resend shares the idempotency key of the press; no error, no unlocked form in between.
      expect(createCalls(fetch)).toHaveLength(4);
      expect(p.failures).toHaveLength(0);
      expect(p.handler.handleFailure).not.toHaveBeenCalled();
      expect(p.handler.handleSuccess).toHaveBeenCalledTimes(1);
    });

    test('a lost create_payment answer Billing never settles opens the form again on the same order', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockImplementation(async (url: string) => {
        if (String(url).includes('create_payment'))
          throw new TypeError('Failed to fetch');
        return status('processing');
      });
      const run = p.primerOptions.onTokenizeSuccess({ token: 'pm' }, p.handler);
      await jest.advanceTimersByTimeAsync(10000);
      await run;
      // Still checking Billing: the form stays locked and no error is shown yet.
      expect(p.failures).toHaveLength(0);
      expect(p.isFormDisabled()).toBe(true);
      expect(p.loader).not.toContain(false);
      await jest.advanceTimersByTimeAsync(30000);
      expect(p.failures).toHaveLength(1);
      expect(p.handler.handleFailure).toHaveBeenCalledTimes(1);
      expectReleased(p);
      expect(p.checkout.getStatus().orderId).toBe('order-123');
      expect(createCalls(fetch).length).toBeLessThan(10);
    });

    const decline = async (p: NonNullable<typeof current>) => {
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockResolvedValueOnce(status('failed'));
      await p.primerOptions.onTokenizeSuccess({ token: 'pm-1' }, handler());
      expect(p.failures).toHaveLength(1);
      fetch.mockClear();
      p.primerOptions.onTokenizeShouldStart({
        paymentMethodType: 'PAYMENT_CARD',
      });
      return fetch;
    };
    const keyOf = ([, request]: [string, RequestInit]) =>
      JSON.parse(String(request.body)).idempotency_key;

    test.each(['succeeded', 'action_required', 'failed'])(
      'a retry after a decline whose answers were lost ends with its own result: %s',
      async outcome => {
        const p = (current = await startCardPayment());
        const fetch = await decline(p);
        const answers: Record<string, Response> = {
          succeeded: respond({
            order_id: 'order-456',
            checkout_status: 'succeeded',
          }),
          action_required: respond({
            order_id: 'order-456',
            checkout_status: 'pending',
            action_required_token: '3ds-token',
          }),
          failed: respond({
            order_id: 'order-456',
            checkout_status: 'failed',
            failed_message_for_user: 'Second decline',
          }),
        };
        fetch.mockImplementation(async (url: string) => {
          if (!String(url).includes('create_payment')) return status('failed');
          if (createCalls(fetch).length <= 4)
            throw new TypeError('Failed to fetch');
          return answers[outcome];
        });
        const next = handler();
        const run = p.primerOptions.onTokenizeSuccess({ token: 'pm-2' }, next);
        await jest.advanceTimersByTimeAsync(4000);
        await run;
        expect(p.failures).toHaveLength(1);
        expect(p.isFormDisabled()).toBe(true);
        await jest.advanceTimersByTimeAsync(6000);
        expect(createCalls(fetch)).toHaveLength(5);
        expect(new Set(createCalls(fetch).map(keyOf)).size).toBe(1);
        if (outcome === 'succeeded') {
          expect(p.checkout.getStatus().orderId).toBe('order-456');
          expect(next.handleSuccess).toHaveBeenCalledTimes(1);
          expect(p.failures).toHaveLength(1);
        }
        if (outcome === 'action_required') {
          expect(next.continueWithNewClientToken).toHaveBeenCalledTimes(1);
          expect(p.isFormDisabled()).toBe(true);
          await jest.advanceTimersByTimeAsync(20000);
          expect(createCalls(fetch)).toHaveLength(5);
        }
        if (outcome === 'failed') {
          expect(p.failures).toHaveLength(2);
          expect(String(p.failures[1])).toContain('Second decline');
          expect(p.failures[1]).toMatchObject({ orderId: 'order-456' });
          expect(p.checkout.getStatus().orderId).toBe('order-123');
          expectReleased(p);
        }
      }
    );

    test('a lost create_payment answer stays within the payment limit and asks order status once, at the end', async () => {
      const p = (current = await startCardPayment());
      const fetch = await decline(p);
      fetch.mockImplementation(async (url: string) => {
        if (String(url).includes('order_status')) return status('failed');
        throw new TypeError('Failed to fetch');
      });
      const run = p.primerOptions.onTokenizeSuccess(
        { token: 'pm-2' },
        handler()
      );
      await jest.advanceTimersByTimeAsync(10000);
      await run;
      await expect(p.checkout.checkOrderStatus()).resolves.toBe('processing');
      expect(p.failures).toHaveLength(1);
      await jest.advanceTimersByTimeAsync(40000);
      expect(p.failures).toHaveLength(2);
      // The old order's decline is not this payment's answer.
      expect(String(p.failures[1])).toContain('Network request failed');
      expectReleased(p);
      expect(createCalls(fetch).length).toBeLessThan(10);
      expect(fetch.mock.calls).toHaveLength(createCalls(fetch).length + 1);
      expect(String(fetch.mock.calls.at(-1)[0])).toContain('order_status');
    });

    const refuse = (code: number) =>
      ({
        ok: false,
        status: code,
        json: async () => ({ status: 'error', error: [{ msg: 'refused' }] }),
      }) as Response;

    test('a resend started just before the deadline is not cut off by it', async () => {
      const p = (current = await startCardPayment());
      const fetch = await decline(p);
      const started = Date.now();
      let lastSentAt = 0;
      fetch.mockImplementation((url: string, request: RequestInit) => {
        if (!String(url).includes('create_payment'))
          return Promise.resolve(status('failed'));
        const sentAt = Date.now() - started;
        if (sentAt < 25000) return Promise.reject(new TypeError('Failed'));
        lastSentAt = sentAt;
        return new Promise((resolve, reject) => {
          request.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          );
          setTimeout(
            () =>
              resolve(
                respond({ order_id: 'order-456', checkout_status: 'succeeded' })
              ),
            12000
          );
        });
      });
      const next = handler();
      void p.primerOptions.onTokenizeSuccess({ token: 'pm-2' }, next);
      await jest.advanceTimersByTimeAsync(36000);
      expect(lastSentAt).toBeGreaterThan(0);
      expect(p.failures).toHaveLength(1);
      expect(p.isFormDisabled()).toBe(true);
      await jest.advanceTimersByTimeAsync(10000);
      expect(next.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.failures).toHaveLength(1);
      expect(p.checkout.getStatus().orderId).toBe('order-456');
    });

    test.each([
      ['succeeded', 0],
      ['processing', 1],
      ['failed', 1],
    ])(
      'resends answered with a 5xx end with the order status: %s',
      async (outcome, failures) => {
        const p = (current = await startCardPayment());
        const fetch = (global.fetch as jest.Mock).mockClear();
        fetch.mockImplementation(async (url: string) =>
          String(url).includes('create_payment') ? refuse(502) : status(outcome)
        );
        void p.primerOptions.onTokenizeSuccess({ token: 't' }, p.handler);
        await jest.advanceTimersByTimeAsync(60000);
        expect(p.failures).toHaveLength(failures);
        expect(p.handler.handleSuccess).toHaveBeenCalledTimes(1 - failures);
        expectReleased(p);
      }
    );

    test.each([
      ['succeeded', 0],
      ['failed', 1],
    ])(
      'a rate-limited resend stops resending and asks the order status: %s',
      async (outcome, failures) => {
        const p = (current = await startCardPayment());
        const fetch = (global.fetch as jest.Mock).mockClear();
        fetch.mockImplementation(async (url: string) => {
          if (!String(url).includes('create_payment')) return status(outcome);
          if (createCalls(fetch).length <= 3)
            throw new TypeError('Failed to fetch');
          return refuse(429);
        });
        void p.primerOptions.onTokenizeSuccess({ token: 't' }, p.handler);
        await jest.advanceTimersByTimeAsync(60000);
        expect(createCalls(fetch)).toHaveLength(4);
        expect(p.failures).toHaveLength(failures);
        expect(p.handler.handleSuccess).toHaveBeenCalledTimes(1 - failures);
        if (failures)
          expect(String(p.failures[0])).toContain('Network request failed');
        expectReleased(p);
      }
    );

    test('a resend cut short right before the deadline is asked for again', async () => {
      const p = (current = await startCardPayment());
      const fetch = await decline(p);
      let recoveryStart = 0;
      const sentAt: number[] = [];
      fetch.mockImplementation((url: string, request: RequestInit) => {
        if (!String(url).includes('create_payment'))
          return Promise.resolve(status('failed'));
        const now = Date.now();
        if (createCalls(fetch).length <= 3) {
          recoveryStart = now;
          return Promise.reject(new TypeError('Failed'));
        }
        sentAt.push(now - recoveryStart);
        // Answers shape the schedule so that a resend starts 17 seconds before the deadline.
        if (sentAt.length === 1)
          return new Promise((_, reject) => {
            setTimeout(() => reject(new TypeError('Failed')), 8000);
          });
        return new Promise((resolve, reject) => {
          request.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          );
          setTimeout(
            () =>
              resolve(
                respond({ order_id: 'order-456', checkout_status: 'succeeded' })
              ),
            18000
          );
        });
      });
      const next = handler();
      void p.primerOptions.onTokenizeSuccess({ token: 'pm-2' }, next);
      await jest.advanceTimersByTimeAsync(37000);
      expect(sentAt).toEqual([0, 13000, 33000]);
      expect(p.failures).toHaveLength(1);
      expect(p.isFormDisabled()).toBe(true);
      await jest.advanceTimersByTimeAsync(20000);
      expect(next.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.failures).toHaveLength(1);
      expect(p.checkout.getStatus().orderId).toBe('order-456');
    });

    test('a rate limit after a lost resend waits for the charge that resend may have started', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      let settled = false;
      fetch.mockImplementation(async (url: string) => {
        if (!String(url).includes('create_payment'))
          return status(settled ? 'succeeded' : 'processing');
        if (createCalls(fetch).length <= 4)
          throw new TypeError('Failed to fetch');
        return refuse(429);
      });
      void p.primerOptions.onTokenizeSuccess({ token: 't' }, p.handler);
      await jest.advanceTimersByTimeAsync(35000);
      expect(createCalls(fetch)).toHaveLength(5);
      expect(p.failures).toHaveLength(0);
      expect(p.isFormDisabled()).toBe(true);
      settled = true;
      await jest.advanceTimersByTimeAsync(6000);
      expect(p.handler.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.failures).toHaveLength(0);
    });

    test('a refused resend does not fail a payment that settles later', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      let settled = false;
      fetch.mockImplementation(async (url: string) => {
        if (!String(url).includes('create_payment'))
          return status(settled ? 'succeeded' : 'processing');
        if (createCalls(fetch).length <= 3)
          throw new TypeError('Failed to fetch');
        return refuse(400);
      });
      void p.primerOptions.onTokenizeSuccess({ token: 't' }, p.handler);
      await jest.advanceTimersByTimeAsync(20000);
      expect(createCalls(fetch)).toHaveLength(4);
      expect(p.failures).toHaveLength(0);
      expect(p.isFormDisabled()).toBe(true);
      expect(p.loader).not.toContain(false);
      settled = true;
      await jest.advanceTimersByTimeAsync(6000);
      expect(p.handler.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.failures).toHaveLength(0);
      expect(createCalls(fetch)).toHaveLength(4);
    });

    test('a refused resend of a payment that never settles fails with the refusal', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockImplementation(async (url: string) => {
        if (!String(url).includes('create_payment'))
          return status('processing');
        if (createCalls(fetch).length <= 3)
          throw new TypeError('Failed to fetch');
        return refuse(400);
      });
      void p.primerOptions.onTokenizeSuccess({ token: 't' }, p.handler);
      await jest.advanceTimersByTimeAsync(60000);
      expect(createCalls(fetch)).toHaveLength(4);
      expect(p.failures).toHaveLength(1);
      expect(String(p.failures[0])).toContain('refused');
      expect(p.handler.handleFailure).toHaveBeenCalledTimes(1);
      expectReleased(p);
    });

    test('a press refused after a 5xx is checked with Billing before it fails', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      let settled = false;
      fetch.mockImplementation(async (url: string) => {
        if (!String(url).includes('create_payment'))
          return status(settled ? 'succeeded' : 'processing');
        return refuse(createCalls(fetch).length === 1 ? 500 : 400);
      });
      void p.primerOptions.onTokenizeSuccess({ token: 't' }, p.handler);
      await jest.advanceTimersByTimeAsync(15000);
      expect(p.failures).toHaveLength(0);
      expect(p.isFormDisabled()).toBe(true);
      settled = true;
      await jest.advanceTimersByTimeAsync(6000);
      expect(p.handler.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.failures).toHaveLength(0);
    });

    test('a press refused from the first try fails without a check', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockImplementation(async () => refuse(400));
      void p.primerOptions.onTokenizeSuccess({ token: 't' }, p.handler);
      await jest.advanceTimersByTimeAsync(10000);
      expect(p.failures).toHaveLength(1);
      expect(fetch).toHaveBeenCalledTimes(3);
      expectReleased(p);
    });

    const busy = () =>
      ({
        ok: false,
        status: 409,
        json: async () => ({
          status: 'error',
          error: [{ msg: 'busy', code: 'idempotency_key_in_progress' }],
        }),
      }) as Response;

    test('a payment Billing is still working on at the deadline is not failed', async () => {
      const p = (current = await startCardPayment());
      const fetch = await decline(p);
      const started = Date.now();
      fetch.mockImplementation(async (url: string) => {
        if (!String(url).includes('create_payment')) return status('failed');
        // Billing holds a resend before it answers that the first request is still running.
        await new Promise(resolve => setTimeout(resolve, 10000));
        return Date.now() - started < 60000
          ? busy()
          : respond({ order_id: 'order-456', checkout_status: 'succeeded' });
      });
      const next = handler();
      void p.primerOptions.onTokenizeSuccess({ token: 'pm-2' }, next);
      await jest.advanceTimersByTimeAsync(62000);
      expect(p.failures).toHaveLength(1);
      expect(p.isFormDisabled()).toBe(true);
      await jest.advanceTimersByTimeAsync(60000);
      expect(next.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.failures).toHaveLength(1);
      expect(createCalls(fetch).length).toBeLessThan(10);
    });

    test('the last resend waits for a charge slower than the others may take', async () => {
      const p = (current = await startCardPayment());
      const fetch = await decline(p);
      const started = Date.now();
      fetch.mockImplementation((url: string, request: RequestInit) => {
        if (!String(url).includes('create_payment'))
          return Promise.resolve(status('failed'));
        if (Date.now() - started < 25000)
          return Promise.reject(new TypeError('Failed'));
        return new Promise((resolve, reject) => {
          request.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          );
          setTimeout(
            () =>
              resolve(
                respond({ order_id: 'order-456', checkout_status: 'succeeded' })
              ),
            40000
          );
        });
      });
      const next = handler();
      void p.primerOptions.onTokenizeSuccess({ token: 'pm-2' }, next);
      await jest.advanceTimersByTimeAsync(75000);
      expect(next.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.failures).toHaveLength(1);
    });

    test('a rate limit on the last try of a press does not hide the lost answers before it', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockImplementation(async (url: string) => {
        if (!String(url).includes('create_payment')) return status('succeeded');
        if (createCalls(fetch).length <= 2)
          throw new TypeError('Failed to fetch');
        return refuse(429);
      });
      void p.primerOptions.onTokenizeSuccess({ token: 't' }, p.handler);
      await jest.advanceTimersByTimeAsync(30000);
      expect(p.failures).toHaveLength(0);
      expect(p.handler.handleSuccess).toHaveBeenCalledTimes(1);
    });

    test('a press refused by the rate limit from the first try fails without a check', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockImplementation(async () => refuse(429));
      void p.primerOptions.onTokenizeSuccess({ token: 't' }, p.handler);
      await jest.advanceTimersByTimeAsync(10000);
      expect(p.failures).toHaveLength(1);
      expect(fetch).toHaveBeenCalledTimes(3);
      expectReleased(p);
    });

    test('a create_payment answer cut on the way is asked for again', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockImplementation(async () => {
        if (createCalls(fetch).length <= 3)
          return {
            ok: true,
            status: 200,
            json: () => Promise.reject(new SyntaxError('Unexpected end')),
          } as Response;
        return status('succeeded');
      });
      void p.primerOptions.onTokenizeSuccess({ token: 't' }, p.handler);
      await jest.advanceTimersByTimeAsync(10000);
      expect(createCalls(fetch)).toHaveLength(4);
      expect(p.handler.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.failures).toHaveLength(0);
    });

    const locked = () =>
      ({
        ok: false,
        status: 409,
        json: async () => ({
          status: 'error',
          error: [{ msg: 'busy', code: 'lock_busy' }],
        }),
      }) as Response;
    const resumeCalls = (fetch: jest.Mock) =>
      fetch.mock.calls.filter(([url]) =>
        String(url).includes('resume_payment')
      );

    test('a resume that finds the payment locked is sent again', async () => {
      const p = (current = await reach3ds());
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockImplementation(async (url: string) => {
        if (!String(url).includes('resume_payment'))
          return status('processing');
        return resumeCalls(fetch).length < 3 ? locked() : status('succeeded');
      });
      const next = handler();
      void p.primerOptions.onResumeSuccess({ resumeToken: 'r' }, next);
      await jest.advanceTimersByTimeAsync(10000);
      expect(resumeCalls(fetch)).toHaveLength(3);
      expect(next.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.failures).toHaveLength(0);
      expectReleased(p);
    });

    test('a resume that stays locked is settled by the order status', async () => {
      const p = (current = await reach3ds());
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockImplementation(async (url: string) =>
        String(url).includes('resume_payment') ? locked() : status('succeeded')
      );
      const next = handler();
      void p.primerOptions.onResumeSuccess({ resumeToken: 'r' }, next);
      await jest.advanceTimersByTimeAsync(10000);
      expect(resumeCalls(fetch)).toHaveLength(4);
      expect(next.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.failures).toHaveLength(0);
    });

    test('a checkout destroyed while its resume waits for the lock sends nothing more', async () => {
      const p = await reach3ds();
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockImplementation(async () => locked());
      void p.primerOptions.onResumeSuccess({ resumeToken: 'r' }, handler());
      await jest.advanceTimersByTimeAsync(0);
      await p.checkout.destroy();
      await jest.advanceTimersByTimeAsync(30000);
      expect(resumeCalls(fetch)).toHaveLength(1);
      expect(p.failures).toHaveLength(0);
    });

    test('3DS that breaks after Billing has settled the payment does not block closing the next one', async () => {
      const p = (current = await reach3ds());
      const fetch = global.fetch as jest.Mock;
      fetch.mockImplementation(async () => status('failed'));
      await jest.advanceTimersByTimeAsync(30000);
      expect(p.failures).toHaveLength(1);
      rejectUnhandled({ code: 'THREE_DS_AUTH_FAILED' });
      p.primerOptions.onTokenizeShouldStart({
        paymentMethodType: 'PAYMENT_CARD',
      });
      fetch.mockResolvedValueOnce(actionRequired('second-3ds'));
      await p.primerOptions.onTokenizeSuccess({ token: 'pm-2' }, handler());
      p.primerOptions.onResumeError({
        code: 'RESUME_ERROR',
        message: "Can't fetch resume key",
        stack: 'PROCESSOR_3DS',
      });
      expect(p.failures).toHaveLength(1);
      expectReleased(p);
    });

    test('a connection lost after Billing said the payment is in progress does not fail it', async () => {
      const p = (current = await startCardPayment());
      const fetch = await decline(p);
      const started = Date.now();
      let isLost = false;
      fetch.mockImplementation(async (url: string) => {
        if (!String(url).includes('create_payment')) return status('failed');
        await new Promise(resolve => setTimeout(resolve, 10000));
        if (Date.now() - started < 65000) return busy();
        if (!isLost) {
          isLost = true;
          throw new TypeError('Failed to fetch');
        }
        return respond({ order_id: 'order-456', checkout_status: 'succeeded' });
      });
      const next = handler();
      void p.primerOptions.onTokenizeSuccess({ token: 'pm-2' }, next);
      await jest.advanceTimersByTimeAsync(120000);
      expect(isLost).toBe(true);
      expect(next.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.failures).toHaveLength(1);
    });

    test.each(['resumed', 'closed', 'failed'])(
      'after a broken 3DS the 3DS of the next payment can be %s',
      async end => {
        const p = (current = await reach3ds());
        const fetch = global.fetch as jest.Mock;
        fetch.mockImplementation(async () => status('processing'));
        rejectUnhandled({ code: 'THREE_DS_AUTH_FAILED' });
        await jest.advanceTimersByTimeAsync(31000);
        expect(p.failures).toHaveLength(1);
        const next = handler();
        p.primerOptions.onTokenizeShouldStart({
          paymentMethodType: 'PAYMENT_CARD',
        });
        fetch.mockResolvedValueOnce(actionRequired('second-3ds'));
        await p.primerOptions.onTokenizeSuccess({ token: 'pm-2' }, next);
        expect(next.continueWithNewClientToken).toHaveBeenCalledTimes(1);
        fetch.mockImplementation(async () => status('succeeded'));
        const answer = handler();
        if (end === 'resumed') {
          await p.primerOptions.onResumeSuccess({ resumeToken: 'r2' }, answer);
          expect(answer.handleSuccess).toHaveBeenCalledTimes(1);
        } else {
          p.primerOptions.onResumeError({
            code: 'RESUME_ERROR',
            message: end === 'closed' ? "Can't fetch resume key" : 'Cannot',
            stack: 'PROCESSOR_3DS',
          });
          expect(p.failures).toHaveLength(end === 'closed' ? 1 : 2);
        }
        expectReleased(p);
      }
    );

    test.each([10000, 60000, 200000])(
      '3DS that breaks %i ms after the watchdog opens the form again',
      async delay => {
        const p = (current = await reach3ds());
        (global.fetch as jest.Mock).mockImplementation(async () =>
          status('processing')
        );
        await jest.advanceTimersByTimeAsync(30000 + delay);
        expect(p.failures).toHaveLength(0);
        rejectUnhandled({ code: 'THREE_DS_AUTH_FAILED' });
        await jest.advanceTimersByTimeAsync(31000);
        expect(p.failures).toHaveLength(1);
        expectReleased(p);
      }
    );

    test('a late 3DS rejection of a settled payment does not break the next one', async () => {
      const settled = await reach3ds();
      const fetch = global.fetch as jest.Mock;
      fetch.mockImplementation(async () => status('failed'));
      // Billing settles the payment while its overlay stays open.
      await jest.advanceTimersByTimeAsync(30000);
      expect(settled.failures).toHaveLength(1);
      const p = (current = await startCardPayment({
        order: 'order-789',
        token: 'other-token',
        user: 'user-2',
      }));
      fetch.mockResolvedValueOnce(
        respond({
          order_id: 'order-789',
          checkout_status: 'pending',
          action_required_token: 'other-3ds',
        })
      );
      await p.primerOptions.onTokenizeSuccess({ token: 't2' }, p.handler);
      fetch.mockImplementation(async () =>
        respond({ order_id: 'order-789', checkout_status: 'processing' })
      );
      rejectUnhandled({ code: 'THREE_DS_AUTH_FAILED' });
      await jest.advanceTimersByTimeAsync(60000);
      expect(p.failures).toHaveLength(0);
      expect(p.isFormDisabled()).toBe(true);
      await settled.checkout.destroy();
    });

    test('a 3DS rejection does not break a card payment while a Primer Checkout pays', async () => {
      const p = (current = await reach3ds());
      const other = await startCardPayment({
        order: 'order-789',
        token: 'other-token',
        user: 'user-2',
      });
      const hooks = (
        other.checkout as unknown as {
          primerCheckoutHooks: () => {
            beforePayment: (method: string) => Promise<void>;
          };
        }
      ).primerCheckoutHooks();
      await hooks.beforePayment('PAYPAL');
      (global.fetch as jest.Mock).mockImplementation(async () =>
        status('processing')
      );
      rejectUnhandled({ code: 'THREE_DS_AUTH_FAILED' });
      await jest.advanceTimersByTimeAsync(60000);
      expect(p.failures).toHaveLength(0);
      expect(p.isFormDisabled()).toBe(true);
      const answer = handler();
      (global.fetch as jest.Mock).mockImplementation(async () =>
        status('succeeded')
      );
      await p.primerOptions.onResumeSuccess({ resumeToken: 'r' }, answer);
      expect(answer.handleSuccess).toHaveBeenCalledTimes(1);
      await other.checkout.destroy();
    });

    test('a retry Billing is still charging is not reported as failed', async () => {
      const p = (current = await startCardPayment());
      const fetch = await decline(p);
      fetch.mockImplementation(async () => {
        if (createCalls(fetch).length <= 4)
          return {
            ok: false,
            status: 409,
            json: async () => ({
              status: 'error',
              error: [{ msg: 'busy', code: 'idempotency_key_in_progress' }],
            }),
          } as Response;
        return respond({ order_id: 'order-456', checkout_status: 'succeeded' });
      });
      const next = handler();
      const run = p.primerOptions.onTokenizeSuccess({ token: 'pm-2' }, next);
      await jest.advanceTimersByTimeAsync(10000);
      await run;
      expect(p.failures).toHaveLength(1);
      expect(next.handleSuccess).toHaveBeenCalledTimes(1);
    });

    const FAILED_3DS = { code: 'THREE_DS_AUTH_FAILED' };

    test('a payment whose 3DS broke in Primer opens the form again when Billing never settles it', async () => {
      const p = (current = await reach3ds());
      (global.fetch as jest.Mock).mockImplementation(async () =>
        status('processing')
      );
      rejectUnhandled(FAILED_3DS);
      await jest.advanceTimersByTimeAsync(20000);
      expect(p.failures).toHaveLength(0);
      expect(p.isFormDisabled()).toBe(true);
      await jest.advanceTimersByTimeAsync(11000);
      expect(p.failures).toHaveLength(1);
      expectReleased(p);
    });

    test('a lost resume answer keeps the form locked: Billing may still settle it', async () => {
      const p = (current = await reach3ds());
      (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
        if (String(url).includes('resume_payment'))
          throw new TypeError('Failed to fetch');
        return status('processing');
      });
      await p.primerOptions.onResumeSuccess({ resumeToken: 'r' }, handler());
      await jest.advanceTimersByTimeAsync(60000);
      expect(p.failures).toHaveLength(0);
      expect(p.isFormDisabled()).toBe(true);
      (global.fetch as jest.Mock).mockImplementation(async () =>
        status('succeeded')
      );
      await jest.advanceTimersByTimeAsync(10000);
      expect(p.failures).toHaveLength(0);
      expect(p.checkout.getStatus().state).toBe('ready');
    });

    test('silent 3DS stays locked: the shopper may still be at the bank', async () => {
      const p = (current = await reach3ds());
      (global.fetch as jest.Mock).mockImplementation(async () =>
        status('processing')
      );
      await jest.advanceTimersByTimeAsync(240000);
      expect(p.failures).toHaveLength(0);
      expect(p.isFormDisabled()).toBe(true);
    });

    test('a 3DS rejection releases nothing while two payments wait for 3DS', async () => {
      const first = await reach3ds();
      const second = (current = await startCardPayment({
        order: 'order-789',
        token: 'other-token',
        user: 'user-2',
      }));
      const fetch = global.fetch as jest.Mock;
      fetch.mockResolvedValueOnce(
        respond({
          order_id: 'order-789',
          checkout_status: 'pending',
          action_required_token: 'other-3ds',
        })
      );
      await second.primerOptions.onTokenizeSuccess(
        { token: 't2' },
        second.handler
      );
      fetch.mockImplementation(async (_url: string, request: RequestInit) =>
        respond({
          order_id: JSON.parse(String(request.body)).order_id,
          checkout_status: 'processing',
        })
      );
      rejectUnhandled(FAILED_3DS);
      await jest.advanceTimersByTimeAsync(60000);
      expect(first.failures).toHaveLength(0);
      expect(second.failures).toHaveLength(0);
      expect(first.isFormDisabled()).toBe(true);
      expect(second.isFormDisabled()).toBe(true);
      await first.checkout.destroy();
    });

    test('a definite create_payment rejection still fails right away', async () => {
      const p = (current = await startCardPayment());
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch.mockResolvedValue({
        ok: false,
        status: 400,
        json: () =>
          Promise.resolve({
            status: 'error',
            error: [{ msg: 'Bad request', code: 'bad_request' }],
          }),
      } as Response);
      const run = p.primerOptions.onTokenizeSuccess({ token: 'pm' }, p.handler);
      await jest.advanceTimersByTimeAsync(10000);
      await run;
      expect(p.failures).toHaveLength(1);
      expectReleased(p);
      expect(
        fetch.mock.calls.filter(([url]) => String(url).includes('order_status'))
      ).toHaveLength(0);
    });

    test('a definite resume_payment decline still fails right away', async () => {
      const p = (current = await reach3ds());
      (global.fetch as jest.Mock).mockResolvedValue(status('failed'));
      const resumeHandler = handler();
      await p.primerOptions.onResumeSuccess?.(
        { resumeToken: 'r' },
        resumeHandler
      );
      expect(p.failures).toHaveLength(1);
      expect(resumeHandler.handleFailure).toHaveBeenCalledTimes(1);
      expect(p.isFormDisabled()).toBe(false);
    });

    test.each(['failed', 'cancelled', 'succeeded'])(
      'processing exhausts 15 reads; manual checks share a read and settle %s',
      async outcome => {
        const p = (current = await startCardPayment());
        const pending = jest.fn();
        p.checkout.on('purchase-pending', pending);
        const fetch = (global.fetch as jest.Mock).mockClear();
        fetch.mockResolvedValue(status('processing'));
        p.onSubmit(true);
        await p.primerOptions.onTokenizeSuccess({ token: 'pm' }, p.handler);
        p.onSubmit(false);
        p.onSubmit(false);
        expect(fetch).toHaveBeenCalledTimes(2);
        await jest.advanceTimersByTimeAsync(27999);
        expect(fetch).toHaveBeenCalledTimes(15);
        expect(p.loader).not.toContain(false);
        await jest.advanceTimersByTimeAsync(1);
        expect(pending).toHaveBeenCalledWith({ orderId: 'order-123' });
        expect(p.loader.filter(v => !v)).toHaveLength(1);
        expect(p.isFormDisabled()).toBe(true);
        await jest.advanceTimersByTimeAsync(900000);
        expect(fetch).toHaveBeenCalledTimes(16);
        p.primerOptions.onCheckoutFail(new Error('pending'));
        p.primerOptions.onTokenizeError(new Error('pending'));
        for (const response of [
          ...['failed', 'cancelled', 'succeeded'].map(checkout_status => ({
            ok: true,
            json: async () => ({
              status: 'success',
              error: { code: 'offline' },
              data: { order_id: 'order-123', checkout_status },
            }),
          })),
          status('pending'),
          status('unexpected'),
          respond({}),
          respond({ order_id: 'other', checkout_status: 'failed' }),
          actionRequired(),
          { ok: true, json: async () => ({ status: 'error' }) },
        ]) {
          fetch.mockResolvedValueOnce(response);
          await expect(p.checkout.checkOrderStatus()).resolves.toBe(
            'processing'
          );
        }
        fetch.mockRejectedValueOnce(new Error('offline'));
        await expect(p.checkout.checkOrderStatus()).resolves.toBe('processing');
        fetch.mockReturnValueOnce(new Promise(() => {}));
        const hung = p.checkout.checkOrderStatus();
        await jest.advanceTimersByTimeAsync(5000);
        await expect(hung).resolves.toBe('processing');
        expect(p.failures).toEqual([]);
        expect(p.isFormDisabled()).toBe(true);
        expect(pending).toHaveBeenCalledTimes(1);
        const before = fetch.mock.calls.length;
        fetch.mockResolvedValueOnce(
          respond({
            order_id: 'order-123',
            checkout_status: outcome,
            decline_code: 'DECLINE',
            decline_code_source: 'primer',
            failed_message_for_user: 'Not approved',
          })
        );
        const result = outcome === 'succeeded' ? 'succeeded' : 'failed';
        await expect(
          Promise.all([
            p.checkout.checkOrderStatus(),
            p.checkout.checkOrderStatus(),
          ])
        ).resolves.toEqual([result, result]);
        expect(fetch).toHaveBeenCalledTimes(before + 1);
        for (const [url, options] of fetch.mock.calls.slice(1)) {
          expect(url).toContain('order_status');
          expect(JSON.parse(options.body)).toEqual({ order_id: 'order-123' });
        }
        expect(p.handler.handleSuccess).toHaveBeenCalledTimes(
          result === 'succeeded' ? 1 : 0
        );
        expect(p.handler.handleFailure).toHaveBeenCalledTimes(
          result === 'failed' ? 1 : 0
        );
        if (outcome === 'failed')
          expect(p.failures[0]).toMatchObject({
            message: 'Not approved',
            declineCode: 'DECLINE',
            declineCodeSource: 'primer',
            orderId: 'order-123',
          });
        if (outcome === 'cancelled')
          expect(p.failures[0]).toMatchObject({
            message: 'Payment was cancelled by user',
          });
        await expect(p.checkout.checkOrderStatus()).rejects.toThrow();
        p.primerOptions.onCheckoutFail(new Error('duplicate'));
        p.primerOptions.onTokenizeError(new Error('duplicate'));
        expect(p.failures).toHaveLength(result === 'failed' ? 1 : 0);
        expectReleased(p);
        expect(jest.getTimerCount()).toBe(0);
      }
    );

    test('a silent challenge hits the deadline; late resume supersedes a manual read', async () => {
      const p = (current = await reach3ds());
      const pending = jest.fn();
      p.checkout.on('purchase-pending', pending);
      const fetch = (global.fetch as jest.Mock)
        .mockClear()
        .mockImplementation(() => new Promise(() => {}));
      await jest.advanceTimersByTimeAsync(29999);
      expect(fetch).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(30000);
      expect(fetch).toHaveBeenCalledTimes(5);
      expect(p.loader).not.toContain(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(pending).toHaveBeenCalledTimes(1);
      expect(p.loader.at(-1)).toBe(false);
      let answer: (r: Response) => void;
      fetch.mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
      const check = p.checkout.checkOrderStatus();
      const next = handler();
      fetch
        .mockResolvedValueOnce(status('processing'))
        .mockResolvedValueOnce(status('succeeded'));
      await p.primerOptions.onResumeSuccess({ resumeToken: 'late' }, next);
      await expect(check).resolves.toBe('processing');
      answer(status('failed'));
      await jest.advanceTimersByTimeAsync(0);
      expect(p.failures).toEqual([]);
      expect(p.handler.handleSuccess).not.toHaveBeenCalled();
      expect(next.handleSuccess).toHaveBeenCalledTimes(1);
      expect(p.loader).toEqual([true, false, true, false]);
      expectReleased(p);
    });

    test('synchronous resume opens action B; replaying A cannot claim B', async () => {
      const p = (current = await startCardPayment());
      const next = handler();
      const resume = () =>
        p.primerOptions.onResumeSuccess({ resumeToken: 'A' }, next);
      p.handler.continueWithNewClientToken.mockImplementation(resume);
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch
        .mockResolvedValueOnce(actionRequired())
        .mockResolvedValueOnce(actionRequired())
        .mockResolvedValueOnce(status('succeeded'));
      const success = jest.fn();
      p.checkout.on('success', success);
      await p.primerOptions.onTokenizeSuccess({ token: 't' }, p.handler);
      await jest.advanceTimersByTimeAsync(0);
      expect(next.continueWithNewClientToken).toHaveBeenCalledTimes(1);
      await resume();
      expect(fetch).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(30000);
      expect(success).toHaveBeenCalledTimes(1);
      expect(next.handleSuccess).not.toHaveBeenCalled();
      p.primerOptions.onResumeError(new Error('late'));
      expect(p.failures).toEqual([]);
      expectReleased(p);
    });

    test('unseen A callbacks cannot claim retry B; Billing settles B', async () => {
      const p = (current = await reach3ds());
      const a = { ...p.primerOptions };
      const close = {
        code: 'RESUME_ERROR',
        stack: 'PROCESSOR_3DS',
        message: 'fetch resume key',
      };
      p.primerOptions.onResumeError(close);
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch
        .mockResolvedValueOnce(actionRequired())
        .mockResolvedValueOnce(status('succeeded'));
      p.primerOptions.onTokenizeShouldStart({
        paymentMethodType: 'PAYMENT_CARD',
      });
      await p.primerOptions.onTokenizeSuccess({ token: 'B' }, handler());
      await a.onResumeSuccess({ resumeToken: 'unseen-A' }, handler());
      a.onResumeError({ ...close });
      a.onResumeError(new Error('A'));
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(p.failures).toEqual([]);
      expect(p.checkout.getStatus().state).toBe('action_required');
      expect(p.isFormDisabled()).toBe(true);
      await jest.advanceTimersByTimeAsync(30000);
      expect(fetch.mock.calls[1][0]).toContain('order_status');
      expectReleased(p);
    });

    test.each(['retry', 'chain'])(
      '%s: fixed v2 callbacks dispatch asynchronous B results',
      async path => {
        for (const outcome of ['resume', 'close', 'error']) {
          (PrimerWrapper as unknown as jest.Mock).mockClear();
          const p = (current = await startCardPayment());
          const wrapper = new (jest.requireActual(
            '../src/primer-wrapper'
          ).default)();
          wrapper.createHeadlessCheckout = jest.fn();
          await wrapper.initializeHeadlessCheckout('client', p.primerOptions);
          // MANUAL copies these once before any continuation, not once per action.
          const sdk = { ...wrapper.createHeadlessCheckout.mock.calls[0][1] };
          const close = {
            code: 'RESUME_ERROR',
            stack: 'PROCESSOR_3DS',
            message: 'fetch resume key',
          };
          const fetch = (global.fetch as jest.Mock).mockClear();
          const token = `x.${btoa(JSON.stringify({ paymentId: 'B' }))}.x`;
          fetch
            .mockResolvedValueOnce(actionRequired())
            .mockResolvedValueOnce(actionRequired(token));
          await sdk.onTokenizeSuccess({ token: 'A' }, p.handler);
          const a = { ...p.primerOptions };
          if (path === 'retry') {
            sdk.onResumeError(close);
            const tap = { paymentMethodType: 'APPLE_PAY' };
            expect(sdk.onTokenizeShouldStart(tap)).toBe(true);
            sdk.onTokenizeStart();
            sdk.onCheckoutFail(new Error('late A'), {}, undefined);
            sdk.onTokenizeError(new Error('late A'));
            expect(sdk.onTokenizeShouldStart(tap)).toBe(false);
            await sdk.onTokenizeSuccess({ token: 'B' }, handler());
          } else {
            await sdk.onResumeSuccess({ resumeToken: 'A' }, handler());
          }
          await a.onResumeSuccess({ resumeToken: 'stale' }, handler());
          a.onResumeError({ ...close });
          await sdk.onResumeSuccess(
            { resumeToken: 'unseen', paymentId: 'A' },
            handler()
          );
          if (path === 'retry') sdk.onResumeError(close);
          else await sdk.onResumeSuccess({ resumeToken: 'A' }, handler());
          expect(fetch).toHaveBeenCalledTimes(2);
          expect(p.failures).toEqual([]);
          expect(p.checkout.getStatus().state).toBe('action_required');
          fetch.mockResolvedValue(status('processing'));
          await jest.advanceTimersByTimeAsync(
            outcome === 'resume' ? 60000 : outcome === 'close' ? 30000 : 1
          );
          if (outcome === 'resume') {
            const next = handler();
            fetch.mockResolvedValueOnce(status('succeeded'));
            await sdk.onResumeSuccess({ resumeToken: 'B' }, next);
            await sdk.onResumeSuccess({ resumeToken: 'B' }, handler());
            expect(next.handleSuccess).toHaveBeenCalledTimes(1);
            expect(
              fetch.mock.calls.filter(
                ([, req]) => JSON.parse(req.body).resume_token === 'B'
              )
            ).toHaveLength(1);
          } else {
            sdk.onResumeError(
              outcome === 'close' ? { ...close } : new Error('B')
            );
          }
          expect(p.failures).toHaveLength(outcome === 'error' ? 1 : 0);
          expectReleased(p);
          await p.checkout.destroy();
        }
      }
    );

    test('fixed dispatch cannot assign an unresolved old overlay to a new payment', async () => {
      const p = (current = await startCardPayment());
      const wrapper = new (jest.requireActual(
        '../src/primer-wrapper'
      ).default)();
      wrapper.createHeadlessCheckout = jest.fn();
      await wrapper.initializeHeadlessCheckout('client', p.primerOptions);
      const sdk = { ...wrapper.createHeadlessCheckout.mock.calls[0][1] };
      const token = (paymentId: string) =>
        `x.${btoa(JSON.stringify({ paymentId }))}.x`;
      const fetch = (global.fetch as jest.Mock).mockClear();
      fetch
        .mockResolvedValueOnce(actionRequired(token('A')))
        .mockResolvedValueOnce(status('succeeded'))
        .mockResolvedValueOnce(actionRequired(token('B')))
        .mockResolvedValueOnce(status('succeeded'));
      await sdk.onTokenizeSuccess({ token: 'A' }, p.handler);
      await jest.advanceTimersByTimeAsync(30000);
      expectReleased(p);
      sdk.onTokenizeShouldStart({ paymentMethodType: 'PAYMENT_CARD' });
      await sdk.onTokenizeSuccess({ token: 'B' }, handler());
      sdk.onResumeError(new Error('unattributed'));
      await sdk.onResumeSuccess({ resumeToken: 'unattributed' }, handler());
      await sdk.onResumeSuccess(
        { resumeToken: 'old', paymentId: 'A' },
        handler()
      );
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(p.failures).toEqual([]);
      const next = handler();
      await sdk.onResumeSuccess(
        { resumeToken: 'current', paymentId: 'B' },
        next
      );
      expect(next.handleSuccess).toHaveBeenCalledTimes(1);
      expectReleased(p);
    });

    test('deferred Primer submit A cannot release retry B after close', async () => {
      const p = (current = await startCardPayment());
      const wrapper = new (jest.requireActual(
        '../src/primer-wrapper'
      ).default)();
      const input = { render: jest.fn(), addEventListener: jest.fn() };
      const releases: (() => void)[] = [];
      wrapper.currentHeadless = Promise.resolve({
        createPaymentMethodManager: async () => ({
          createHostedInputs: () => ({
            cardNumberInput: input,
            expiryInput: input,
            cvvInput: input,
          }),
          validate: async () => ({ valid: true, validationErrors: [] }),
          submit: () => new Promise<void>(resolve => releases.push(resolve)),
          removeHostedInputs: jest.fn(),
        }),
      });
      const node = () => document.createElement('div');
      const method = await wrapper.initMethod('PAYMENT_CARD', node(), {
        cardElements: {
          cardNumber: node(),
          expiryDate: node(),
          cvv: node(),
          button: document.createElement('button'),
        },
        onSubmit: p.onSubmit,
        onInputChange: jest.fn(),
        onMethodRender: jest.fn(),
        onMethodRenderError: jest.fn(),
        isPostalCodeRequired: () => false,
        texts: jest.requireActual('../src/texts').DEFAULT_TEXTS,
      });
      const first = method.submit();
      await jest.advanceTimersByTimeAsync(0);
      (global.fetch as jest.Mock).mockResolvedValueOnce(actionRequired());
      await p.primerOptions.onTokenizeSuccess({ token: 'A' }, p.handler);
      p.primerOptions.onResumeError({
        code: 'RESUME_ERROR',
        stack: 'PROCESSOR_3DS',
        message: 'fetch resume key',
      });
      expectReleased(p);
      const second = method.submit();
      await jest.advanceTimersByTimeAsync(0);
      expect(releases).toHaveLength(2);
      releases[0]();
      await first;
      expect(p.loader.at(-1)).toBe(true);
      expect(p.isFormDisabled()).toBe(true);
      expect(p.checkout.getStatus().state).toBe('processing');
      releases[1]();
      await second;
      expectReleased(p);
    });

    test('close wins an in-flight poll quietly and allows retry', async () => {
      const p = (current = await reach3ds());
      (global.fetch as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
      await jest.advanceTimersByTimeAsync(30000);
      const close = {
        code: 'RESUME_ERROR',
        stack: 'PROCESSOR_3DS',
        message: 'fetch resume key',
      };
      p.primerOptions.onResumeError(close);
      p.primerOptions.onResumeError(close);
      expectReleased(p);
      expect(jest.getTimerCount()).toBe(0);
      expect(p.failures).toEqual([]);
      expect(
        p.primerOptions.onTokenizeShouldStart({
          paymentMethodType: 'PAYMENT_CARD',
        })
      ).toBe(true);
    });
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
      expect(payment.failures).toHaveLength(0);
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
