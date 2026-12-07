/**
 * @jest-environment jsdom
 */

import { configure, createCheckout } from '../src';
import PrimerWrapper from '../src/primer-wrapper';

jest.mock('../src/assets/loader/loader.html', () => ({
  __esModule: true,
  default: jest
    .requireActual('fs')
    .readFileSync(
      jest
        .requireActual('path')
        .join(__dirname, '../src/assets/loader/loader.html'),
      'utf8'
    ),
}));

jest.mock('../src/utils/primer-checkout-loader', () => ({
  loadPrimerCheckout: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/utils/primer-loader', () => ({
  loadPrimerSDK: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../src/primer-wrapper', () =>
  jest.fn().mockImplementation(() => ({
    ensurePrimerAvailable: jest.fn(),
    ensurePrimerLoaded: jest.fn().mockResolvedValue(undefined),
    renderCheckout: jest.fn().mockResolvedValue(undefined),
    destroy: jest.fn().mockResolvedValue(undefined),
    disableButtons: jest.fn(),
  }))
);

const integratorMarkup = `
  <form id="my-form">
    <div id="my-card-number"></div>
    <div id="my-expiry"></div>
    <div id="my-cvv"></div>
    <button id="my-pay">Pay</button>
  </form>
  <div id="my-paypal"></div>
  <div id="my-google-pay"></div>
  <div id="my-apple-pay"></div>`;

const selectors = {
  cardSelectors: {
    cardNumber: '#my-card-number',
    expiryDate: '#my-expiry',
    cvv: '#my-cvv',
    button: '#my-pay',
  },
  paymentButtonSelectors: {
    paypal: '#my-paypal',
    googlePay: '#my-google-pay',
    applePay: '#my-apple-pay',
  },
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function respondWithSession(data: Record<string, unknown>) {
  (global.fetch as jest.Mock).mockImplementation(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ status: 'success', data }),
  }));
}

beforeEach(() => {
  document.body.innerHTML = `<div id="checkout">${integratorMarkup}</div>`;
  configure({ orgId: 'org', baseUrl: 'https://billing.test' });
});

test('custom cardSelectors inside the container resolve to the integrator markup on a legacy session', async () => {
  respondWithSession({ client_token: 'token-legacy', order_id: 'order-1' });
  const cardNumber = document.querySelector('#my-card-number');
  const button = document.querySelector('#my-pay');

  const checkout = await createCheckout({
    priceId: 'price-1',
    customer: { externalId: `user-${Math.random()}`, email: 'a@b.test' },
    container: '#checkout',
    ...selectors,
  });

  const wrapper = (PrimerWrapper as unknown as jest.Mock).mock.results.at(
    -1
  )?.value;
  const options = wrapper.renderCheckout.mock.calls[0][2];
  expect(options.cardElements.cardNumber).toBe(cardNumber);
  expect(options.cardElements.button).toBe(button);
  expect(document.querySelector('#checkout #my-card-number')).toBe(cardNumber);
  expect(document.querySelector('.ff-sdk-loader-container')).toBeNull();

  await checkout.destroy();
});

test('custom cardSelectors inside the container resolve to the integrator markup on a Primer Checkout session', async () => {
  respondWithSession({
    client_token: 'token-checkout',
    order_id: 'order-2',
    primer_sdk: 'checkout',
  });
  const cardNumber = document.querySelector('#my-card-number');

  const creating = createCheckout({
    priceId: 'price-1',
    customer: { externalId: `user-${Math.random()}`, email: 'a@b.test' },
    container: '#checkout',
    ...selectors,
  });
  while (!document.querySelector('primer-checkout')) {
    await flush();
  }
  const primerCheckout = document.querySelector('primer-checkout');
  primerCheckout?.dispatchEvent(
    new CustomEvent('primer:ready', {
      detail: { refreshSession: jest.fn(), setCardholderName: jest.fn() },
      bubbles: true,
    })
  );
  primerCheckout?.dispatchEvent(
    new CustomEvent('primer:methods-update', {
      detail: [{ type: 'PAYMENT_CARD' }, { type: 'PAYPAL' }],
      bubbles: true,
    })
  );
  const checkout = await creating;

  expect(document.querySelector('#checkout #my-card-number')).toBe(cardNumber);
  expect(cardNumber?.querySelector('primer-input-card-number')).not.toBeNull();
  expect(
    document.querySelector('#my-paypal primer-payment-method[type="PAYPAL"]')
  ).not.toBeNull();
  expect(document.querySelector('primer-card-form #my-pay')).not.toBeNull();
  expect(document.querySelector('primer-card-form #my-paypal')).toBeNull();
  expect(document.querySelector('.ff-sdk-loader-container')).toBeNull();

  await checkout.destroy();
});

const flatMarkup = `
  <div id="my-card-number"></div>
  <div id="my-expiry"></div>
  <div id="my-cvv"></div>
  <button id="my-pay" type="submit">Pay</button>
  <div id="my-paypal"></div>
  <div id="my-google-pay"></div>
  <div id="my-apple-pay"></div>`;

async function openPrimerCheckout(
  externalId: string,
  cardSelectors = selectors.cardSelectors
) {
  respondWithSession({
    client_token: `token-${externalId}`,
    order_id: `order-${externalId}`,
    primer_sdk: 'checkout',
  });
  const creating = createCheckout({
    priceId: 'price-1',
    customer: { externalId, email: 'a@b.test' },
    container: '#checkout',
    cardSelectors,
    paymentButtonSelectors: selectors.paymentButtonSelectors,
  });
  while (!document.querySelector('primer-checkout')) {
    await flush();
  }
  const primerCheckout = document.querySelector('primer-checkout');
  primerCheckout?.dispatchEvent(
    new CustomEvent('primer:ready', {
      detail: { refreshSession: jest.fn(), setCardholderName: jest.fn() },
      bubbles: true,
    })
  );
  primerCheckout?.dispatchEvent(
    new CustomEvent('primer:methods-update', {
      detail: [{ type: 'PAYMENT_CARD' }, { type: 'PAYPAL' }],
      bubbles: true,
    })
  );
  return creating;
}

test('the card fields share the checkout container with the wallet mounts: the wallets stay outside the card form', async () => {
  document.body.innerHTML = `<div id="checkout">${flatMarkup}</div>`;

  const checkout = await openPrimerCheckout(`user-${Math.random()}`);

  expect(document.querySelector('primer-card-form #my-pay')).not.toBeNull();
  expect(document.querySelector('primer-card-form #my-paypal')).toBeNull();
  expect(
    document.querySelector('#my-paypal primer-payment-method[type="PAYPAL"]')
  ).not.toBeNull();

  await checkout.destroy();
});

test('destroy gives the integrator markup back, so a checkout opens on it again', async () => {
  document.body.innerHTML = `<div id="checkout">${flatMarkup}</div>`;
  const container = document.querySelector('#checkout') as HTMLElement;
  const original = container.innerHTML;

  const first = await openPrimerCheckout(`user-${Math.random()}`);
  await first.destroy();

  expect(container.innerHTML).toBe(original);
  expect(container.querySelector('#my-paypal')).not.toBeNull();
  expect(container.querySelector('#my-pay')?.getAttribute('type')).toBe(
    'submit'
  );

  const second = await openPrimerCheckout(`user-${Math.random()}`);
  expect(
    container.querySelector('#my-card-number primer-input-card-number')
  ).not.toBeNull();
  expect(container.querySelectorAll('primer-input-card-number')).toHaveLength(
    1
  );
  await second.destroy();
  expect(container.innerHTML).toBe(original);
});

test('structural card selectors resolve before the loader is added to the container', async () => {
  document.body.innerHTML = `<div id="checkout">${flatMarkup}</div>`;

  const checkout = await openPrimerCheckout(`user-${Math.random()}`, {
    ...selectors.cardSelectors,
    cardNumber: '#checkout > div:first-child',
  });

  expect(
    document.querySelector('#my-card-number primer-input-card-number')
  ).not.toBeNull();

  await checkout.destroy();
});

async function openCheckoutRequiring(
  session: Record<string, unknown>,
  callbacks: { onError: jest.Mock },
  card?: { cardholderName: { required: boolean } }
) {
  const externalId = `user-${Math.random()}`;
  respondWithSession({
    client_token: `token-${externalId}`,
    order_id: `order-${externalId}`,
    primer_sdk: 'checkout',
    ...session,
  });
  const creating = createCheckout({
    priceId: 'price-1',
    customer: { externalId, email: 'a@b.test' },
    container: '#checkout',
    ...selectors,
    ...(card ? { card } : {}),
    ...callbacks,
  });
  while (!document.querySelector('primer-checkout')) {
    await flush();
  }
  const primerCheckout = document.querySelector('primer-checkout')!;
  primerCheckout.dispatchEvent(
    new CustomEvent('primer:ready', {
      detail: { refreshSession: jest.fn(), setCardholderName: jest.fn() },
      bubbles: true,
    })
  );
  primerCheckout.dispatchEvent(
    new CustomEvent('primer:methods-update', {
      detail: [{ type: 'PAYMENT_CARD' }, { type: 'PAYPAL' }],
      bubbles: true,
    })
  );
  return { checkout: await creating, primerCheckout };
}

/** What Primer does on the integrator's pay button: payment start, and a failure event once the start is aborted. */
async function payWithPrimer(primerCheckout: Element) {
  const continuePaymentCreation = jest.fn();
  const abortPaymentCreation = jest.fn();
  primerCheckout.dispatchEvent(
    new CustomEvent('primer:payment-start', {
      detail: {
        paymentMethodType: 'PAYMENT_CARD',
        continuePaymentCreation,
        abortPaymentCreation,
      },
      cancelable: true,
      bubbles: true,
    })
  );
  await flush();
  primerCheckout.dispatchEvent(
    new CustomEvent('primer:payment-failure', {
      detail: { paymentMethodType: 'PAYMENT_CARD' },
      bubbles: true,
    })
  );
  await flush();
  await flush();
  return { continuePaymentCreation, abortPaymentCreation };
}

test('a postal code the payment requires but the markup has no field for is reported to the integrator once', async () => {
  const onError = jest.fn();
  const { checkout, primerCheckout } = await openCheckoutRequiring(
    { show_postal_code_field: true, detected_country_code: 'US' },
    { onError }
  );

  const start = await payWithPrimer(primerCheckout);

  expect(start.abortPaymentCreation).toHaveBeenCalled();
  expect(start.continuePaymentCreation).not.toHaveBeenCalled();
  const errors = onError.mock.calls.map(([error]) => error).filter(Boolean);
  expect(errors).toHaveLength(1);
  expect(errors[0].name).toBe('ConfigurationError');
  expect(errors[0].message).toBe(
    'This payment requires postalCode, but cardSelectors has no field for it'
  );

  await checkout.destroy();
});

test('a required cardholder name without a field in the markup is reported to the integrator', async () => {
  const onError = jest.fn();
  const { checkout, primerCheckout } = await openCheckoutRequiring(
    {},
    { onError },
    { cardholderName: { required: true } }
  );

  const start = await payWithPrimer(primerCheckout);

  expect(start.abortPaymentCreation).toHaveBeenCalled();
  const errors = onError.mock.calls.map(([error]) => error).filter(Boolean);
  expect(errors.map(error => error.message)).toEqual([
    'This payment requires cardholderName, but cardSelectors has no field for it',
  ]);

  await checkout.destroy();
});

test('a postal code field passed in cardSelectors is used, and a filled one lets the payment start', async () => {
  document.body.innerHTML = `<div id="checkout">${integratorMarkup}<input id="my-postal" /></div>`;
  const onError = jest.fn();
  const externalId = `user-${Math.random()}`;
  respondWithSession({
    client_token: `token-${externalId}`,
    order_id: `order-${externalId}`,
    primer_sdk: 'checkout',
    show_postal_code_field: true,
    detected_country_code: 'US',
  });
  const creating = createCheckout({
    priceId: 'price-1',
    customer: { externalId, email: 'a@b.test' },
    container: '#checkout',
    cardSelectors: { ...selectors.cardSelectors, postalCode: '#my-postal' },
    paymentButtonSelectors: selectors.paymentButtonSelectors,
    onError,
  });
  while (!document.querySelector('primer-checkout')) {
    await flush();
  }
  const primerCheckout = document.querySelector('primer-checkout')!;
  primerCheckout.dispatchEvent(
    new CustomEvent('primer:ready', {
      detail: { refreshSession: jest.fn(), setCardholderName: jest.fn() },
      bubbles: true,
    })
  );
  primerCheckout.dispatchEvent(
    new CustomEvent('primer:methods-update', {
      detail: [{ type: 'PAYMENT_CARD' }, { type: 'PAYPAL' }],
      bubbles: true,
    })
  );
  const checkout = await creating;
  const postal = document.querySelector('#my-postal') as HTMLInputElement;
  postal.value = '10001';
  postal.dispatchEvent(new Event('input', { bubbles: true }));

  const continuePaymentCreation = jest.fn();
  const abortPaymentCreation = jest.fn();
  primerCheckout.dispatchEvent(
    new CustomEvent('primer:payment-start', {
      detail: {
        paymentMethodType: 'PAYMENT_CARD',
        continuePaymentCreation,
        abortPaymentCreation,
      },
      cancelable: true,
      bubbles: true,
    })
  );
  while (
    !continuePaymentCreation.mock.calls.length &&
    !abortPaymentCreation.mock.calls.length
  ) {
    await flush();
  }

  expect(continuePaymentCreation).toHaveBeenCalled();
  expect(abortPaymentCreation).not.toHaveBeenCalled();
  expect(onError.mock.calls.map(([error]) => error).filter(Boolean)).toEqual(
    []
  );

  await checkout.destroy();
});
