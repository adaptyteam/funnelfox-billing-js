/**
 * @jest-environment jsdom
 */

import { Billing, configure, createCheckout } from '../src';
import { PaymentMethod } from '../src/enums';
import PrimerCheckoutWrapper from '../src/primer-checkout-wrapper';
import { PaymentMethodUnavailableError } from '../src/errors';
import * as errorImage from '../src/utils/error-image';
import { loadAirwallexDeviceFingerprint } from '../src/utils/airwallex-loader';
import type { InitializedPaymentMethod, PaymentFailure } from '../src/types';

jest.mock('@stripe/stripe-js/pure', () => ({
  loadStripe: async () => ({
    createRadarSession: async () => ({ radarSession: { id: 'radar-A' } }),
  }),
}));
jest.mock('../src/utils/airwallex-loader', () => ({
  loadAirwallexDeviceFingerprint: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/skins/card/template.html', () => ({
  __esModule: true,
  default: jest
    .requireActual('fs')
    .readFileSync(
      jest
        .requireActual('path')
        .join(__dirname, '../src/skins/card/template.html'),
      'utf8'
    ),
}));

jest.mock('../src/constants', () => {
  const actual = jest.requireActual('../src/constants');
  return {
    ...actual,
    DEFAULTS: { ...actual.DEFAULTS, RETRY_BASE_DELAY: 1 },
    ORDER_STATUS_POLL_INTERVAL_MS: 1,
    ORDER_STATUS_POLL_ATTEMPTS: 3,
    PENDING_ORDER_POLL_INTERVAL_MS: 1,
    PENDING_ORDER_POLL_ATTEMPTS: 5,
    REDIRECT_CLOSED_POLL_INTERVAL_MS: 1,
  };
});

jest.mock('../src/utils/primer-loader', () => ({
  loadPrimerSDK: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/utils/primer-checkout-loader', () => ({
  loadPrimerCheckout: jest.fn().mockResolvedValue(undefined),
}));

const mockSkin = {
  onSuccess: jest.fn(),
  onPurchaseFailure: jest.fn(),
  onLoaderChange: jest.fn(),
};

jest.mock('../src/skins/default', () => ({
  __esModule: true,
  default: jest.fn(async () => {
    const element = () => document.createElement('div');
    return {
      ...mockSkin,
      onError: jest.fn(),
      onStatusChange: jest.fn(),
      onDestroy: jest.fn(),
      onInputError: jest.fn(),
      onStartPurchase: jest.fn(),
      onPurchaseCompleted: jest.fn(),
      onMethodsAvailable: jest.fn(),
      getCheckoutOptions: () => ({
        cardElements: {
          cardNumber: element(),
          expiryDate: element(),
          cvv: element(),
          button: element(),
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

type Reply = { status: number; body: unknown };

const replies: Record<string, Reply> = {};
const requests: { endpoint: string; body: Record<string, unknown> }[] = [];

function reply(endpoint: string, body: unknown, status = 200) {
  replies[endpoint] = { status, body };
}

function paymentData(data: Record<string, unknown>) {
  return {
    status: 'success',
    data: {
      action_required_token: '',
      failed_message_for_user: '',
      order_id: 'order-1',
      ...data,
    },
  };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const rendered: { destroy?: () => void }[] = [];
let tokens = 0;

function lastCheckout() {
  const all = document.querySelectorAll('primer-checkout');
  return all[all.length - 1] as HTMLElement;
}

/** Primer Checkout dispatches its lifecycle events on the `<primer-checkout>` element. */
function dispatch(
  type: string,
  detail?: unknown,
  cancelable = false,
  target: EventTarget = lastCheckout()
) {
  const event = new CustomEvent(type, { detail, cancelable, bubbles: true });
  target.dispatchEvent(event);
  return event;
}

const primerApi = { refreshSession: jest.fn(), setCardholderName: jest.fn() };

async function renderMethod(
  options: {
    onPaymentSuccess?: jest.Mock;
    onPaymentPending?: jest.Mock;
    onPaymentFail?: jest.Mock;
    onPaymentCancel?: jest.Mock;
    onLoaderChange?: jest.Mock;
    onRenderError?: jest.Mock;
    onPaymentStarted?: () => void;
    card?: { cardholderName?: { required: boolean } };
    externalId?: string;
    returnUrl?: string;
    meta?: Record<string, string>;
  } = {},
  method: PaymentMethod = PaymentMethod.PAYMENT_CARD,
  primerMethods = [{ type: 'PAYMENT_CARD' }, { type: 'GOOGLE_PAY' }]
) {
  const node = document.createElement('div');
  document.body.appendChild(node);
  const checkoutsBefore = document.querySelectorAll('primer-checkout').length;
  const { externalId, ...callbacks } = options;
  const rendering = Billing.initMethod(method, node, {
    orgId: 'org',
    baseUrl: 'https://billing.test',
    priceId: 'price-1',
    externalId: externalId || `user-${Math.random()}`,
    ...callbacks,
  });
  let settled = false;
  rendering.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    }
  );
  // A new session gets its own checkout element; Primer then reports ready and its methods on it. A cached
  // session reuses its checkout, which is ready already.
  while (
    document.querySelectorAll('primer-checkout').length === checkoutsBefore &&
    !settled
  ) {
    await flush();
  }
  if (document.querySelectorAll('primer-checkout').length > checkoutsBefore) {
    dispatch('primer:ready', primerApi);
    dispatch('primer:methods-update', primerMethods);
  }
  const methodInterface = await rendering;
  rendered.push(methodInterface);
  return { node, method: methodInterface, checkout: lastCheckout() };
}

const renderCard = (options: Parameters<typeof renderMethod>[0] = {}) =>
  renderMethod(options);

async function beginPayment(
  target: EventTarget = lastCheckout(),
  paymentMethodType = 'PAYMENT_CARD'
) {
  const continuePaymentCreation = jest.fn();
  const abortPaymentCreation = jest.fn();
  const start = dispatch(
    'primer:payment-start',
    {
      paymentMethodType,
      continuePaymentCreation,
      abortPaymentCreation,
    },
    true,
    target
  );
  while (
    !continuePaymentCreation.mock.calls.length &&
    !abortPaymentCreation.mock.calls.length
  ) {
    await flush();
  }
  return { start, continuePaymentCreation, abortPaymentCreation };
}

async function requestApproval(target: EventTarget = lastCheckout()) {
  const continueFlow = jest.fn().mockResolvedValue(undefined);
  dispatch(
    'primer:payment-approval-required',
    { paymentAttemptId: 'att-1', continueFlow },
    false,
    target
  );
  while (!continueFlow.mock.calls.length) {
    await flush();
  }
  return continueFlow;
}

/** What Primer Checkout does after the customer submits: payment start, then the approval request. */
async function pay(
  target: EventTarget = lastCheckout(),
  paymentMethodType = 'PAYMENT_CARD'
) {
  const started = await beginPayment(target, paymentMethodType);
  const continueFlow = await requestApproval(target);
  return { ...started, continueFlow };
}

async function until(check: () => boolean) {
  while (!check()) {
    await flush();
  }
}

afterEach(async () => {
  for (const method of rendered.splice(0)) {
    await method.destroy?.();
  }
});

beforeEach(() => {
  primerApi.setCardholderName.mockReset();
  document.body.innerHTML = '';
  requests.length = 0;
  for (const key of Object.keys(replies)) {
    delete replies[key];
  }
  reply('/v1/checkout/create_client_session', {
    status: 'success',
    data: { order_id: 'order-1', primer_sdk: 'checkout' },
  });
  reply(
    '/v1/checkout/approve_payment',
    paymentData({ checkout_status: 'processing' })
  );
  reply(
    '/v1/checkout/order_status',
    paymentData({ checkout_status: 'succeeded' })
  );
  (global.fetch as jest.Mock).mockImplementation(
    async (url: string, options: RequestInit) => {
      const endpoint = new URL(url).pathname.replace(/^\/org/, '');
      requests.push({
        endpoint,
        body: JSON.parse((options.body as string) || '{}'),
      });
      const { status, body } = replies[endpoint] || { status: 200, body: {} };
      // Every new session gets its own client token, like the real backend.
      const json =
        endpoint === '/v1/checkout/create_client_session'
          ? {
              ...(body as { data: object }),
              data: {
                ...(body as { data: object }).data,
                client_token: `token-${++tokens}`,
              },
            }
          : body;
      return { ok: status < 400, status, json: async () => json } as Response;
    }
  );
});

test('a Primer Checkout session renders the card form through a provider and pays after our approval', async () => {
  const onPaymentSuccess = jest.fn();
  const { node, method } = await renderCard({ onPaymentSuccess });

  const checkout = document.querySelector('primer-checkout') as HTMLElement;
  const clientToken = checkout.getAttribute('client-token');
  expect(clientToken).toMatch(/^token-/);
  const provider = node.querySelector('primer-provider') as HTMLElement;
  expect(provider.getAttribute('checkout-id')).toBe(checkout.id);
  const cardForm = provider.querySelector('primer-card-form') as HTMLElement;
  // The SDK card skin sits in the form's slot, with Primer's secure inputs in its containers.
  expect(cardForm.hasAttribute('hide-labels')).toBe(true);
  expect(
    cardForm.querySelector('#cardNumberInput > primer-input-card-number')
  ).not.toBeNull();
  expect(
    cardForm.querySelector('#expiryInput > primer-input-card-expiry')
  ).not.toBeNull();
  expect(cardForm.querySelector('#cvvInput > primer-input-cvv')).not.toBeNull();
  expect(
    cardForm.querySelector('label[for="cardNumberInput"]')?.textContent
  ).toBe('Card number');

  const submitted = jest.fn();
  cardForm.addEventListener('primer:card-submit', submitted);
  await method.submit?.();
  expect(submitted).toHaveBeenCalledTimes(1);

  const { start, continuePaymentCreation } = await pay();
  expect(start.defaultPrevented).toBe(true);
  expect(continuePaymentCreation).toHaveBeenCalledTimes(1);
  expect(
    requests.find(r => r.endpoint === '/v1/checkout/approve_payment')?.body
  ).toEqual({
    order_id: 'order-1',
    payment_attempt_id: 'att-1',
    client_token: clientToken,
    client_metadata: {},
  });

  dispatch('primer:payment-success', {
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => onPaymentSuccess.mock.calls.length > 0);
  // The order is synced before the host hears about the success, so the purchase already exists.
  expect(requests.map(r => r.endpoint)).toContain('/v1/checkout/order_status');
  expect(onPaymentSuccess).toHaveBeenCalledWith({
    orderId: 'order-1',
    status: 'succeeded',
  });
});

test('a Primer success waits while Billing still reports the order as processing', async () => {
  reply(
    '/v1/checkout/order_status',
    paymentData({ checkout_status: 'processing' })
  );
  const onPaymentSuccess = jest.fn();
  const onLoaderChange = jest.fn();
  await renderCard({ onPaymentSuccess, onLoaderChange });

  await pay();
  dispatch('primer:payment-success', {
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(
    () =>
      requests.filter(r => r.endpoint === '/v1/checkout/order_status').length >=
      2
  );
  expect(onPaymentSuccess).not.toHaveBeenCalled();
  expect(onLoaderChange).toHaveBeenLastCalledWith(true);

  reply(
    '/v1/checkout/order_status',
    paymentData({ checkout_status: 'succeeded' })
  );
  await until(() => onPaymentSuccess.mock.calls.length > 0);
  expect(onPaymentSuccess).toHaveBeenCalledWith({
    orderId: 'order-1',
    status: 'succeeded',
  });
});

function orderStatusSequence(...statuses: string[]) {
  const respond = (global.fetch as jest.Mock).getMockImplementation()!;
  let calls = 0;
  (global.fetch as jest.Mock).mockImplementation(
    async (url: string, options: RequestInit) => {
      if (url.includes('/v1/checkout/order_status')) {
        const status = statuses[Math.min(calls, statuses.length - 1)];
        calls += 1;
        reply(
          '/v1/checkout/order_status',
          paymentData({
            checkout_status: status,
            ...(status === 'failed'
              ? {
                  failed_message_for_user: 'Insufficient funds',
                  decline_code: 'insufficient_funds',
                }
              : {}),
          })
        );
      }
      return respond(url, options);
    }
  );
}

function orderStatusRequests() {
  return requests.filter(r => r.endpoint === '/v1/checkout/order_status');
}

test('an order Billing has not confirmed in time stays pending after polling runs out: no success, no failure, still locked', async () => {
  reply(
    '/v1/checkout/order_status',
    paymentData({ checkout_status: 'processing' })
  );
  const onPaymentSuccess = jest.fn();
  const onPaymentPending = jest.fn();
  const onPaymentFail = jest.fn();
  const onLoaderChange = jest.fn();
  await renderCard({
    onPaymentSuccess,
    onPaymentPending,
    onPaymentFail,
    onLoaderChange,
  });

  await pay();
  dispatch('primer:payment-success', {
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => onPaymentPending.mock.calls.length > 0);
  expect(onPaymentPending.mock.calls).toEqual([[{ orderId: 'order-1' }]]);

  // 3 polls before pending, then 5 while pending (mocked limits).
  await until(() => orderStatusRequests().length >= 8);
  for (let tick = 0; tick < 10; tick += 1) {
    await flush();
  }

  expect(orderStatusRequests()).toHaveLength(8);
  expect(onPaymentSuccess).not.toHaveBeenCalled();
  expect(onPaymentFail).not.toHaveBeenCalled();
  expect(onLoaderChange).toHaveBeenLastCalledWith(true);

  const continuePaymentCreation = jest.fn();
  const abortPaymentCreation = jest.fn();
  dispatch(
    'primer:payment-start',
    {
      paymentMethodType: 'PAYMENT_CARD',
      continuePaymentCreation,
      abortPaymentCreation,
    },
    true
  );
  await until(() => abortPaymentCreation.mock.calls.length > 0);
  expect(continuePaymentCreation).not.toHaveBeenCalled();
});

test('checkOrderStatus rechecks a pending order and reports it once it settles', async () => {
  reply(
    '/v1/checkout/order_status',
    paymentData({ checkout_status: 'processing' })
  );
  const onPaymentSuccess = jest.fn();
  const onPaymentPending = jest.fn();
  const onPaymentFail = jest.fn();
  const onLoaderChange = jest.fn();
  const { method } = await renderCard({
    onPaymentSuccess,
    onPaymentPending,
    onPaymentFail,
    onLoaderChange,
  });
  const { checkOrderStatus } = method as InitializedPaymentMethod;

  await expect(checkOrderStatus()).rejects.toThrow(
    'No payment is waiting for confirmation'
  );

  await pay();
  dispatch('primer:payment-success', {
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => orderStatusRequests().length >= 8);
  await flush();

  await expect(checkOrderStatus()).resolves.toBe('processing');
  expect(onPaymentSuccess).not.toHaveBeenCalled();
  expect(onPaymentFail).not.toHaveBeenCalled();

  reply(
    '/v1/checkout/order_status',
    paymentData({ checkout_status: 'succeeded' })
  );
  await expect(checkOrderStatus()).resolves.toBe('succeeded');
  await flush();

  expect(orderStatusRequests().at(-1)?.body).toMatchObject({
    order_id: 'order-1',
  });
  expect(onPaymentSuccess.mock.calls).toEqual([
    [{ orderId: 'order-1', status: 'succeeded' }],
  ]);
  expect(onPaymentFail).not.toHaveBeenCalled();
  expect(onLoaderChange).toHaveBeenLastCalledWith(false);
  await expect(checkOrderStatus()).rejects.toThrow(
    'No payment is waiting for confirmation'
  );
});

test('destroy during a pending Primer Checkout recheck keeps its result processing', async () => {
  orderStatusSequence('processing');
  const onPaymentSuccess = jest.fn();
  const onPaymentFail = jest.fn();
  const { method } = await renderCard({ onPaymentSuccess, onPaymentFail });
  await pay();
  dispatch('primer:payment-success', {
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => orderStatusRequests().length >= 8);
  await flush();
  let release!: () => void;
  (global.fetch as jest.Mock).mockImplementationOnce(() =>
    new Promise(resolve => {
      release = () => resolve({ ok: true, json: async () => paymentData({ checkout_status: 'succeeded' }) });
    })
  );
  const check = (method as InitializedPaymentMethod).checkOrderStatus();
  await until(() => !!release);
  await method.destroy?.();
  release();
  await expect(check).resolves.toBe('processing');
  expect(onPaymentSuccess).not.toHaveBeenCalled();
  expect(onPaymentFail).not.toHaveBeenCalled();
});

test('checkOrderStatus reports a pending order Billing declined as one failure with its reason', async () => {
  reply(
    '/v1/checkout/order_status',
    paymentData({ checkout_status: 'processing' })
  );
  const onPaymentSuccess = jest.fn();
  const onPaymentFail = jest.fn();
  const { method } = await renderCard({ onPaymentSuccess, onPaymentFail });

  await pay();
  dispatch('primer:payment-success', {
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => orderStatusRequests().length >= 8);
  await flush();

  reply(
    '/v1/checkout/order_status',
    paymentData({
      checkout_status: 'failed',
      failed_message_for_user: 'Insufficient funds',
      decline_code: 'insufficient_funds',
    })
  );
  await expect(
    (method as InitializedPaymentMethod).checkOrderStatus()
  ).resolves.toBe('failed');
  await flush();

  expect(onPaymentSuccess).not.toHaveBeenCalled();
  expect(onPaymentFail).toHaveBeenCalledTimes(1);
  expect(onPaymentFail.mock.calls[0][0]).toMatchObject({
    message: 'Insufficient funds',
    declineCode: 'insufficient_funds',
  });
});

/** Holds every answer of the endpoint until it is given by hand; `release` lets the later requests through again. */
function holdAnswers(endpoint: string) {
  const respond = (global.fetch as jest.Mock).getMockImplementation()!;
  const held: ((body: unknown) => void)[] = [];
  let isHolding = true;
  (global.fetch as jest.Mock).mockImplementation(
    async (url: string, options: RequestInit) => {
      if (!isHolding || !url.includes(endpoint)) {
        return respond(url, options);
      }
      const body = await new Promise(resolve => held.push(resolve));
      return { ok: true, status: 200, json: async () => body } as Response;
    }
  );
  return {
    held,
    release: () => {
      isHolding = false;
    },
  };
}

describe('a late answer about an order that has already ended', () => {
  const declined = paymentData({ checkout_status: 'failed' });

  async function renderPending() {
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'processing' })
    );
    const callbacks = {
      onPaymentPending: jest.fn(),
      onPaymentFail: jest.fn(),
      onPaymentSuccess: jest.fn(),
      onLoaderChange: jest.fn(),
    };
    const { method } = await renderCard(callbacks);
    await pay();
    dispatch('primer:payment-success', { payment: { id: 'pay-1' } });
    await until(() => callbacks.onPaymentPending.mock.calls.length > 0);
    const orderStatus = holdAnswers('/v1/checkout/order_status');
    await until(() => orderStatus.held.length > 0);
    const { checkOrderStatus } = method as InitializedPaymentMethod;
    return { ...callbacks, ...orderStatus, checkOrderStatus };
  }

  /** The buyer pays again, and Billing has not settled the new order yet. */
  async function payNextOrder(onPaymentPending: jest.Mock) {
    reply(
      '/v1/checkout/approve_payment',
      paymentData({ checkout_status: 'processing', order_id: 'order-2' })
    );
    await pay();
    dispatch('primer:payment-success', { payment: { id: 'pay-2' } });
    await until(() => onPaymentPending.mock.calls.length > 1);
    expect(onPaymentPending).toHaveBeenLastCalledWith({ orderId: 'order-2' });
  }

  async function expectNextOrderPending(
    page: Awaited<ReturnType<typeof renderPending>>
  ) {
    expect(page.onPaymentFail).toHaveBeenCalledTimes(1);
    expect(page.onLoaderChange).toHaveBeenLastCalledWith(true);
    await expect(page.checkOrderStatus()).resolves.toBe('processing');
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'succeeded', order_id: 'order-2' })
    );
    await expect(page.checkOrderStatus()).resolves.toBe('succeeded');
    expect(page.onPaymentSuccess.mock.calls).toEqual([
      [{ orderId: 'order-2', status: 'succeeded' }],
    ]);
  }

  test('from the background watch leaves the next order pending', async () => {
    const page = await renderPending();
    const check = page.checkOrderStatus();
    await until(() => page.held.length === 2);
    page.held[1](declined);
    await expect(check).resolves.toBe('failed');
    page.release();
    await payNextOrder(page.onPaymentPending);

    page.held[0](declined);
    await flush();
    await expectNextOrderPending(page);
  });

  test('from checkOrderStatus neither answers for the next order nor ends it', async () => {
    const page = await renderPending();
    const check = page.checkOrderStatus();
    await until(() => page.held.length === 2);
    page.held[0](declined);
    await until(() => page.onPaymentFail.mock.calls.length > 0);
    page.release();
    await payNextOrder(page.onPaymentPending);

    await expect(
      Promise.race([
        page.checkOrderStatus(),
        new Promise(resolve => setTimeout(() => resolve('no answer'), 50)),
      ])
    ).resolves.toBe('processing');
    page.held[1](declined);
    await check;
    await expectNextOrderPending(page);
  });

  test('cannot meet another payment: none starts before the order is settled or pending', async () => {
    const onPaymentFail = jest.fn();
    const onLoaderChange = jest.fn();
    await renderCard({ onPaymentFail, onLoaderChange });
    await pay();
    const { held } = holdAnswers('/v1/checkout/order_status');
    dispatch('primer:payment-failure', { payment: { id: 'pay-1' } });
    await until(() => held.length > 0);

    const next = await beginPayment();
    expect(next.abortPaymentCreation).toHaveBeenCalledTimes(1);
    await until(() => onPaymentFail.mock.calls.length > 0);
    expect(onLoaderChange).toHaveBeenLastCalledWith(true);

    held[0](declined);
    await until(() => onPaymentFail.mock.calls.length > 1);
    expect(onLoaderChange).toHaveBeenLastCalledWith(false);
  });

  test('about a payment Primer never created leaves the loader to the next payment', async () => {
    const onPaymentFail = jest.fn();
    const onLoaderChange = jest.fn();
    const { method } = await renderCard({ onPaymentFail, onLoaderChange });
    await pay();
    const { held } = holdAnswers('/v1/checkout/order_status');
    dispatch('primer:payment-failure', { paymentMethodType: 'PAYMENT_CARD' });
    await until(() => held.length > 0);

    const next = await beginPayment();
    expect(next.continuePaymentCreation).toHaveBeenCalledTimes(1);
    held[0](declined);
    await until(() => onPaymentFail.mock.calls.length > 0);
    expect(onLoaderChange).toHaveBeenLastCalledWith(true);
    await expect(
      (method as InitializedPaymentMethod).updatePrice('price-2')
    ).rejects.toThrow('Cannot update price while payment is processing');
  });
});

test('a pending order that Billing confirms later is reported as succeeded exactly once', async () => {
  orderStatusSequence(
    'processing',
    'processing',
    'processing',
    'processing',
    'succeeded'
  );
  const onPaymentSuccess = jest.fn();
  const onPaymentPending = jest.fn();
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentSuccess, onPaymentPending, onPaymentFail });

  await pay();
  dispatch('primer:payment-success', {
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => onPaymentSuccess.mock.calls.length > 0);
  await flush();

  expect(onPaymentPending).toHaveBeenCalledTimes(1);
  expect(onPaymentSuccess.mock.calls).toEqual([
    [{ orderId: 'order-1', status: 'succeeded' }],
  ]);
  expect(onPaymentFail).not.toHaveBeenCalled();
});

test('a pending order that Billing declines later is reported as one failure with its reason', async () => {
  orderStatusSequence(
    'processing',
    'processing',
    'processing',
    'processing',
    'failed'
  );
  const onPaymentSuccess = jest.fn();
  const onPaymentPending = jest.fn();
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentSuccess, onPaymentPending, onPaymentFail });

  await pay();
  dispatch('primer:payment-success', {
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => onPaymentFail.mock.calls.length > 0);
  await flush();

  expect(onPaymentPending).toHaveBeenCalledTimes(1);
  expect(onPaymentSuccess).not.toHaveBeenCalled();
  expect(onPaymentFail).toHaveBeenCalledTimes(1);
  expect(onPaymentFail.mock.calls[0][0]).toMatchObject({
    message: 'Insufficient funds',
    declineCode: 'insufficient_funds',
  });
});

test('no second payment starts while an order is pending', async () => {
  orderStatusSequence(
    'processing',
    'processing',
    'processing',
    'processing',
    'processing',
    'processing',
    'succeeded'
  );
  const onPaymentPending = jest.fn();
  const onPaymentSuccess = jest.fn();
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentSuccess, onPaymentPending, onPaymentFail });

  await pay();
  dispatch('primer:payment-success', {
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => onPaymentPending.mock.calls.length > 0);

  const continuePaymentCreation = jest.fn();
  const abortPaymentCreation = jest.fn();
  dispatch(
    'primer:payment-start',
    {
      paymentMethodType: 'PAYMENT_CARD',
      continuePaymentCreation,
      abortPaymentCreation,
    },
    true
  );
  await until(() => abortPaymentCreation.mock.calls.length > 0);
  dispatch('primer:payment-failure', { paymentMethodType: 'PAYMENT_CARD' });
  await until(() => onPaymentSuccess.mock.calls.length > 0);

  expect(continuePaymentCreation).not.toHaveBeenCalled();
  expect(onPaymentFail).toHaveBeenCalledTimes(1);
  expect(onPaymentFail.mock.calls[0][0].message).toBe(
    'The previous payment is still processing. Please check back later.'
  );
  expect(onPaymentSuccess.mock.calls).toEqual([
    [{ orderId: 'order-1', status: 'succeeded' }],
  ]);
  expect(
    requests.filter(r => r.endpoint === '/v1/checkout/approve_payment')
  ).toHaveLength(1);
});

test('a declined payment reports the decline reason from our order', async () => {
  reply(
    '/v1/checkout/order_status',
    paymentData({
      checkout_status: 'failed',
      failed_message_for_user: 'Your card was declined.',
      decline_code: 'REFER_TO_CARD_ISSUER',
      decline_code_source: 'primer',
    })
  );
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentFail });

  await pay();
  dispatch('primer:payment-failure', { error: { code: 'PAYMENT_FAILED' } });
  await until(() => onPaymentFail.mock.calls.length > 0);

  const failure: PaymentFailure = onPaymentFail.mock.calls[0][0];
  expect(failure.message).toBe('Your card was declined.');
  expect(failure.declineCode).toBe('REFER_TO_CARD_ISSUER');
  expect(failure.declineCodeSource).toBe('primer');
});

test('a Primer failure for a payment it created reports the decline reason from our order', async () => {
  reply(
    '/v1/checkout/order_status',
    paymentData({
      checkout_status: 'failed',
      failed_message_for_user: 'Your card was declined.',
      decline_code: 'REFER_TO_CARD_ISSUER',
      decline_code_source: 'primer',
    })
  );
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentFail });

  await pay();
  dispatch('primer:payment-failure', {
    error: { code: 'PAYMENT_FAILED' },
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => onPaymentFail.mock.calls.length > 0);
  await flush();

  expect(onPaymentFail).toHaveBeenCalledTimes(1);
  expect(onPaymentFail.mock.calls[0][0]).toMatchObject({
    message: 'Your card was declined.',
    declineCode: 'REFER_TO_CARD_ISSUER',
  });
});

test('a Primer failure for a payment Billing still processes is pending, not a failure, and settles once', async () => {
  orderStatusSequence(
    'processing',
    'processing',
    'processing',
    'processing',
    'succeeded'
  );
  const onPaymentSuccess = jest.fn();
  const onPaymentPending = jest.fn();
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentSuccess, onPaymentPending, onPaymentFail });

  await pay();
  dispatch('primer:payment-failure', {
    error: { code: 'PAYMENT_FAILED' },
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => onPaymentSuccess.mock.calls.length > 0);
  await flush();

  expect(onPaymentPending.mock.calls).toEqual([[{ orderId: 'order-1' }]]);
  expect(onPaymentFail).not.toHaveBeenCalled();
  expect(onPaymentSuccess.mock.calls).toEqual([
    [{ orderId: 'order-1', status: 'succeeded' }],
  ]);
});

test('a Primer failure for a created payment whose status lookups fail does not end in a failure', async () => {
  reply('/v1/checkout/order_status', { status: 'error', error: [] }, 500);
  const onPaymentSuccess = jest.fn();
  const onPaymentPending = jest.fn();
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentSuccess, onPaymentPending, onPaymentFail });

  await pay();
  dispatch('primer:payment-failure', {
    error: { code: 'PAYMENT_FAILED' },
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => onPaymentPending.mock.calls.length > 0);
  // Let the pending watch run out, so its requests do not leak into the next test.
  let seen = -1;
  while (seen !== requests.length) {
    seen = requests.length;
    await new Promise(resolve => setTimeout(resolve, 50));
  }

  expect(onPaymentFail).not.toHaveBeenCalled();
  expect(onPaymentSuccess).not.toHaveBeenCalled();
});

test('when our backend refuses the attempt, Primer is resumed and the refusal is what the host sees', async () => {
  reply(
    '/v1/checkout/approve_payment',
    {
      status: 'error',
      error: [{ msg: 'duplicate_payment_for_the_same_order_id.' }],
    },
    400
  );
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentFail });

  const { continueFlow } = await pay();
  expect(continueFlow).toHaveBeenCalledTimes(1);
  dispatch('primer:payment-failure', { error: { code: 'PAYMENT_FAILED' } });
  await until(() => onPaymentFail.mock.calls.length > 0);

  expect(onPaymentFail.mock.calls[0][0].message).toBe(
    'duplicate_payment_for_the_same_order_id.'
  );
  expect(requests.map(r => r.endpoint)).not.toContain(
    '/v1/checkout/order_status'
  );
});

test.each([
  [PaymentMethod.ADYEN_IDEAL, 1],
  [PaymentMethod.PAYMENT_CARD, 0],
])(
  'a refused %s attempt closes the bank window dialog of Primer %s times',
  async (method, closed) => {
    reply(
      '/v1/checkout/approve_payment',
      { status: 'error', error: [{ msg: 'Try again later.' }] },
      400
    );
    const onPaymentFail = jest.fn();
    await renderMethod({ onPaymentFail }, method, [
      { type: 'PAYMENT_CARD' },
      { type: 'ADYEN_IDEAL' },
    ]);
    const dialog = document.createElement('primer-portal-dialog');
    const onClose = jest.fn();
    dialog.addEventListener('primer:dialog-close', onClose);
    document.body.appendChild(dialog);

    await pay(lastCheckout(), method);
    expect(onClose).not.toHaveBeenCalled();
    dispatch('primer:payment-failure', { paymentMethodType: method });
    await until(() => onPaymentFail.mock.calls.length > 0);
    dialog.remove();

    expect(onClose).toHaveBeenCalledTimes(closed);
    expect(onPaymentFail.mock.calls[0][0].message).toBe('Try again later.');
  }
);

test('a closed wallet sheet is a cancel, and destroying the last method removes the checkout', async () => {
  const onPaymentCancel = jest.fn();
  const { method } = await renderCard({ onPaymentCancel });

  dispatch('primer:payment-cancel', { paymentMethodType: 'PAYMENT_CARD' });
  expect(onPaymentCancel).toHaveBeenCalledTimes(1);

  await method.destroy?.();
  rendered.splice(0);
  expect(document.querySelector('primer-checkout')).toBeNull();
  expect(document.querySelector('primer-provider')).toBeNull();
});

test('Primer gets the submit to highlight its inputs, but no payment starts while our cardholder field is empty', async () => {
  const onPaymentFail = jest.fn();
  const { node, method } = await renderCard({
    card: { cardholderName: { required: true } },
    onPaymentFail,
  });
  const cardForm = node.querySelector('primer-card-form') as HTMLElement;
  // As Primer Checkout does it: setCardholderName goes to the hosted name iframe, which exists only while
  // <primer-input-card-holder-name> is mounted in the card form, and the token carries what that iframe holds.
  let nameInPrimer = '';
  primerApi.setCardholderName.mockImplementation((name: string) => {
    if (cardForm.querySelector('primer-input-card-holder-name')) {
      nameInPrimer = name;
    }
  });
  const tokenizedNames: string[] = [];
  cardForm.addEventListener('primer:card-submit', () =>
    tokenizedNames.push(nameInPrimer)
  );

  await method.submit?.();
  expect(tokenizedNames).toEqual(['']);
  expect(
    node
      .querySelector('#cardHolderInput')
      ?.parentElement?.querySelector('.errorContainer')?.textContent
  ).toBe('Name on card is required');
  const blocked = {
    paymentMethodType: 'PAYMENT_CARD',
    continuePaymentCreation: jest.fn(),
    abortPaymentCreation: jest.fn(),
  };
  dispatch('primer:payment-start', blocked, true);
  await flush();
  expect(blocked.abortPaymentCreation).toHaveBeenCalledTimes(1);
  expect(blocked.continuePaymentCreation).not.toHaveBeenCalled();
  expect(onPaymentFail).not.toHaveBeenCalled();

  const cardholder = node.querySelector('#cardHolderInput') as HTMLInputElement;
  cardholder.value = 'Jane Doe';
  cardholder.dispatchEvent(new Event('input'));
  await method.submit?.();
  expect(tokenizedNames).toEqual(['', 'Jane Doe']);
  const { continuePaymentCreation, abortPaymentCreation } = await pay();
  expect(abortPaymentCreation).not.toHaveBeenCalled();
  expect(continuePaymentCreation).toHaveBeenCalledTimes(1);

  // A name that never fired an input event (typed before Primer's iframe was up) is sent again on submit.
  cardholder.value = 'Jane Q Doe';
  await method.submit?.();
  expect(tokenizedNames).toEqual(['', 'Jane Doe', 'Jane Q Doe']);

  const relay = cardForm.querySelector(
    'primer-input-card-holder-name'
  )?.parentElement;
  expect(relay?.hasAttribute('inert')).toBe(true);
  expect(relay?.getAttribute('aria-hidden')).toBe('true');
  expect(
    (
      document.querySelector('primer-checkout') as HTMLElement & {
        options?: { card?: unknown };
      }
    ).options?.card
  ).toEqual({ cardholderName: { visible: true, required: false } });
});

test('Primer Checkout gets a return URL, without which it drops redirect methods such as iDEAL', async () => {
  const pageUrl = window.location.href;
  window.location.href = 'http://localhost/funnel/pay?step=2#plans';
  try {
    await renderCard();
    expect(
      (
        document.querySelector('primer-checkout') as HTMLElement & {
          options?: { redirect?: unknown };
        }
      ).options?.redirect
    ).toEqual({ returnUrl: 'http://localhost/funnel/pay?step=2' });
  } finally {
    window.location.href = pageUrl;
  }
});

async function renderGroup(
  methods: [PaymentMethod, Record<string, unknown>][],
  primerMethods: { type: string }[],
  options: { returnUrl?: string } = {}
) {
  const group = Billing.createMethodGroup({
    orgId: 'org',
    baseUrl: 'https://billing.test',
    priceId: 'price-1',
    externalId: `user-${Math.random()}`,
    ...options,
  });
  const rendering = Promise.all(
    methods.map(([method, callbacks]) =>
      group.initMethod(method, document.createElement('div'), callbacks)
    )
  );
  await until(() => document.querySelectorAll('primer-checkout').length > 0);
  const checkout = lastCheckout();
  dispatch('primer:ready', primerApi);
  dispatch('primer:methods-update', primerMethods);
  const interfaces = await rendering;
  rendered.push(...interfaces);
  return { group, interfaces, checkout };
}

test('the return URL of a single method and of a method group reaches Primer', async () => {
  const returnUrl = 'http://localhost/back';
  const redirectOf = (checkout: HTMLElement) =>
    (checkout as HTMLElement & { options: { redirect: unknown } }).options
      .redirect;

  const single = await renderCard({ returnUrl });
  expect(redirectOf(single.checkout)).toEqual({ returnUrl });

  await single.method.destroy?.();
  const { checkout } = await renderGroup(
    [[PaymentMethod.PAYMENT_CARD, {}]],
    [{ type: 'PAYMENT_CARD' }],
    { returnUrl }
  );
  expect(redirectOf(checkout)).toEqual({ returnUrl });
});

describe('a buyer who leaves for the bank page and comes back', () => {
  const pageUrl = window.location.href;
  const returnToken = `header.${btoa(
    JSON.stringify({ intent: 'REDIRECTION_END', paymentId: 'pay-ideal' })
  )}.signature`;
  const idealMethods = [{ type: 'PAYMENT_CARD' }, { type: 'ADYEN_IDEAL' }];

  function savedOrder() {
    const raw = window.sessionStorage.getItem(
      'funnelfox-billing:redirect-order'
    );
    return raw ? JSON.parse(raw) : null;
  }

  function returnFromBank(orderId: string) {
    window.sessionStorage.setItem(
      'funnelfox-billing:redirect-order',
      JSON.stringify({ orgId: 'org', orderId, savedAt: Date.now() })
    );
    window.sessionStorage.setItem(
      'primer:redirect-flow:pay-ideal',
      JSON.stringify({ paymentMethod: 'ADYEN_IDEAL' })
    );
    window.location.href = `http://localhost/funnel/pay?step=2&clientToken=${returnToken}`;
  }

  function resumeCheckout() {
    return document.querySelector(
      `primer-checkout[client-token="${returnToken}"]`
    ) as HTMLElement | null;
  }

  beforeEach(() => {
    window.sessionStorage.clear();
    jest
      .spyOn(window.history, 'replaceState')
      .mockImplementation((_state, _title, url) => {
        window.location.href = String(url);
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    window.location.href = pageUrl;
  });

  test('an approved iDEAL payment keeps its order for the page the buyer returns to', async () => {
    await renderMethod({}, PaymentMethod.ADYEN_IDEAL, idealMethods);

    await pay(lastCheckout(), 'ADYEN_IDEAL');
    expect(savedOrder()).toMatchObject({ orgId: 'org', orderId: 'order-1' });

    dispatch('primer:payment-success', {
      paymentMethodType: 'ADYEN_IDEAL',
      payment: { id: 'pay-1', orderId: 'order-1' },
    });
    await until(() => savedOrder() === null);
  });

  test('a card payment keeps nothing: it never leaves the page', async () => {
    await renderCard();

    await pay();

    expect(savedOrder()).toBeNull();
  });

  function shownCheckout() {
    return document.querySelector(
      'primer-checkout:not([hidden])'
    ) as HTMLElement;
  }

  const renderIdeal = (options: Parameters<typeof renderMethod>[0] = {}) =>
    renderMethod(options, PaymentMethod.ADYEN_IDEAL, idealMethods);

  test('the iDEAL method on the return page finishes the payment and reports the order the buyer paid', async () => {
    returnFromBank('order-paid');
    const onPaymentSuccess = jest.fn();
    await renderIdeal({ onPaymentSuccess });

    await until(() => resumeCheckout() !== null);
    expect(resumeCheckout()?.hidden).toBe(true);
    dispatch(
      'primer:payment-success',
      { payment: { id: 'pay-ideal' } },
      false,
      resumeCheckout() as HTMLElement
    );

    await until(() => onPaymentSuccess.mock.calls.length > 0);
    expect(onPaymentSuccess).toHaveBeenCalledWith({
      orderId: 'order-paid',
      status: 'succeeded',
    });
    expect(
      requests.find(r => r.endpoint === '/v1/checkout/order_status')?.body
    ).toMatchObject({ order_id: 'order-paid' });
    expect(resumeCheckout()).toBeNull();
    expect(savedOrder()).toBeNull();
    expect(window.location.href).toBe('http://localhost/funnel/pay?step=2');
  });

  /** Two checkouts on one page, each with its own session and order. */
  async function renderTwoCheckouts() {
    const first = await renderIdeal();
    reply('/v1/checkout/create_client_session', {
      status: 'success',
      data: { order_id: 'order-2', primer_sdk: 'checkout' },
    });
    const onPaymentFail = jest.fn();
    const second = await renderIdeal({ onPaymentFail });
    expect(second.checkout).not.toBe(first.checkout);
    return { first, second, onPaymentFail };
  }

  function approveNextOrder() {
    reply(
      '/v1/checkout/approve_payment',
      paymentData({ checkout_status: 'processing', order_id: 'order-2' })
    );
  }

  test('while one checkout sends its payment to the bank, another one cannot replace its order', async () => {
    const { first, second, onPaymentFail } = await renderTwoCheckouts();
    await pay(first.checkout, 'ADYEN_IDEAL');

    const refused = await beginPayment(second.checkout, 'ADYEN_IDEAL');
    expect(refused.continuePaymentCreation).not.toHaveBeenCalled();
    expect(onPaymentFail.mock.calls[0][0]).toMatchObject({
      message:
        'The previous payment is still processing. Please check back later.',
    });

    // Primer writes the payment id only now, when it leaves for the bank.
    window.sessionStorage.setItem(
      'primer:redirect-flow:pay-ideal',
      JSON.stringify({ paymentMethod: 'ADYEN_IDEAL' })
    );
    window.location.href = `http://localhost/funnel/pay?step=2&clientToken=${returnToken}`;
    const onPaymentSuccess = jest.fn();
    await renderIdeal({ onPaymentSuccess });
    await until(() => resumeCheckout() !== null);
    dispatch(
      'primer:payment-success',
      { payment: { id: 'pay-ideal' } },
      false,
      resumeCheckout() as HTMLElement
    );
    await until(() => onPaymentSuccess.mock.calls.length > 0);
    expect(onPaymentSuccess).toHaveBeenCalledWith({
      orderId: 'order-1',
      status: 'succeeded',
    });
  });

  test('another checkout pays with iDEAL once the first attempt has ended', async () => {
    const { first, second } = await renderTwoCheckouts();
    await pay(first.checkout, 'ADYEN_IDEAL');
    dispatch(
      'primer:payment-failure',
      { paymentMethodType: 'ADYEN_IDEAL' },
      false,
      first.checkout
    );

    approveNextOrder();
    const next = await pay(second.checkout, 'ADYEN_IDEAL');
    expect(next.continuePaymentCreation).toHaveBeenCalledTimes(1);
    expect(savedOrder()).toMatchObject({ orderId: 'order-2' });
  });

  /** Timers of this length wait until the test runs them. */
  function holdTimers(delay: number) {
    const start = window.setTimeout;
    const waiting = new Map<number, () => void>();
    const clear = window.clearTimeout;
    let lastId = -1;
    jest.spyOn(window, 'setTimeout').mockImplementation(((
      run: () => void,
      ms?: number
    ) => {
      if (ms !== delay) {
        return start(run, ms);
      }
      waiting.set(lastId, run);
      lastId -= 1;
      return lastId + 1;
    }) as typeof window.setTimeout);
    jest.spyOn(window, 'clearTimeout').mockImplementation(id => {
      waiting.delete(id as number);
      clear(id);
    });
    return {
      waiting,
      run: () => {
        for (const [id, callback] of [...waiting]) {
          waiting.delete(id);
          callback();
        }
      },
    };
  }

  test('an approval that arrives after its attempt ended does not replace the order of another checkout', async () => {
    const { first, second } = await renderTwoCheckouts();
    const leaving = holdTimers(10000);
    const { held, release } = holdAnswers('/v1/checkout/approve_payment');
    await beginPayment(first.checkout, 'ADYEN_IDEAL');
    const lateApproval = requestApproval(first.checkout);
    await until(() => held.length > 0);
    dispatch(
      'primer:payment-cancel',
      { paymentMethodType: 'ADYEN_IDEAL' },
      false,
      first.checkout
    );

    release();
    // Primer may still send the first payment to the bank once its approval is answered.
    const refused = await beginPayment(second.checkout, 'ADYEN_IDEAL');
    expect(refused.continuePaymentCreation).not.toHaveBeenCalled();
    held[0](
      paymentData({ checkout_status: 'processing', order_id: 'order-late' })
    );
    await lateApproval;
    expect(savedOrder()).toBeNull();

    // Primer writes its redirect key and leaves only after the approval is answered.
    const early = await beginPayment(second.checkout, 'ADYEN_IDEAL');
    expect(early.continuePaymentCreation).not.toHaveBeenCalled();
    const again = await beginPayment(first.checkout, 'ADYEN_IDEAL');
    expect(again.continuePaymentCreation).not.toHaveBeenCalled();
    leaving.run();

    approveNextOrder();
    const next = await pay(second.checkout, 'ADYEN_IDEAL');
    expect(next.continuePaymentCreation).toHaveBeenCalledTimes(1);
    expect(savedOrder()).toMatchObject({ orderId: 'order-2' });
  });

  test('a checkout destroyed during its approval keeps iDEAL of the others out until Primer has left', async () => {
    const { first, second } = await renderTwoCheckouts();
    const leaving = holdTimers(10000);
    const { held, release } = holdAnswers('/v1/checkout/approve_payment');
    await beginPayment(first.checkout, 'ADYEN_IDEAL');
    const lateApproval = requestApproval(first.checkout);
    await until(() => held.length > 0);
    dispatch(
      'primer:payment-cancel',
      { paymentMethodType: 'ADYEN_IDEAL' },
      false,
      first.checkout
    );
    await first.method.destroy?.();
    release();
    held[0](paymentData({ checkout_status: 'processing' }));
    await lateApproval;
    await until(() => leaving.waiting.size > 0);

    const refused = await beginPayment(second.checkout, 'ADYEN_IDEAL');
    expect(refused.continuePaymentCreation).not.toHaveBeenCalled();

    leaving.run();
    expect(first.checkout.isConnected).toBe(false);
    approveNextOrder();
    const next = await pay(second.checkout, 'ADYEN_IDEAL');
    expect(next.continuePaymentCreation).toHaveBeenCalledTimes(1);
  });

  test('an approval lost after its attempt ended keeps iDEAL of the others out until Primer has left', async () => {
    const { first, second } = await renderTwoCheckouts();
    const leaving = holdTimers(10000);
    const { held, release } = holdAnswers('/v1/checkout/approve_payment');
    await beginPayment(first.checkout, 'ADYEN_IDEAL');
    const lateApproval = requestApproval(first.checkout);
    await until(() => held.length > 0);
    dispatch(
      'primer:payment-cancel',
      { paymentMethodType: 'ADYEN_IDEAL' },
      false,
      first.checkout
    );
    release();
    held[0]({ status: 'error', error: [{ msg: 'Timed out' }] });
    await lateApproval;
    const refused = await beginPayment(second.checkout, 'ADYEN_IDEAL');
    expect(refused.continuePaymentCreation).not.toHaveBeenCalled();

    leaving.run();
    const next = await beginPayment(second.checkout, 'ADYEN_IDEAL');
    expect(next.continuePaymentCreation).toHaveBeenCalledTimes(1);
  });

  test('an approval that never ends stops keeping iDEAL out', async () => {
    const { first, second } = await renderTwoCheckouts();
    const givingUp = holdTimers(90000);
    const { held, release } = holdAnswers('/v1/checkout/approve_payment');
    await beginPayment(first.checkout, 'ADYEN_IDEAL');
    dispatch(
      'primer:payment-approval-required',
      { paymentAttemptId: 'att-1', continueFlow: jest.fn() },
      false,
      first.checkout
    );
    await until(() => held.length > 0);
    dispatch(
      'primer:payment-cancel',
      { paymentMethodType: 'ADYEN_IDEAL' },
      false,
      first.checkout
    );
    release();
    const refused = await beginPayment(second.checkout, 'ADYEN_IDEAL');
    expect(refused.continuePaymentCreation).not.toHaveBeenCalled();

    givingUp.run();
    approveNextOrder();
    const next = await pay(second.checkout, 'ADYEN_IDEAL');
    expect(next.continuePaymentCreation).toHaveBeenCalledTimes(1);
  });

  test('after a failed bank payment the buyer pays again on the order of the new session', async () => {
    returnFromBank('order-paid');
    reply(
      '/v1/checkout/order_status',
      paymentData({
        checkout_status: 'failed',
        failed_message_for_user: 'Payment cancelled at the bank',
      })
    );
    const onPaymentFail = jest.fn();
    await renderIdeal({ onPaymentFail });

    await until(() => resumeCheckout() !== null);
    dispatch(
      'primer:payment-failure',
      { payment: { id: 'pay-ideal' } },
      false,
      resumeCheckout() as HTMLElement
    );
    await until(() => onPaymentFail.mock.calls.length > 0);
    expect(onPaymentFail.mock.calls[0][0]).toMatchObject({
      message: 'Payment cancelled at the bank',
    });

    expect(resumeCheckout()).toBeNull();
    await pay(shownCheckout(), 'ADYEN_IDEAL');
    expect(
      requests.find(r => r.endpoint === '/v1/checkout/approve_payment')?.body
    ).toMatchObject({ order_id: 'order-1' });
  });

  test('a bank payment declined only after it was reported pending gives the next attempt the session order', async () => {
    returnFromBank('order-paid');
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'processing' })
    );
    const onPaymentFail = jest.fn();
    const { method } = await renderIdeal({ onPaymentFail });
    await until(() => resumeCheckout() !== null);
    dispatch(
      'primer:payment-success',
      { payment: { id: 'pay-ideal' } },
      false,
      resumeCheckout() as HTMLElement
    );
    await until(() => orderStatusRequests().length >= 8);
    await flush();

    reply(
      '/v1/checkout/order_status',
      paymentData({
        checkout_status: 'failed',
        failed_message_for_user: 'Payment cancelled at the bank',
      })
    );
    await expect(
      (method as InitializedPaymentMethod).checkOrderStatus()
    ).resolves.toBe('failed');
    expect(onPaymentFail).toHaveBeenCalledTimes(1);
    expect(savedOrder()).toBeNull();
    expect(window.location.href).toBe('http://localhost/funnel/pay?step=2');

    await pay(shownCheckout(), 'ADYEN_IDEAL');
    expect(
      requests.find(r => r.endpoint === '/v1/checkout/approve_payment')?.body
    ).toMatchObject({ order_id: 'order-1' });
  });

  test('the card next to iDEAL neither resumes the payment nor starts another one until it settles', async () => {
    returnFromBank('order-paid');
    const onCardFail = jest.fn();
    await renderMethod(
      { externalId: 'same-customer', onPaymentFail: onCardFail },
      PaymentMethod.PAYMENT_CARD,
      idealMethods
    );
    await renderMethod(
      { externalId: 'same-customer' },
      PaymentMethod.ADYEN_IDEAL,
      idealMethods
    );
    await until(() => resumeCheckout() !== null);
    expect(
      document.querySelectorAll(
        `primer-checkout[client-token="${returnToken}"]`
      )
    ).toHaveLength(1);

    const held = await beginPayment(shownCheckout());
    expect(held.abortPaymentCreation).toHaveBeenCalledTimes(1);
    expect(held.continuePaymentCreation).not.toHaveBeenCalled();
    await until(() => onCardFail.mock.calls.length > 0);
    expect(onCardFail.mock.calls[0][0]).toMatchObject({
      message:
        'The previous payment is still processing. Please check back later.',
    });
    expect(savedOrder()).toMatchObject({ orderId: 'order-paid' });

    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'failed' })
    );
    dispatch(
      'primer:payment-failure',
      { payment: { id: 'pay-ideal' } },
      false,
      resumeCheckout() as HTMLElement
    );
    await until(() => resumeCheckout() === null);
    await until(() => savedOrder() === null);

    const card = await beginPayment(shownCheckout());
    expect(card.continuePaymentCreation).toHaveBeenCalledTimes(1);
  });

  test('a card refused next to a pending iDEAL payment leaves it to the page after a reload', async () => {
    returnFromBank('order-paid');
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'processing' })
    );
    const onCardFail = jest.fn();
    const card = await renderMethod(
      { externalId: 'same-customer', onPaymentFail: onCardFail },
      PaymentMethod.PAYMENT_CARD,
      idealMethods
    );
    const ideal = await renderMethod(
      { externalId: 'same-customer' },
      PaymentMethod.ADYEN_IDEAL,
      idealMethods
    );
    await until(() => resumeCheckout() !== null);
    await beginPayment(shownCheckout());
    await until(() => onCardFail.mock.calls.length > 0);

    await card.method.destroy?.();
    await ideal.method.destroy?.();
    expect(savedOrder()).toMatchObject({ orderId: 'order-paid' });
    expect(window.location.href).toContain('clientToken=');

    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'succeeded' })
    );
    const onPaymentSuccess = jest.fn();
    await renderIdeal({ onPaymentSuccess });
    await until(() => resumeCheckout() !== null);
    dispatch(
      'primer:payment-success',
      { payment: { id: 'pay-ideal' } },
      false,
      resumeCheckout() as HTMLElement
    );
    await until(() => onPaymentSuccess.mock.calls.length > 0);
    expect(onPaymentSuccess).toHaveBeenCalledWith({
      orderId: 'order-paid',
      status: 'succeeded',
    });
  });

  test('a payment still processing when the polls run out is resumed again after a reload', async () => {
    returnFromBank('order-paid');
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'processing' })
    );
    const onPaymentPending = jest.fn();
    const first = await renderIdeal({ onPaymentPending });
    await until(() => resumeCheckout() !== null);
    dispatch(
      'primer:payment-success',
      { payment: { id: 'pay-ideal' } },
      false,
      resumeCheckout() as HTMLElement
    );
    await until(() => orderStatusRequests().length >= 8);
    await flush();
    expect(onPaymentPending).toHaveBeenCalledTimes(1);
    expect(savedOrder()).toMatchObject({ orderId: 'order-paid' });
    expect(window.location.href).toContain('clientToken=');

    await first.method.destroy?.();
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'succeeded' })
    );
    const onPaymentSuccess = jest.fn();
    await renderIdeal({ onPaymentSuccess });
    await until(() => resumeCheckout() !== null);
    dispatch(
      'primer:payment-failure',
      { payment: { id: 'pay-ideal' } },
      false,
      resumeCheckout() as HTMLElement
    );
    await until(() => onPaymentSuccess.mock.calls.length > 0);
    expect(onPaymentSuccess).toHaveBeenCalledWith({
      orderId: 'order-paid',
      status: 'succeeded',
    });
    expect(savedOrder()).toBeNull();
  });

  test('a payment Primer gives up on while resuming is settled from Billing right away', async () => {
    returnFromBank('order-paid');
    reply(
      '/v1/checkout/order_status',
      paymentData({
        checkout_status: 'failed',
        failed_message_for_user: 'Payment cancelled at the bank',
      })
    );
    const onPaymentFail = jest.fn();
    await renderIdeal({ onPaymentFail });
    await until(() => resumeCheckout() !== null);
    dispatch(
      'primer:payment-cancel',
      { paymentMethodType: 'ADYEN_IDEAL', payment: { id: 'pay-ideal' } },
      false,
      resumeCheckout() as HTMLElement
    );

    await until(() => onPaymentFail.mock.calls.length > 0);
    expect(onPaymentFail.mock.calls[0][0]).toMatchObject({
      message: 'Payment cancelled at the bank',
    });
    expect(resumeCheckout()).toBeNull();
  });

  test('a checkout destroyed while resuming leaves the payment to the next one', async () => {
    returnFromBank('order-paid');
    const first = await renderIdeal();
    await until(() => resumeCheckout() !== null);

    await first.method.destroy?.();
    expect(resumeCheckout()).toBeNull();
    expect(savedOrder()).toMatchObject({ orderId: 'order-paid' });
    expect(window.location.href).toContain('clientToken=');

    const onPaymentSuccess = jest.fn();
    await renderIdeal({ onPaymentSuccess });
    await until(() => resumeCheckout() !== null);
    dispatch(
      'primer:payment-success',
      { payment: { id: 'pay-ideal' } },
      false,
      resumeCheckout() as HTMLElement
    );
    await until(() => onPaymentSuccess.mock.calls.length > 0);
    expect(onPaymentSuccess).toHaveBeenCalledWith({
      orderId: 'order-paid',
      status: 'succeeded',
    });
  });

  describe.each([
    ['success', 'succeeded', 'primer:payment-success'],
    ['failure', 'failed', 'primer:payment-failure'],
  ])('a host that destroys the checkout on %s', (_, status, primerEvent) => {
    async function finishReturn(destroyed: jest.Mock) {
      await until(() => resumeCheckout() !== null);
      dispatch(
        primerEvent,
        { payment: { id: 'pay-ideal' } },
        false,
        resumeCheckout() as HTMLElement
      );
      await until(() => destroyed.mock.calls.length > 0);
      await flush();
      expect(savedOrder()).toBeNull();
      expect(window.location.href).toBe('http://localhost/funnel/pay?step=2');
    }

    beforeEach(() => {
      returnFromBank('order-paid');
      reply(
        '/v1/checkout/order_status',
        paymentData({ checkout_status: status })
      );
    });

    test('does not leave the return to the next checkout, in a method group', async () => {
      const destroy = jest.fn(() => void rendering.group.destroy());
      const rendering = await renderGroup(
        [
          [
            PaymentMethod.ADYEN_IDEAL,
            { onPaymentSuccess: destroy, onPaymentFail: destroy },
          ],
        ],
        idealMethods
      );
      await finishReturn(destroy);
    });

    test('does not leave the return to the next checkout, in createCheckout', async () => {
      const container = document.createElement('div');
      container.id = 'destroyed-on-outcome';
      document.body.appendChild(container);
      configure({ orgId: 'org', baseUrl: 'https://billing.test' });
      const creating = createCheckout({
        priceId: 'price-1',
        customer: { externalId: `user-${Math.random()}` },
        container: '#destroyed-on-outcome',
      });
      await until(() => shownCheckout() !== null);
      dispatch('primer:ready', primerApi);
      dispatch('primer:methods-update', idealMethods);
      const checkout = await creating;
      const destroy = jest.fn(() => void checkout.destroy());
      checkout.on('success', destroy);
      checkout.on('purchase-failure', destroy);
      await finishReturn(destroy);
    });
  });

  test('after a paid return the other methods stay blocked, even once the iDEAL one is destroyed', async () => {
    returnFromBank('order-paid');
    const onPaymentSuccess = jest.fn();
    const { interfaces, checkout } = await renderGroup(
      [
        [PaymentMethod.ADYEN_IDEAL, { onPaymentSuccess }],
        [PaymentMethod.PAYMENT_CARD, {}],
      ],
      idealMethods
    );
    await until(() => resumeCheckout() !== null);
    dispatch(
      'primer:payment-success',
      { payment: { id: 'pay-ideal' } },
      false,
      resumeCheckout() as HTMLElement
    );
    await until(() => onPaymentSuccess.mock.calls.length > 0);
    await flush();

    const next = await beginPayment(checkout);
    expect(next.abortPaymentCreation).toHaveBeenCalledTimes(1);
    await interfaces[0].destroy?.();
    const afterDestroy = await beginPayment(checkout);
    expect(afterDestroy.abortPaymentCreation).toHaveBeenCalledTimes(1);
    expect(afterDestroy.continuePaymentCreation).not.toHaveBeenCalled();
  });

  test('a checkout waiting for the return resumes it only after its own payment ended', async () => {
    returnFromBank('order-paid');
    const first = await renderIdeal();
    await until(() => resumeCheckout() !== null);
    const onPaymentSuccess = jest.fn();
    const onPaymentFail = jest.fn();
    const checkoutsBefore = new Set(
      document.querySelectorAll('primer-checkout')
    );
    await renderIdeal({ onPaymentSuccess, onPaymentFail });
    const own = [...document.querySelectorAll('primer-checkout')].find(
      item => !checkoutsBefore.has(item)
    ) as HTMLElement;
    await pay(own, 'ADYEN_IDEAL');
    // The payment above replaced the saved order; the return of the first one is still in the address.
    returnFromBank('order-paid');

    await first.method.destroy?.();
    await flush();
    expect(resumeCheckout()).toBeNull();

    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'failed' })
    );
    dispatch(
      'primer:payment-failure',
      { paymentMethodType: 'ADYEN_IDEAL', payment: { id: 'pay-own' } },
      false,
      own
    );
    await until(() => onPaymentFail.mock.calls.length > 0);
    expect(orderStatusRequests().map(r => r.body.order_id)).toEqual([
      'order-1',
    ]);

    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'succeeded' })
    );
    await until(() => resumeCheckout() !== null);
    dispatch(
      'primer:payment-success',
      { payment: { id: 'pay-ideal' } },
      false,
      resumeCheckout() as HTMLElement
    );
    await until(() => onPaymentSuccess.mock.calls.length > 0);
    expect(onPaymentSuccess).toHaveBeenCalledWith({
      orderId: 'order-paid',
      status: 'succeeded',
    });
  });

  test('a group destroyed by the loader callback of a resume starts nothing', async () => {
    returnFromBank('order-paid');
    const onLoaderChange = jest.fn(
      (loading: boolean) => void (loading && rendering.group.destroy())
    );
    const append = jest.spyOn(document.body, 'appendChild');
    const rendering = await renderGroup(
      [[PaymentMethod.ADYEN_IDEAL, {}]],
      idealMethods
    );
    // The first resume belongs to a method without callbacks; destroying it passes the return on.
    await until(() => resumeCheckout() !== null);
    await rendering.interfaces[0].destroy?.();
    append.mockClear();

    const next = rendering.group.initMethod(
      PaymentMethod.ADYEN_IDEAL,
      document.createElement('div'),
      { onLoaderChange }
    );
    await until(() => shownCheckout() !== null);
    dispatch('primer:ready', primerApi);
    dispatch('primer:methods-update', idealMethods);
    await expect(next).rejects.toThrow('has been destroyed');
    await until(() => onLoaderChange.mock.calls.length > 0);
    await flush();
    await flush();
    expect(
      append.mock.calls.filter(([item]) => (item as HTMLElement).hidden)
    ).toHaveLength(0);
    expect(savedOrder()).toMatchObject({ orderId: 'order-paid' });
  });

  test('a return token without a saved order leaves the checkout as it is', async () => {
    window.location.href = `http://localhost/funnel/pay?clientToken=${returnToken}`;
    const onLoaderChange = jest.fn();
    await renderIdeal({ onLoaderChange });
    await flush();

    expect(resumeCheckout()).toBeNull();
    expect(onLoaderChange).not.toHaveBeenCalledWith(true);
    expect(window.location.href).toBe('http://localhost/funnel/pay');
  });
});

describe("a buyer who closes the bank's popup", () => {
  const idealMethods = [{ type: 'PAYMENT_CARD' }, { type: 'ADYEN_IDEAL' }];

  function closePopup() {
    dispatch('primer:payment-cancel', {
      paymentMethodType: 'ADYEN_IDEAL',
      payment: { id: 'pay-ideal', orderId: 'order-1' },
    });
  }

  /** Primer Checkout starts again on a new client token and reports its methods for it. */
  async function answerRenewal(checkout: HTMLElement) {
    const token = checkout.getAttribute('client-token');
    await until(() => checkout.getAttribute('client-token') !== token);
    dispatch('primer:methods-update', idealMethods, false, checkout);
  }

  function nextSessionOrder(orderId: string) {
    reply('/v1/checkout/create_client_session', {
      status: 'success',
      data: { order_id: orderId, primer_sdk: 'checkout' },
    });
  }

  function approvedOrders() {
    return requests
      .filter(r => r.endpoint === '/v1/checkout/approve_payment')
      .map(r => r.body.order_id);
  }

  test('without paying, the attempt ends as not completed and the buyer pays again in a new session', async () => {
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'processing' })
    );
    const onPaymentFail = jest.fn();
    const onPaymentCancel = jest.fn();
    const { checkout } = await renderMethod(
      { onPaymentFail, onPaymentCancel },
      PaymentMethod.ADYEN_IDEAL,
      idealMethods
    );
    const firstToken = checkout.getAttribute('client-token');

    await pay(checkout, 'ADYEN_IDEAL');
    nextSessionOrder('order-2');
    closePopup();
    await answerRenewal(checkout);

    await until(() => onPaymentFail.mock.calls.length > 0);
    expect(onPaymentFail.mock.calls[0][0]).toMatchObject({
      message: 'The payment was not completed. Please try again.',
    });
    expect(onPaymentCancel).not.toHaveBeenCalled();
    expect(orderStatusRequests()).toHaveLength(5);
    expect(checkout.getAttribute('client-token')).not.toBe(firstToken);
    expect(document.querySelectorAll('primer-checkout')).toHaveLength(1);

    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'succeeded', order_id: 'order-2' })
    );
    const retry = await pay(checkout, 'ADYEN_IDEAL');
    expect(retry.continuePaymentCreation).toHaveBeenCalledTimes(1);
    expect(approvedOrders()).toEqual(['order-1', 'order-2']);
  });

  test('a card next to iDEAL in a method group pays in the new session too', async () => {
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'processing' })
    );
    const onPaymentFail = jest.fn();
    const onPaymentSuccess = jest.fn();
    const group = Billing.createMethodGroup({
      orgId: 'org',
      baseUrl: 'https://billing.test',
      priceId: 'price-1',
      externalId: `user-${Math.random()}`,
    });
    const rendering = Promise.all([
      group.initMethod(
        PaymentMethod.ADYEN_IDEAL,
        document.createElement('div'),
        { onPaymentFail }
      ),
      group.initMethod(
        PaymentMethod.PAYMENT_CARD,
        document.createElement('div'),
        { onPaymentSuccess }
      ),
    ]);
    await until(() => document.querySelectorAll('primer-checkout').length > 0);
    dispatch('primer:ready', primerApi);
    dispatch('primer:methods-update', idealMethods);
    const methods = await rendering;
    rendered.push(...methods);
    const checkout = lastCheckout();

    await pay(checkout, 'ADYEN_IDEAL');
    nextSessionOrder('order-2');
    closePopup();
    await answerRenewal(checkout);
    await until(() => onPaymentFail.mock.calls.length > 0);
    expect(
      requests.filter(r => r.endpoint === '/v1/checkout/create_client_session')
    ).toHaveLength(2);

    reply(
      '/v1/checkout/approve_payment',
      paymentData({ checkout_status: 'processing', order_id: 'order-2' })
    );
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'succeeded', order_id: 'order-2' })
    );
    const card = await pay(checkout, 'PAYMENT_CARD');
    expect(card.continuePaymentCreation).toHaveBeenCalledTimes(1);
    expect(approvedOrders()).toEqual(['order-1', 'order-2']);
    dispatch('primer:payment-success', {
      paymentMethodType: 'PAYMENT_CARD',
      payment: { id: 'pay-card', orderId: 'order-2' },
    });
    await until(() => onPaymentSuccess.mock.calls.length > 0);
    expect(onPaymentSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: 'order-2' })
    );
  });

  test('a failed renewal still ends the attempt as not completed and keeps the old session', async () => {
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'processing' })
    );
    const onPaymentFail = jest.fn();
    const { checkout } = await renderMethod(
      { onPaymentFail },
      PaymentMethod.ADYEN_IDEAL,
      idealMethods
    );
    const firstToken = checkout.getAttribute('client-token');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await pay(checkout, 'ADYEN_IDEAL');
    reply('/v1/checkout/create_client_session', { status: 'error' }, 500);
    closePopup();

    await until(() => onPaymentFail.mock.calls.length > 0);
    expect(onPaymentFail.mock.calls[0][0]).toMatchObject({
      message: 'The payment was not completed. Please try again.',
    });
    expect(checkout.getAttribute('client-token')).toBe(firstToken);
    warn.mockRestore();
  });

  test('a renewal that failed is repeated before the next payment, which the buyer then starts again', async () => {
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'processing' })
    );
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const onPaymentFail = jest.fn();
    const { checkout } = await renderMethod(
      { onPaymentFail },
      PaymentMethod.ADYEN_IDEAL,
      idealMethods
    );
    await pay(checkout, 'ADYEN_IDEAL');
    reply('/v1/checkout/create_client_session', { status: 'error' }, 500);
    closePopup();
    await until(() => onPaymentFail.mock.calls.length > 0);
    await flush();

    nextSessionOrder('order-2');
    const renewed = answerRenewal(checkout);
    const refused = await beginPayment(checkout, 'ADYEN_IDEAL');
    expect(refused.abortPaymentCreation).toHaveBeenCalledTimes(1);
    expect(refused.continuePaymentCreation).not.toHaveBeenCalled();
    await renewed;
    await until(() => onPaymentFail.mock.calls.length > 1);
    expect(onPaymentFail.mock.calls[1][0]).toMatchObject({
      message: 'The payment was not completed. Please try again.',
    });

    const retry = await pay(checkout, 'ADYEN_IDEAL');
    expect(retry.continuePaymentCreation).toHaveBeenCalledTimes(1);
    expect(approvedOrders()).toEqual(['order-1', 'order-2']);
    warn.mockRestore();
  });

  describe('while Billing does not answer', () => {
    /** Billing still reports the order as processing for the given number of polls, then goes silent. */
    function stopAnsweringAfter(answeredPolls: number) {
      reply(
        '/v1/checkout/order_status',
        paymentData({ checkout_status: 'processing' })
      );
      const respond = (global.fetch as jest.Mock).getMockImplementation()!;
      let polls = 0;
      (global.fetch as jest.Mock).mockImplementation(
        async (url: string, options: RequestInit) => {
          if (url.includes('/v1/checkout/order_status')) {
            polls += 1;
            if (polls === answeredPolls + 1) {
              reply('/v1/checkout/order_status', { status: 'error' }, 500);
            }
          }
          return respond(url, options);
        }
      );
    }

    async function closeUnanswered(answeredPolls = 0) {
      const onPaymentPending = jest.fn();
      const onPaymentFail = jest.fn();
      const onPaymentSuccess = jest.fn();
      const { interfaces, checkout } = await renderGroup(
        [
          [
            PaymentMethod.ADYEN_IDEAL,
            { onPaymentPending, onPaymentFail, onPaymentSuccess },
          ],
          [PaymentMethod.PAYMENT_CARD, {}],
        ],
        idealMethods
      );
      await pay(checkout, 'ADYEN_IDEAL');
      stopAnsweringAfter(answeredPolls);
      closePopup();
      await until(
        () =>
          onPaymentPending.mock.calls.length + onPaymentFail.mock.calls.length >
          0
      );
      expect(onPaymentPending).toHaveBeenCalledWith({ orderId: 'order-1' });
      expect(onPaymentFail).not.toHaveBeenCalled();
      const card = await beginPayment(checkout);
      expect(card.abortPaymentCreation).toHaveBeenCalledTimes(1);
      expect(
        requests.filter(
          r => r.endpoint === '/v1/checkout/create_client_session'
        )
      ).toHaveLength(1);
      return { interfaces, checkout, onPaymentFail, onPaymentSuccess };
    }

    test.each([
      ['from the start', 0],
      ['after the first poll', 1],
      ['only to the last poll', 4],
    ])(
      '%s, the order stays pending and is reported as paid once Billing answers',
      async (_when, answeredPolls) => {
        const { onPaymentSuccess, onPaymentFail } =
          await closeUnanswered(answeredPolls);
        reply(
          '/v1/checkout/order_status',
          paymentData({ checkout_status: 'succeeded' })
        );
        await until(() => onPaymentSuccess.mock.calls.length > 0);
        expect(onPaymentSuccess).toHaveBeenCalledWith({
          orderId: 'order-1',
          status: 'succeeded',
        });
        expect(onPaymentFail).not.toHaveBeenCalled();
      }
    );

    test('an order found unpaid later frees the methods in a new session', async () => {
      const { checkout, onPaymentFail } = await closeUnanswered();
      nextSessionOrder('order-2');
      const renewed = answerRenewal(checkout);
      reply(
        '/v1/checkout/order_status',
        paymentData({ checkout_status: 'cancelled' })
      );
      await until(() => onPaymentFail.mock.calls.length > 0);
      await renewed;
      await flush();
      const card = await pay(checkout);
      expect(card.continuePaymentCreation).toHaveBeenCalledTimes(1);
      expect(approvedOrders()).toEqual(['order-1', 'order-2']);
    });
  });

  test('the method re-rendered while the popup is open reports it closed and pays in a new session', async () => {
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'processing' })
    );
    const externalId = `user-${Math.random()}`;
    const first = await renderMethod(
      { externalId },
      PaymentMethod.ADYEN_IDEAL,
      idealMethods
    );
    const { checkout } = first;
    await pay(checkout, 'ADYEN_IDEAL');
    const onPaymentFail = jest.fn();
    await renderMethod(
      { externalId, onPaymentFail },
      PaymentMethod.ADYEN_IDEAL,
      idealMethods
    );
    await first.method.destroy?.();

    nextSessionOrder('order-2');
    closePopup();
    await answerRenewal(checkout);
    await until(() => onPaymentFail.mock.calls.length > 0);
    expect(onPaymentFail.mock.calls[0][0]).toMatchObject({
      message: 'The payment was not completed. Please try again.',
      orderId: 'order-1',
    });
    await flush();
    await pay(checkout, 'ADYEN_IDEAL');
    expect(approvedOrders()).toEqual(['order-1', 'order-2']);
  });

  test('a method destroyed while the new session is requested still moves the others to it', async () => {
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'processing' })
    );
    const { interfaces, checkout } = await renderGroup(
      [
        [PaymentMethod.ADYEN_IDEAL, {}],
        [PaymentMethod.PAYMENT_CARD, {}],
      ],
      idealMethods
    );
    await pay(checkout, 'ADYEN_IDEAL');
    const respond = (global.fetch as jest.Mock).getMockImplementation()!;
    let answer = () => {};
    const answered = new Promise<void>(resolve => (answer = resolve));
    let asked = false;
    (global.fetch as jest.Mock).mockImplementation(async (url, options) => {
      if (String(url).endsWith('/create_client_session')) {
        asked = true;
        await answered;
      }
      return respond(url, options);
    });
    nextSessionOrder('order-2');
    closePopup();
    await until(() => asked);
    await interfaces[0].destroy?.();

    const early = await beginPayment(checkout);
    expect(early.abortPaymentCreation).toHaveBeenCalledTimes(1);
    const token = checkout.getAttribute('client-token');
    answer();
    for (let i = 0; i < 20; i += 1) {
      await flush();
    }
    expect(checkout.getAttribute('client-token')).not.toBe(token);
    dispatch('primer:methods-update', idealMethods, false, checkout);
    await flush();

    await pay(checkout);
    expect(approvedOrders()).toEqual(['order-1', 'order-2']);
  });

  test('the new session keeps the metadata passed with the last price change', async () => {
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'processing' })
    );
    const { checkout, method } = await renderMethod(
      { meta: { source: 'page', plan: 'a' } },
      PaymentMethod.ADYEN_IDEAL,
      idealMethods
    );
    await (method as InitializedPaymentMethod).updatePrice('price-2', {
      plan: 'b',
    });
    await pay(checkout, 'ADYEN_IDEAL');
    closePopup();
    await answerRenewal(checkout);
    const sessions = requests.filter(
      r => r.endpoint === '/v1/checkout/create_client_session'
    );
    expect(sessions[1].body).toMatchObject({
      pp_ident: 'price-2',
      client_metadata: { source: 'page', plan: 'b' },
    });
  });

  describe('when the methods change during the check of a closed popup', () => {
    /** Holds back Billing's answers about the order until the test gives one. */
    function holdOrderStatus() {
      const respond = (global.fetch as jest.Mock).getMockImplementation()!;
      let release = () => {};
      const released = new Promise<void>(resolve => (release = resolve));
      (global.fetch as jest.Mock).mockImplementation(async (url, options) => {
        const response = respond(url, options);
        if (String(url).endsWith('/order_status')) {
          await released;
        }
        return response;
      });
      return release;
    }

    const node = () => document.createElement('div');

    test('the replacement reports the paid order, and the card pays nothing meanwhile', async () => {
      const { group, interfaces, checkout } = await renderGroup(
        [
          [PaymentMethod.ADYEN_IDEAL, {}],
          [PaymentMethod.PAYMENT_CARD, {}],
        ],
        idealMethods
      );
      await pay(checkout, 'ADYEN_IDEAL');
      const answer = holdOrderStatus();
      closePopup();
      await until(() => orderStatusRequests().length > 0);

      const onPaymentSuccess = jest.fn();
      rendered.push(
        await group.initMethod(PaymentMethod.ADYEN_IDEAL, node(), {
          onPaymentSuccess,
        })
      );
      await interfaces[0].destroy?.();
      const card = await beginPayment(checkout);
      expect(card.abortPaymentCreation).toHaveBeenCalledTimes(1);

      answer();
      await until(() => onPaymentSuccess.mock.calls.length > 0);
      expect(onPaymentSuccess).toHaveBeenCalledTimes(1);
      expect(onPaymentSuccess).toHaveBeenCalledWith({
        orderId: 'order-1',
        status: 'succeeded',
      });
    });

    test.each(['before the popup closed', 'during the check'])(
      'every method destroyed %s and rendered again: the order is settled and paid in a new session',
      async moment => {
        reply(
          '/v1/checkout/order_status',
          paymentData({ checkout_status: 'processing' })
        );
        const { group, interfaces, checkout } = await renderGroup(
          [[PaymentMethod.ADYEN_IDEAL, {}]],
          idealMethods
        );
        await pay(checkout, 'ADYEN_IDEAL');
        nextSessionOrder('order-2');
        if (moment === 'during the check') {
          const answer = holdOrderStatus();
          closePopup();
          await until(() => orderStatusRequests().length > 0);
          await interfaces[0].destroy?.();
          answer();
        } else {
          await interfaces[0].destroy?.();
          closePopup();
        }
        expect(document.querySelector('primer-checkout')).toBeNull();

        const onPaymentFail = jest.fn();
        const rendering = group.initMethod(PaymentMethod.ADYEN_IDEAL, node(), {
          onPaymentFail,
        });
        await until(() => document.querySelector('primer-checkout') !== null);
        const next = lastCheckout();
        dispatch('primer:ready', primerApi);
        dispatch('primer:methods-update', idealMethods);
        rendered.push(await rendering);

        const early = await beginPayment(next, 'ADYEN_IDEAL');
        expect(early.abortPaymentCreation).toHaveBeenCalledTimes(1);
        await answerRenewal(next);
        const notCompleted = () =>
          onPaymentFail.mock.calls.filter(
            ([error]) =>
              error.message ===
              'The payment was not completed. Please try again.'
          );
        await until(() => notCompleted().length > 0);
        await flush();
        expect(notCompleted()).toHaveLength(1);
        await pay(next, 'ADYEN_IDEAL');
        expect(approvedOrders()).toEqual(['order-1', 'order-2']);
      }
    );

    test('a payment refused during the check leaves the loader and the state to the check', async () => {
      const onLoaderChange = jest.fn();
      const onPaymentFail = jest.fn();
      const onPaymentSuccess = jest.fn();
      const { method, checkout } = await renderMethod(
        { onLoaderChange, onPaymentFail, onPaymentSuccess },
        PaymentMethod.ADYEN_IDEAL,
        idealMethods
      );
      await pay(checkout, 'ADYEN_IDEAL');
      const answer = holdOrderStatus();
      closePopup();
      await until(() => orderStatusRequests().length > 0);

      await beginPayment(checkout, 'ADYEN_IDEAL');
      await until(() => onPaymentFail.mock.calls.length > 0);
      expect(onLoaderChange).not.toHaveBeenCalledWith(false);
      await expect(
        (method as InitializedPaymentMethod).updatePrice('price-2')
      ).rejects.toThrow('Cannot update price while payment is processing');

      answer();
      await until(() => onPaymentSuccess.mock.calls.length > 0);
    });
  });

  describe('a page restored by the Back button from the bank page opened in its tab', () => {
    function leaveAndGoBack() {
      window.sessionStorage.setItem('primer:redirect-flow:pay-ideal', '{}');
      window.dispatchEvent(new Event('pagehide'));
      window.sessionStorage.clear();
      goBack();
    }

    function goBack() {
      window.dispatchEvent(
        Object.assign(new Event('pageshow'), { persisted: true })
      );
    }

    test('ends an unpaid attempt as not completed and pays in a new session', async () => {
      reply(
        '/v1/checkout/order_status',
        paymentData({ checkout_status: 'processing' })
      );
      const onPaymentFail = jest.fn();
      const onLoaderChange = jest.fn();
      const { checkout } = await renderMethod(
        { onPaymentFail, onLoaderChange },
        PaymentMethod.ADYEN_IDEAL,
        idealMethods
      );
      await pay(checkout, 'ADYEN_IDEAL');
      nextSessionOrder('order-2');
      const renewed = answerRenewal(checkout);
      leaveAndGoBack();
      await renewed;
      await until(() => onPaymentFail.mock.calls.length > 0);
      expect(onPaymentFail.mock.calls[0][0]).toMatchObject({
        message: 'The payment was not completed. Please try again.',
      });
      expect(onLoaderChange).toHaveBeenLastCalledWith(false);
      await pay(checkout, 'ADYEN_IDEAL');
      expect(approvedOrders()).toEqual(['order-1', 'order-2']);
    });

    test('reports a decline and still renews the session, whose flow never ended for Primer', async () => {
      reply(
        '/v1/checkout/order_status',
        paymentData({
          checkout_status: 'failed',
          failed_message_for_user: 'Declined by the bank',
        })
      );
      const onPaymentFail = jest.fn();
      const { checkout } = await renderMethod(
        { onPaymentFail },
        PaymentMethod.ADYEN_IDEAL,
        idealMethods
      );
      await pay(checkout, 'ADYEN_IDEAL');
      const renewed = answerRenewal(checkout);
      leaveAndGoBack();
      await renewed;
      await until(() => onPaymentFail.mock.calls.length > 0);
      expect(onPaymentFail.mock.calls[0][0]).toMatchObject({
        message: 'Declined by the bank',
      });
    });

    test('leaves a payment whose bank page is a popup alone, and stops listening once destroyed', async () => {
      const { checkout, method } = await renderMethod(
        {},
        PaymentMethod.ADYEN_IDEAL,
        idealMethods
      );
      await pay(checkout, 'ADYEN_IDEAL');
      window.dispatchEvent(new Event('pagehide'));
      goBack();
      await flush();
      expect(orderStatusRequests()).toHaveLength(0);

      const removed = jest.spyOn(window, 'removeEventListener');
      dispatch('primer:payment-success', {
        paymentMethodType: 'ADYEN_IDEAL',
        payment: { id: 'pay-ideal' },
      });
      await method.destroy?.();
      expect(removed.mock.calls.map(([type]) => type)).toEqual(
        expect.arrayContaining(['pagehide', 'pageshow'])
      );
      removed.mockRestore();
    });
  });

  test('a checkout destroyed while the session is renewed reports nothing', async () => {
    reply(
      '/v1/checkout/order_status',
      paymentData({ checkout_status: 'processing' })
    );
    const onPaymentFail = jest.fn();
    const { checkout, method } = await renderMethod(
      { onPaymentFail },
      PaymentMethod.ADYEN_IDEAL,
      idealMethods
    );

    await pay(checkout, 'ADYEN_IDEAL');
    nextSessionOrder('order-2');
    closePopup();
    const token = checkout.getAttribute('client-token');
    await until(() => checkout.getAttribute('client-token') !== token);
    await method.destroy?.();
    dispatch('primer:methods-update', idealMethods, false, checkout);
    await flush();
    await flush();

    expect(onPaymentFail).not.toHaveBeenCalled();
  });

  test('a payment finished just before the popup closed is reported as paid', async () => {
    const onPaymentSuccess = jest.fn();
    const onPaymentCancel = jest.fn();
    await renderMethod(
      { onPaymentSuccess, onPaymentCancel },
      PaymentMethod.ADYEN_IDEAL,
      idealMethods
    );

    await pay(lastCheckout(), 'ADYEN_IDEAL');
    closePopup();

    await until(() => onPaymentSuccess.mock.calls.length > 0);
    expect(onPaymentSuccess).toHaveBeenCalledWith({
      orderId: 'order-1',
      status: 'succeeded',
    });
    expect(onPaymentCancel).not.toHaveBeenCalled();
  });

  test('a payment the bank declined is reported with its decline', async () => {
    reply(
      '/v1/checkout/order_status',
      paymentData({
        checkout_status: 'failed',
        failed_message_for_user: 'Declined by the bank',
      })
    );
    const onPaymentFail = jest.fn();
    await renderMethod(
      { onPaymentFail },
      PaymentMethod.ADYEN_IDEAL,
      idealMethods
    );

    await pay(lastCheckout(), 'ADYEN_IDEAL');
    closePopup();

    await until(() => onPaymentFail.mock.calls.length > 0);
    expect(onPaymentFail.mock.calls[0][0]).toMatchObject({
      message: 'Declined by the bank',
    });
  });

  test('closing it before our backend approved the payment is a plain cancel', async () => {
    const onPaymentCancel = jest.fn();
    const onPaymentFail = jest.fn();
    await renderMethod(
      { onPaymentCancel, onPaymentFail },
      PaymentMethod.ADYEN_IDEAL,
      idealMethods
    );

    await beginPayment(lastCheckout(), 'ADYEN_IDEAL');
    closePopup();
    await flush();

    expect(onPaymentCancel).toHaveBeenCalledTimes(1);
    expect(onPaymentFail).not.toHaveBeenCalled();
    expect(orderStatusRequests()).toHaveLength(0);
  });
});

function startPayment(paymentMethodType: string) {
  const detail = {
    paymentMethodType,
    continuePaymentCreation: jest.fn(),
    abortPaymentCreation: jest.fn(),
  };
  dispatch('primer:payment-start', detail, true);
  return detail;
}

test('a payment Primer starts on its own (Enter in a card input) is checked against our fields too', async () => {
  const onPaymentFail = jest.fn();
  await renderCard({
    card: { cardholderName: { required: true } },
    onPaymentFail,
  });

  const start = startPayment('PAYMENT_CARD');
  await flush();
  expect(start.abortPaymentCreation).toHaveBeenCalledTimes(1);
  expect(start.continuePaymentCreation).not.toHaveBeenCalled();
  expect(onPaymentFail).not.toHaveBeenCalled();
});

test('the card form check does not hold back a wallet payment on the same page', async () => {
  await renderCard({
    externalId: 'same-customer',
    card: { cardholderName: { required: true } },
  });
  await renderMethod({ externalId: 'same-customer' }, PaymentMethod.GOOGLE_PAY);
  expect(document.querySelectorAll('primer-checkout')).toHaveLength(1);

  const start = startPayment('GOOGLE_PAY');
  await until(() => start.continuePaymentCreation.mock.calls.length > 0);
  expect(start.abortPaymentCreation).not.toHaveBeenCalled();
});

test('a re-rendered card form keeps its check after the old instance is destroyed', async () => {
  const first = await renderCard({ externalId: 'same-customer' });
  await renderCard({
    externalId: 'same-customer',
    card: { cardholderName: { required: true } },
  });
  await first.method.destroy?.();

  const start = startPayment('PAYMENT_CARD');
  await flush();
  expect(start.abortPaymentCreation).toHaveBeenCalledTimes(1);
});

test('a re-rendered method keeps paying after the old instance is destroyed', async () => {
  const first = await renderCard({ externalId: 'same-customer' });
  // The funnel mounts the new card form before it destroys the old one; both share the cached session.
  await renderCard({ externalId: 'same-customer' });
  expect(document.querySelectorAll('primer-checkout')).toHaveLength(1);
  await first.method.destroy?.();

  const { continuePaymentCreation, abortPaymentCreation } = await pay();
  expect(abortPaymentCreation).not.toHaveBeenCalled();
  expect(continuePaymentCreation).toHaveBeenCalledTimes(1);
  expect(requests.map(r => r.endpoint)).toContain(
    '/v1/checkout/approve_payment'
  );
});

test('a wallet sheet closed before any payment start leaves the loader alone', async () => {
  const onLoaderChange = jest.fn();
  const onPaymentCancel = jest.fn();
  await renderCard({ onLoaderChange, onPaymentCancel });

  dispatch('primer:payment-cancel', { paymentMethodType: 'PAYMENT_CARD' });
  expect(onPaymentCancel).toHaveBeenCalledTimes(1);
  expect(onLoaderChange).not.toHaveBeenCalledWith(true);

  await pay();
  expect(onLoaderChange).toHaveBeenLastCalledWith(true);
  dispatch('primer:payment-cancel', { paymentMethodType: 'PAYMENT_CARD' });
  expect(onLoaderChange).toHaveBeenLastCalledWith(false);
});

test('a wallet takes the loader only once its sheet is approved, and success is reported before the loader is released', async () => {
  const calls: string[] = [];
  const onLoaderChange = jest.fn((state: boolean) =>
    calls.push(`loader:${state}`)
  );
  const onPaymentSuccess = jest.fn(() => calls.push('success'));
  const onPaymentCancel = jest.fn(() => calls.push('cancel'));
  await renderMethod(
    { onLoaderChange, onPaymentSuccess, onPaymentCancel },
    PaymentMethod.GOOGLE_PAY
  );

  const abortPaymentCreation = jest.fn();
  dispatch(
    'primer:payment-start',
    {
      paymentMethodType: 'GOOGLE_PAY',
      continuePaymentCreation: jest.fn(),
      abortPaymentCreation,
    },
    true
  );
  await flush();
  dispatch('primer:payment-cancel', { paymentMethodType: 'GOOGLE_PAY' });
  expect(calls).toEqual(['cancel']);

  await pay(lastCheckout(), 'GOOGLE_PAY');
  expect(calls).toEqual(['cancel', 'loader:true']);
  dispatch('primer:payment-success', { paymentMethodType: 'GOOGLE_PAY' });
  await until(() => onPaymentSuccess.mock.calls.length > 0);
  expect(calls).toEqual(['cancel', 'loader:true', 'success', 'loader:false']);
});

test('a method Primer does not offer is reported as a render error, as in the legacy flow', async () => {
  const onRenderError = jest.fn();
  await expect(
    renderMethod({ onRenderError }, PaymentMethod.APPLE_PAY, [
      { type: 'PAYMENT_CARD' },
    ])
  ).rejects.toThrow();
  expect(onRenderError).toHaveBeenCalledWith(PaymentMethod.APPLE_PAY);
});

test('two checkouts on one page each handle only their own payment', async () => {
  const first = await renderCard({ externalId: 'customer-a' });
  const second = await renderCard({ externalId: 'customer-b' });
  expect(first.checkout).not.toBe(second.checkout);

  await pay(second.checkout);
  const approvals = requests.filter(
    r => r.endpoint === '/v1/checkout/approve_payment'
  );
  expect(approvals).toHaveLength(1);
  expect(approvals[0].body.client_token).toBe(
    second.checkout.getAttribute('client-token')
  );
});

test('a checkout that fails to initialize is not reused by the next attempt', async () => {
  const node = document.createElement('div');
  document.body.appendChild(node);
  const options = {
    orgId: 'org',
    baseUrl: 'https://billing.test',
    priceId: 'price-1',
    externalId: 'customer-broken',
  };
  const failing = Billing.initMethod(PaymentMethod.PAYMENT_CARD, node, options);
  while (!document.querySelector('primer-checkout')) {
    await flush();
  }
  const broken = lastCheckout();
  dispatch('primer:state-change', {
    primerJsError: { code: 'INITIALIZATION_ERROR' },
  });
  await expect(failing).rejects.toThrow();
  expect(broken.isConnected).toBe(false);

  const retry = await renderCard({ externalId: 'customer-broken' });
  expect(retry.checkout).not.toBe(broken);
});

test('a method re-rendered before approval leaves the payment to the instance that started it', async () => {
  const onFirstLoaderChange = jest.fn();
  await renderCard({
    externalId: 'same-customer',
    onLoaderChange: onFirstLoaderChange,
  });
  const first = rendered[rendered.length - 1];
  await beginPayment();

  const onSecondSuccess = jest.fn();
  await renderCard({
    externalId: 'same-customer',
    onPaymentSuccess: onSecondSuccess,
  });
  await first.destroy?.();

  await requestApproval();
  expect(
    requests.find(r => r.endpoint === '/v1/checkout/approve_payment')?.body
  ).toMatchObject({ order_id: 'order-1', payment_attempt_id: 'att-1' });

  dispatch('primer:payment-success', {
    paymentMethodType: 'PAYMENT_CARD',
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await flush();
  await flush();
  expect(onSecondSuccess).not.toHaveBeenCalled();
  expect(onFirstLoaderChange).toHaveBeenCalledWith(true);
});

test('a method re-rendered and destroyed as soon as the payment starts still approves it for the order it started with', async () => {
  reply('/v1/checkout/create_client_session', {
    status: 'success',
    data: {
      order_id: 'order-1',
      primer_sdk: 'checkout',
      tax_enabled: true,
      detected_country_code: 'DE',
    },
  });
  reply('/v1/checkout/recalculate_tax', {
    status: 'success',
    data: { amount_total: 1190, currency: 'eur' },
  });
  let remounting: Promise<void> | undefined;
  // The tax flush at payment start waits on the network, long enough for the page to remount the method.
  const respond = (global.fetch as jest.Mock).getMockImplementation()!;
  (global.fetch as jest.Mock).mockImplementation(
    async (url: string, options: RequestInit) => {
      if (url.includes('/v1/checkout/recalculate_tax')) {
        await remounting;
      }
      return respond(url, options);
    }
  );
  await renderCard({
    externalId: 'same-customer',
    onPaymentStarted: () => {
      const first = rendered[rendered.length - 1];
      remounting = renderCard({ externalId: 'same-customer' }).then(
        async () => {
          await first.destroy?.();
        }
      );
    },
  });
  await beginPayment();
  await remounting;

  await requestApproval();
  expect(
    requests.find(r => r.endpoint === '/v1/checkout/approve_payment')?.body
  ).toMatchObject({
    order_id: 'order-1',
    client_token: expect.any(String),
    payment_attempt_id: 'att-1',
  });
});

test('a method destroyed mid-payment before its replacement mounts still finishes the payment for its order', async () => {
  reply('/v1/checkout/create_client_session', {
    status: 'success',
    data: {
      order_id: 'order-1', primer_sdk: 'checkout',
      stripe_public_key: 'pk_test', airwallex_risk_enabled: true,
    },
  });
  const onLoaderChange = jest.fn();
  const onFirstSuccess = jest.fn();
  const { method: first, checkout: paying } = await renderCard({
    onLoaderChange,
    externalId: 'same-customer',
    onPaymentSuccess: onFirstSuccess,
  });
  await beginPayment(paying);
  const device = jest.mocked(loadAirwallexDeviceFingerprint).mock.calls.at(-1)?.[0];
  expect(device).toBeTruthy();
  expect(onLoaderChange).toHaveBeenLastCalledWith(true);
  onLoaderChange.mockClear();

  await first.destroy?.();
  rendered.splice(rendered.indexOf(first), 1);
  expect(paying.isConnected).toBe(true);

  const onSecondSuccess = jest.fn();
  await renderCard({
    externalId: 'same-customer',
    onPaymentSuccess: onSecondSuccess,
  });

  await requestApproval(paying);
  expect(
    requests.find(r => r.endpoint === '/v1/checkout/approve_payment')?.body
  ).toMatchObject({ order_id: 'order-1', payment_attempt_id: 'att-1' });

  dispatch(
    'primer:payment-success',
    {
      paymentMethodType: 'PAYMENT_CARD',
      payment: { id: 'pay-1', orderId: 'order-1' },
    },
    false,
    paying
  );
  await flush();
  await flush();
  expect(paying.isConnected).toBe(false);
  expect(onLoaderChange).not.toHaveBeenCalled();
  expect(requests.find(r => r.endpoint === '/v1/checkout/approve_payment')?.body.client_metadata)
    .toEqual({ radarSessionId: 'radar-A', airwallexDeviceId: device });
  expect(onFirstSuccess).not.toHaveBeenCalled();
  expect(onSecondSuccess).not.toHaveBeenCalled();
});

test('a payment that fails after its method was destroyed does not look up an order the instance no longer has', async () => {
  const { method, checkout: paying } = await renderCard();
  await pay(paying);
  await method.destroy?.();
  rendered.splice(rendered.indexOf(method), 1);
  const lookupsBefore = requests.filter(
    r => r.endpoint === '/v1/checkout/order_status'
  ).length;

  dispatch(
    'primer:payment-failure',
    { paymentMethodType: 'PAYMENT_CARD' },
    false,
    paying
  );
  await flush();
  await flush();

  expect(
    requests.filter(r => r.endpoint === '/v1/checkout/order_status')
  ).toHaveLength(lookupsBefore);
  expect(paying.isConnected).toBe(false);
});

test('a method re-rendered after approval still reports the outcome to the instance that paid', async () => {
  const onFirstSuccess = jest.fn();
  await renderCard({
    externalId: 'same-customer',
    onPaymentSuccess: onFirstSuccess,
  });
  await pay();

  const onSecondSuccess = jest.fn();
  const onSecondFail = jest.fn();
  await renderCard({
    externalId: 'same-customer',
    onPaymentSuccess: onSecondSuccess,
    onPaymentFail: onSecondFail,
  });

  dispatch('primer:payment-success', {
    paymentMethodType: 'PAYMENT_CARD',
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => onFirstSuccess.mock.calls.length > 0);
  expect(onSecondSuccess).not.toHaveBeenCalled();
  expect(onSecondFail).not.toHaveBeenCalled();
});

test('an order status request that fails is retried, and success waits for Billing to confirm', async () => {
  reply('/v1/checkout/order_status', { status: 'error', error: [] }, 500);
  const onPaymentSuccess = jest.fn();
  await renderCard({ onPaymentSuccess });

  await pay();
  dispatch('primer:payment-success', {
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(
    () =>
      requests.filter(r => r.endpoint === '/v1/checkout/order_status').length >=
      3
  );
  expect(onPaymentSuccess).not.toHaveBeenCalled();

  reply(
    '/v1/checkout/order_status',
    paymentData({ checkout_status: 'succeeded' })
  );
  await until(() => onPaymentSuccess.mock.calls.length > 0);
});

test('the price is locked from the moment a wallet sheet opens until the payment ends', async () => {
  reply('/v1/checkout/update_client_session', { status: 'success', data: {} });
  const onPaymentSuccess = jest.fn();
  const { method } = await renderMethod(
    { onPaymentSuccess },
    PaymentMethod.GOOGLE_PAY
  );
  const updatePrice = (method as InitializedPaymentMethod).updatePrice;
  const priceUpdates = () =>
    requests.filter(r => r.endpoint === '/v1/checkout/update_client_session')
      .length;

  await beginPayment(lastCheckout(), 'GOOGLE_PAY');
  await expect(updatePrice('price-2')).rejects.toThrow(
    'Cannot update price while payment is processing'
  );
  dispatch('primer:payment-cancel', { paymentMethodType: 'GOOGLE_PAY' });
  await updatePrice('price-2');
  expect(priceUpdates()).toBe(1);

  await beginPayment(lastCheckout(), 'GOOGLE_PAY');
  await requestApproval();
  await expect(updatePrice('price-3')).rejects.toThrow(
    'Cannot update price while payment is processing'
  );
  dispatch('primer:payment-success', { paymentMethodType: 'GOOGLE_PAY' });
  await until(() => onPaymentSuccess.mock.calls.length > 0);
  await updatePrice('price-3');
  expect(priceUpdates()).toBe(2);
});

test('the price stays locked while an order is pending', async () => {
  reply('/v1/checkout/update_client_session', { status: 'success', data: {} });
  reply(
    '/v1/checkout/order_status',
    paymentData({ checkout_status: 'processing' })
  );
  const onPaymentPending = jest.fn();
  const { method } = await renderMethod({ onPaymentPending });
  const updatePrice = (method as InitializedPaymentMethod).updatePrice;

  await pay();
  dispatch('primer:payment-success', { paymentMethodType: 'PAYMENT_CARD' });
  await until(() => onPaymentPending.mock.calls.length > 0);

  await expect(updatePrice('price-2')).rejects.toThrow(
    'Cannot update price while payment is processing'
  );
  expect(
    requests.filter(r => r.endpoint === '/v1/checkout/update_client_session')
  ).toHaveLength(0);
});

test('the default skin shows no success screen while an order is pending, and one outcome once it settles', async () => {
  for (const handler of Object.values(mockSkin)) {
    handler.mockClear();
  }
  orderStatusSequence(
    'processing',
    'processing',
    'processing',
    'processing',
    'succeeded'
  );
  const container = document.createElement('div');
  container.id = 'checkout';
  document.body.appendChild(container);
  configure({ baseUrl: 'https://billing.test', orgId: 'org' });
  const onPending = jest.fn();
  const creating = createCheckout({
    priceId: 'price-1',
    customer: { externalId: `user-${Math.random()}` },
    container: '#checkout',
    onPending,
  });
  await until(() => !!document.querySelector('primer-checkout'));
  dispatch('primer:ready', { refreshSession: jest.fn() });
  dispatch('primer:methods-update', [{ type: 'PAYMENT_CARD' }]);
  const checkout = await creating;
  rendered.push(checkout);

  await pay();
  dispatch('primer:payment-success', {
    payment: { id: 'pay-1', orderId: 'order-1' },
  });
  await until(() => onPending.mock.calls.length > 0);

  expect(mockSkin.onSuccess).not.toHaveBeenCalled();
  expect(mockSkin.onLoaderChange).toHaveBeenLastCalledWith(true);

  await until(() => mockSkin.onSuccess.mock.calls.length > 0);
  await flush();

  expect(mockSkin.onSuccess.mock.calls).toEqual([
    [{ orderId: 'order-1', status: 'succeeded' }],
  ]);
  expect(mockSkin.onPurchaseFailure).not.toHaveBeenCalled();
});

test('theme tokens from the skin are on the checkout element before the card inputs mount', async () => {
  const wrapper = new PrimerCheckoutWrapper({} as never);
  const container = document.createElement('div');
  document.body.appendChild(container);
  const rendering = wrapper.renderCheckout('token-theme', {} as never, {
    container,
    primerCheckoutTokens: {
      '--primer-color-text-outlined-default': '#f1f2f5',
    },
  });
  await until(() => !!document.querySelector('primer-checkout'));
  dispatch('primer:ready', primerApi);
  dispatch('primer:methods-update', [{ type: 'GOOGLE_PAY' }]);
  await rendering;

  expect(
    lastCheckout().style.getPropertyValue(
      '--primer-color-text-outlined-default'
    )
  ).toBe('#f1f2f5');
  await wrapper.destroy();
});

test.each([
  ['an iDEAL container', true],
  ['no iDEAL container', false],
])(
  'iDEAL from Primer is mounted as its payment method only with %s',
  async (_label, withContainer) => {
    const wrapper = new PrimerCheckoutWrapper({} as never);
    const container = document.createElement('div');
    const ideal = document.createElement('div');
    const paypal = document.createElement('div');
    document.body.append(container, ideal, paypal);
    const onMethodsAvailable = jest.fn();
    const rendering = wrapper.renderCheckout('token-ideal', {} as never, {
      container,
      paymentButtonElements: {
        paypal,
        googlePay: null,
        applePay: null,
        ideal: withContainer ? ideal : undefined,
      },
      onMethodsAvailable,
    });
    await until(() => !!document.querySelector('primer-checkout'));
    dispatch('primer:ready', primerApi);
    dispatch('primer:methods-update', [
      { type: 'PAYPAL' },
      { type: 'ADYEN_IDEAL' },
    ]);
    await rendering;

    const expected = withContainer
      ? [PaymentMethod.PAYPAL, PaymentMethod.ADYEN_IDEAL]
      : [PaymentMethod.PAYPAL];
    expect(onMethodsAvailable).toHaveBeenCalledWith(expected);
    expect(
      document.querySelectorAll('primer-payment-method[type="ADYEN_IDEAL"]')
    ).toHaveLength(withContainer ? 1 : 0);
    expect(
      ideal.querySelector('primer-payment-method[type="ADYEN_IDEAL"]') !== null
    ).toBe(withContainer);
    expect(
      paypal.querySelector('primer-payment-method[type="PAYPAL"]')
    ).not.toBeNull();
    await wrapper.destroy();
  }
);

test('iDEAL that Primer does not offer fails as unavailable without a crash report', async () => {
  const crashReport = jest.spyOn(errorImage, 'getErrorImage');
  const onRenderError = jest.fn();

  await expect(
    renderMethod({ onRenderError }, PaymentMethod.ADYEN_IDEAL, [
      { type: 'PAYMENT_CARD' },
    ])
  ).rejects.toBeInstanceOf(PaymentMethodUnavailableError);

  expect(onRenderError).toHaveBeenCalled();
  expect(crashReport).not.toHaveBeenCalled();
  crashReport.mockRestore();
});
