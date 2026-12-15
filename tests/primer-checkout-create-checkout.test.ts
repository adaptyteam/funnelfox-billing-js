/**
 * @jest-environment jsdom
 */

import { configure, createCheckout, getAvailablePaymentMethods } from '../src';
import { loadPrimerSDK } from '../src/utils/primer-loader';
import type { CheckoutConfig } from '../src/types';

jest.mock('../src/utils/primer-checkout-loader', () => ({
  loadPrimerCheckout: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/utils/primer-loader', () => ({
  loadPrimerSDK: jest.fn().mockResolvedValue(undefined),
}));

// The default skin's layout: wallet containers and the card form container side by side.
jest.mock('../src/skins/default', () => ({
  __esModule: true,
  default: jest.fn(async (checkoutConfig: CheckoutConfig) => {
    const container = document.querySelector(
      checkoutConfig.container
    ) as HTMLElement;
    container.innerHTML = `
      <div id="wallets"><div id="googlePayButton"></div><div id="paypalButton"></div><div id="applePayButton"></div></div>
      <div class="ff-card-form-container" id="cardForm">
        <div class="loader-container"><div class="loader"></div></div>
        <label for="cardNumberInput">Card number</label><div id="cardNumberInput"></div>
        <div id="expiryInput"></div><div id="cvvInput"></div>
        <input id="cardHolderInput" />
        <button id="submitButton">Pay</button>
      </div>`;
    const find = (selector: string) =>
      container.querySelector(selector) as HTMLElement;
    const noop = () => undefined;
    return {
      init: async () => undefined,
      renderCardForm: noop,
      getCardInputElements: noop,
      onLoaderChange: noop,
      onError: noop,
      onStatusChange: noop,
      onSuccess: noop,
      onDestroy: noop,
      onInputError: noop,
      onMethodRender: noop,
      onStartPurchase: noop,
      onPurchaseFailure: noop,
      onPurchaseCompleted: noop,
      onMethodsAvailable: noop,
      getCheckoutOptions: () => ({
        cardElements: {
          cardNumber: find('#cardNumberInput'),
          expiryDate: find('#expiryInput'),
          cvv: find('#cvvInput'),
          cardholderName: find('#cardHolderInput'),
          button: find('#submitButton'),
        },
        paymentButtonElements: {
          paypal: find('#paypalButton'),
          googlePay: find('#googlePayButton'),
          applePay: find('#applePayButton'),
        },
      }),
    };
  }),
}));

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** Primer Checkout dispatches its lifecycle events on the `<primer-checkout>` element. */
function dispatch(type: string, detail?: unknown) {
  document
    .querySelector('primer-checkout')
    ?.dispatchEvent(new CustomEvent(type, { detail, bubbles: true }));
}

beforeEach(() => {
  document.body.innerHTML = '<div id="checkout"></div>';
  (global.fetch as jest.Mock).mockImplementation(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      status: 'success',
      data: {
        client_token: 'token-cc',
        order_id: 'order-cc',
        primer_sdk: 'checkout',
      },
    }),
  }));
});

test('createCheckout on a Primer Checkout session never loads the legacy SDK and keeps wallets outside the card form', async () => {
  configure({ orgId: 'org', baseUrl: 'https://billing.test' });
  const creating = createCheckout({
    priceId: 'price-1',
    customer: {
      externalId: `user-${Math.random()}`,
      email: 'buyer@example.com',
    },
    container: '#checkout',
  });
  while (!document.querySelector('primer-checkout')) {
    await flush();
  }
  dispatch('primer:ready', {
    refreshSession: jest.fn(),
    setCardholderName: jest.fn(),
  });
  dispatch('primer:methods-update', [
    { type: 'PAYMENT_CARD' },
    { type: 'GOOGLE_PAY' },
    { type: 'PAYPAL' },
  ]);
  const checkout = await creating;

  expect(loadPrimerSDK).not.toHaveBeenCalled();
  const cardForm = document.querySelector(
    '#cardForm primer-card-form'
  ) as HTMLElement;
  expect(
    cardForm.querySelector('#cardNumberInput > primer-input-card-number')
  ).not.toBeNull();
  expect(cardForm.querySelector('#submitButton')?.getAttribute('type')).toBe(
    'button'
  );
  expect(cardForm.querySelector('#wallets')).toBeNull();
  expect(
    document.querySelector(
      '#googlePayButton primer-payment-method[type="GOOGLE_PAY"]'
    )
  ).not.toBeNull();
  expect(
    document.querySelector('#paypalButton primer-payment-method[type="PAYPAL"]')
  ).not.toBeNull();

  await checkout.destroy();
});

async function flushUntil(check: () => boolean) {
  const deadline = Date.now() + 2000;
  while (!check() && Date.now() < deadline) {
    await flush();
  }
}

async function payByCard(outcome: 'success' | 'failure') {
  configure({ orgId: 'org', baseUrl: 'https://billing.test' });
  const creating = createCheckout({
    priceId: 'price-1',
    customer: {
      externalId: `user-${Math.random()}`,
      email: 'buyer@example.com',
    },
    container: '#checkout',
  });
  while (!document.querySelector('primer-checkout')) {
    await flush();
  }
  dispatch('primer:ready', {
    refreshSession: jest.fn(),
    setCardholderName: jest.fn(),
  });
  dispatch('primer:methods-update', [{ type: 'PAYMENT_CARD' }]);
  const checkout = await creating;

  const formRoot = document.querySelector('#cardForm') as HTMLElement;
  // Primer renders the provider's content only while no payment is done; the loader must not go with it.
  expect(formRoot.querySelector(':scope > .loader-container')).not.toBeNull();
  expect(
    formRoot.querySelector('primer-card-form .loader-container')
  ).toBeNull();

  formRoot.style.minHeight = '40px';
  const realGetComputedStyle = window.getComputedStyle;
  jest
    .spyOn(window, 'getComputedStyle')
    .mockImplementation((element, pseudo) =>
      element === formRoot
        ? ({ height: '320px' } as CSSStyleDeclaration)
        : realGetComputedStyle(element, pseudo)
    );
  const continuePaymentCreation = jest.fn();
  dispatch('primer:payment-start', {
    paymentMethodType: 'PAYMENT_CARD',
    continuePaymentCreation,
    abortPaymentCreation: jest.fn(),
  });
  while (!continuePaymentCreation.mock.calls.length) {
    await flush();
  }
  expect(formRoot.style.minHeight).toBe('40px');
  const continueFlow = jest.fn().mockResolvedValue(undefined);
  dispatch('primer:payment-approval-required', {
    paymentAttemptId: 'att-1',
    continueFlow,
  });
  while (!continueFlow.mock.calls.length) {
    await flush();
  }
  expect(formRoot.style.minHeight).toBe('320px');

  if (outcome === 'success') {
    dispatch('primer:payment-success', {
      paymentMethodType: 'PAYMENT_CARD',
      payment: { id: 'pay-1' },
    });
  } else {
    dispatch('primer:payment-failure', {
      paymentMethodType: 'PAYMENT_CARD',
      error: { code: 'PAYMENT_FAILED' },
    });
  }
  return { checkout, formRoot };
}

test('the card form keeps its size and its loader while Billing confirms a payment Primer already hid, then gives back its own min-height', async () => {
  const checkoutStatus: { value: string } = { value: 'processing' };
  (global.fetch as jest.Mock).mockImplementation(async (url: string) => ({
    ok: true,
    status: 200,
    json: async () => ({
      status: 'success',
      data: {
        client_token: 'token-cc',
        order_id: 'order-cc',
        primer_sdk: 'checkout',
        ...(url.includes('order_status')
          ? { checkout_status: checkoutStatus.value }
          : {}),
      },
    }),
  }));
  const { checkout, formRoot } = await payByCard('success');
  for (let i = 0; i < 20; i += 1) {
    await flush();
  }
  expect(formRoot.style.minHeight).toBe('320px');

  checkoutStatus.value = 'succeeded';
  await flushUntil(() => formRoot.style.minHeight !== '320px');
  expect(formRoot.style.minHeight).toBe('40px');
  await checkout.destroy();
});

test('the card form lets go of its size after a failed payment, so the form takes another card', async () => {
  const { checkout, formRoot } = await payByCard('failure');
  await flushUntil(() => formRoot.style.minHeight !== '320px');
  expect(formRoot.style.minHeight).toBe('40px');
  await checkout.destroy();
});

test('texts and locale reach Primer Checkout: hosted input placeholders, aria labels and its locale option', async () => {
  configure({ orgId: 'org', baseUrl: 'https://billing.test' });
  const creating = createCheckout({
    priceId: 'price-1',
    customer: {
      externalId: `user-${Math.random()}`,
      email: 'buyer@example.com',
    },
    container: '#checkout',
    locale: 'de',
    texts: {
      cardNumber: 'Kartennummer',
      cardNumberPlaceholder: '0000 0000 0000 0000',
      expiryPlaceholder: 'MM/JJ',
      cvvAria: 'Prüfnummer',
    },
  });
  while (!document.querySelector('primer-checkout')) {
    await flush();
  }
  const primerCheckout = document.querySelector('primer-checkout') as
    | (HTMLElement & { options: { locale?: string } })
    | null;
  expect(primerCheckout?.options.locale).toBe('de');
  dispatch('primer:ready', {
    refreshSession: jest.fn(),
    setCardholderName: jest.fn(),
  });
  dispatch('primer:methods-update', [{ type: 'PAYMENT_CARD' }]);
  const checkout = await creating;

  const cardNumber = document.querySelector('primer-input-card-number');
  expect(cardNumber?.getAttribute('placeholder')).toBe('0000 0000 0000 0000');
  expect(cardNumber?.getAttribute('aria-label')).toBe('Kartennummer');
  expect(
    document
      .querySelector('primer-input-card-expiry')
      ?.getAttribute('placeholder')
  ).toBe('MM/JJ');
  const cvv = document.querySelector('primer-input-cvv');
  expect(cvv?.getAttribute('placeholder')).toBe('123');
  expect(cvv?.getAttribute('aria-label')).toBe('Prüfnummer');

  await checkout.destroy();
});

async function availableMethods(
  primerMethods: { type: string }[],
  countryCode?: string
) {
  const loading = getAvailablePaymentMethods({
    orgId: 'org',
    baseUrl: 'https://billing.test',
    countryCode,
  });
  while (!document.querySelector('primer-checkout')) {
    await flush();
  }
  dispatch('primer:methods-update', primerMethods);
  return loading;
}

test('getAvailablePaymentMethods on a Primer Checkout org reads the methods from Primer Checkout and removes it', async () => {
  await expect(
    availableMethods([
      { type: 'PAYMENT_CARD' },
      { type: 'GOOGLE_PAY' },
      { type: 'KLARNA' },
    ])
  ).resolves.toEqual(['GOOGLE_PAY', 'PAYMENT_CARD']);
  expect(loadPrimerSDK).not.toHaveBeenCalled();
  expect(document.querySelector('primer-checkout')).toBeNull();
});

test('Apple Pay is offered only where the browser has it natively, and then replaces Google Pay, as in checkout-web v2', async () => {
  const primerMethods = [
    { type: 'PAYMENT_CARD' },
    { type: 'APPLE_PAY' },
    { type: 'GOOGLE_PAY' },
  ];
  await expect(availableMethods(primerMethods)).resolves.toEqual([
    'GOOGLE_PAY',
    'PAYMENT_CARD',
  ]);

  const page = window as unknown as { ApplePaySession?: unknown };
  // Apple's JS SDK, loaded by Primer Checkout, defines this class in Chrome for its QR code flow.
  page.ApplePaySession = class {
    static canMakePayments() {
      return true;
    }
  };
  try {
    await expect(availableMethods(primerMethods)).resolves.toEqual([
      'GOOGLE_PAY',
      'PAYMENT_CARD',
    ]);
    // A browser's own class: Safari and iOS.
    const nativeCanMakePayments = () => true;
    page.ApplePaySession = Object.assign(
      Function.prototype.bind.call(() => undefined, null),
      {
        canMakePayments: nativeCanMakePayments,
      }
    );
    await expect(availableMethods(primerMethods)).resolves.toEqual([
      'APPLE_PAY',
      'PAYMENT_CARD',
    ]);
  } finally {
    delete page.ApplePaySession;
  }
});

test('getAvailablePaymentMethods sends the requested country in the wire format Billing reads', async () => {
  await availableMethods([{ type: 'PAYMENT_CARD' }], 'DE');
  const [url, request] = (global.fetch as jest.Mock).mock.calls[0];
  expect(new URL(url).pathname).toBe(
    '/org/v1/checkout/create_simple_client_session'
  );
  expect(JSON.parse(request.body)).toEqual({
    region: 'default',
    integration_type: 'primer',
    country_code: 'DE',
  });
});
