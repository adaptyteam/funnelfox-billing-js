/**
 * @jest-environment jsdom
 */

import { Billing, configure, createCheckout } from '../src';
import { PaymentMethod } from '../src/enums';
import PrimerCheckoutWrapper from '../src/primer-checkout-wrapper';
import { loadAirwallexDeviceFingerprint } from '../src/utils/airwallex-loader';
import type { InitializedPaymentMethod, PaymentFailure } from '../src/types';
import { loadStripe } from '@stripe/stripe-js/pure';

jest.mock('@stripe/stripe-js/pure', () => ({
  loadStripe: jest.fn(async () => ({
    createRadarSession: async () => ({ radarSession: { id: 'radar-A' } }),
  })),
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
    APPROVE_PAYMENT_TIMEOUT_MS: 20,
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

test('an approval our backend does not answer resumes Primer with a message for the customer', async () => {
  (global.fetch as jest.Mock).mockImplementation(
    async (url: string, options: RequestInit) => {
      const endpoint = new URL(url).pathname.replace(/^\/org/, '');
      if (endpoint === '/v1/checkout/approve_payment') {
        return new Promise(() => {});
      }
      const json =
        endpoint === '/v1/checkout/create_client_session'
          ? {
              status: 'success',
              data: {
                order_id: 'order-1',
                primer_sdk: 'checkout',
                client_token: `token-${++tokens}`,
              },
            }
          : replies[endpoint]?.body || {};
      requests.push({
        endpoint,
        body: JSON.parse((options.body as string) || '{}'),
      });
      return { ok: true, status: 200, json: async () => json } as Response;
    }
  );
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentFail });

  const { continueFlow } = await pay();
  expect(continueFlow).toHaveBeenCalledTimes(1);
  dispatch('primer:payment-failure', { error: { code: 'PAYMENT_FAILED' } });
  await until(() => onPaymentFail.mock.calls.length > 0);

  expect(onPaymentFail.mock.calls[0][0].message).toBe(
    'The payment could not be completed. Please try again.'
  );
});

function holdApprovals(orderStatuses: Record<string, unknown> = {}) {
  const pending: Array<(order: string) => void> = [];
  (global.fetch as jest.Mock).mockImplementation(
    async (url: string, options: RequestInit) => {
      const endpoint = new URL(url).pathname.replace(/^\/org/, '');
      const body = JSON.parse((options.body as string) || '{}');
      requests.push({ endpoint, body });
      if (endpoint === '/v1/checkout/approve_payment') {
        return new Promise<Response>(resolve => {
          pending.push(order =>
            resolve({
              ok: true,
              status: 200,
              json: async () =>
                paymentData({ order_id: order, checkout_status: 'processing' }),
            } as Response)
          );
        });
      }
      const json =
        endpoint === '/v1/checkout/create_client_session'
          ? {
              status: 'success',
              data: {
                order_id: 'order-1',
                primer_sdk: 'checkout',
                client_token: `token-${++tokens}`,
              },
            }
          : endpoint === '/v1/checkout/order_status' &&
              orderStatuses[body.order_id]
            ? orderStatuses[body.order_id]
            : replies[endpoint]?.body || {};
      return { ok: true, status: 200, json: async () => json } as Response;
    }
  );
  return pending;
}

async function failWhileApproving() {
  await beginPayment();
  dispatch('primer:payment-approval-required', {
    paymentAttemptId: 'att-1',
    continueFlow: jest.fn().mockResolvedValue(undefined),
  });
  await until(() =>
    requests.some(r => r.endpoint === '/v1/checkout/approve_payment')
  );
  dispatch('primer:payment-failure', { error: { code: 'PAYMENT_FAILED' } });
}

test('Primer giving up on an attempt our backend has not answered tells the customer to try again', async () => {
  holdApprovals();
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentFail });

  await failWhileApproving();
  await until(() => onPaymentFail.mock.calls.length > 0);

  expect(onPaymentFail.mock.calls[0][0].message).toBe(
    'The payment could not be completed. Please try again.'
  );
});

test('a late answer for an attempt Primer has ended does not repoint the next attempt to its order', async () => {
  const approvals = holdApprovals();
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentFail });

  await failWhileApproving();
  await until(() => onPaymentFail.mock.calls.length > 0);
  approvals[0]('order-late');
  await flush();

  await beginPayment();
  dispatch('primer:payment-approval-required', {
    paymentAttemptId: 'att-2',
    continueFlow: jest.fn().mockResolvedValue(undefined),
  });
  await until(
    () =>
      requests.filter(r => r.endpoint === '/v1/checkout/approve_payment')
        .length === 2
  );
  const approvalsSent = requests.filter(
    r => r.endpoint === '/v1/checkout/approve_payment'
  );
  expect(approvalsSent[1].body.order_id).toBe('order-1');
});

test('a retry settles a payment Primer created against the order its approval answer names, not the declined one', async () => {
  const approvals = holdApprovals({
    'order-1': paymentData({
      order_id: 'order-1',
      checkout_status: 'failed',
      failed_message_for_user: 'Your card was declined.',
    }),
    'order-2': paymentData({
      order_id: 'order-2',
      checkout_status: 'succeeded',
    }),
  });
  const onPaymentSuccess = jest.fn();
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentSuccess, onPaymentFail });

  await beginPayment();
  const firstContinueFlow = jest.fn().mockResolvedValue(undefined);
  dispatch('primer:payment-approval-required', {
    paymentAttemptId: 'att-1',
    continueFlow: firstContinueFlow,
  });
  await until(() => approvals.length === 1);
  approvals[0]('order-1');
  await until(() => firstContinueFlow.mock.calls.length > 0);
  dispatch('primer:payment-failure', { error: { code: 'PAYMENT_FAILED' } });
  await until(() => onPaymentFail.mock.calls.length > 0);

  await beginPayment();
  dispatch('primer:payment-approval-required', {
    paymentAttemptId: 'att-2',
    continueFlow: jest.fn().mockResolvedValue(undefined),
  });
  await until(() => approvals.length === 2);
  const retryStart = requests.length;
  dispatch('primer:payment-failure', {
    error: { code: 'PAYMENT_FAILED' },
    payment: { id: 'pay-2' },
  });
  await flush();
  approvals[1]('order-2');
  await until(() => onPaymentSuccess.mock.calls.length > 0);

  expect(onPaymentFail).toHaveBeenCalledTimes(1);
  expect(onPaymentSuccess.mock.calls).toEqual([
    [{ orderId: 'order-2', status: 'succeeded' }],
  ]);
  const polledOrders = requests
    .slice(retryStart)
    .filter(r => r.endpoint === '/v1/checkout/order_status')
    .map(r => r.body.order_id);
  expect(polledOrders).toEqual(['order-2']);
});

test('an attempt that ends while the fraud signals load sends no approval', async () => {
  let loadRadar: (stripe: unknown) => void = () => {};
  (loadStripe as jest.Mock).mockReturnValueOnce(
    new Promise(resolve => {
      loadRadar = resolve;
    })
  );
  reply('/v1/checkout/create_client_session', {
    status: 'success',
    data: {
      order_id: 'order-1',
      primer_sdk: 'checkout',
      stripe_public_key: 'pk_test',
    },
  });
  const onPaymentFail = jest.fn();
  await renderCard({ onPaymentFail });

  await beginPayment();
  const continueFlow = jest.fn().mockResolvedValue(undefined);
  dispatch('primer:payment-approval-required', {
    paymentAttemptId: 'att-1',
    continueFlow,
  });
  await flush();
  dispatch('primer:payment-failure', { error: { code: 'PAYMENT_FAILED' } });
  await until(() => onPaymentFail.mock.calls.length > 0);
  loadRadar({
    createRadarSession: async () => ({ radarSession: { id: 'radar-1' } }),
  });
  await until(() => continueFlow.mock.calls.length > 0);

  expect(requests.map(r => r.endpoint)).not.toContain(
    '/v1/checkout/approve_payment'
  );
});

test('the checkout waits for an unanswered approval until Primer has closed the attempt', () => {
  const { APPROVE_PAYMENT_TIMEOUT_MS, PRIMER_APPROVAL_WINDOW_MS } =
    jest.requireActual('../src/constants');
  expect(PRIMER_APPROVAL_WINDOW_MS).toBe(90000);
  expect(APPROVE_PAYMENT_TIMEOUT_MS).toBeGreaterThan(PRIMER_APPROVAL_WINDOW_MS);
});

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
