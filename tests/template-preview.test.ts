/**
 * @jest-environment jsdom
 */

import { renderCheckoutTemplatePreview } from '../src';
import { PaymentMethod } from '../src/enums';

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

const { ADYEN_IDEAL, APPLE_PAY, GOOGLE_PAY, PAYPAL, PAYMENT_CARD } =
  PaymentMethod;

beforeEach(() => {
  document.body.innerHTML = '<div id="canvas"></div>';
  (global.fetch as jest.Mock | undefined)?.mockClear?.();
});

const canvas = () => document.getElementById('canvas') as HTMLElement;

test('tiles: a tile per method in order, the first selected, theme on the root, nothing clickable', async () => {
  await renderCheckoutTemplatePreview(canvas(), {
    template: 'tiles',
    methods: [PAYMENT_CARD, PAYPAL],
    theme: { mode: 'dark', borderRadius: 4 },
    texts: { methodCard: 'Karte' },
  });
  const root = canvas().querySelector<HTMLElement>('.ff-tpl');
  const tiles = [...root.querySelectorAll('.ff-tpl-tile.is-visible')].map(
    tile => tile.textContent
  );
  expect(tiles).toEqual(['Karte', 'PayPal']);
  expect(
    root.querySelectorAll('.ff-tpl-tile.is-visible svg.ff-tpl-icon')
  ).toHaveLength(2);
  expect(
    root
      .querySelector('.ff-tpl-tile--payment-card')
      .getAttribute('aria-selected')
  ).toBe('true');
  expect(root.classList.contains('ff-tpl--dark')).toBe(true);
  expect(root.style.getPropertyValue('--ff-radius')).toBe('4px');
  expect(root.hasAttribute('inert')).toBe(true);
  expect(root.classList.contains('is-loading')).toBe(false);
});

test('express: drawn wallet buttons and card fields with translated texts', async () => {
  await renderCheckoutTemplatePreview(canvas(), {
    template: 'express',
    methods: [APPLE_PAY, PAYMENT_CARD],
    texts: {
      orPayWithCard: 'oder mit Karte',
      cardNumber: 'Kartennummer',
      submit: 'Weiter',
    },
  });
  const root = canvas().querySelector<HTMLElement>('.ff-tpl');
  const applePay = root.querySelector('.ff-tpl-preview-wallet--apple-pay');
  expect(applePay.getAttribute('aria-label')).toBe('Continue with Apple Pay');
  expect(applePay.textContent).toBe('Continue with');
  expect(applePay.querySelector('svg.ff-tpl-wallet-logo')).not.toBeNull();
  expect(
    root.querySelector('.ff-tpl-method--google-pay').classList
  ).not.toContain('is-visible');
  expect(root.querySelector('.ff-tpl-divider span').textContent).toBe(
    'oder mit Karte'
  );
  expect(root.querySelector('.ff-tpl-submit span').textContent).toBe('Weiter');
  expect(root.textContent).toContain('Kartennummer');
  expect(root.querySelectorAll('.ff-tpl-preview-input')).toHaveLength(3);
  expect(root.querySelector('iframe')).toBeNull();
  expect(global.fetch as jest.Mock).not.toHaveBeenCalled();
});

test('wallet stand-ins show the words of the button type the checkout gets and the wordmark', async () => {
  await renderCheckoutTemplatePreview(canvas(), {
    template: 'express',
    methods: [APPLE_PAY, GOOGLE_PAY, PAYPAL, PAYMENT_CARD],
    applePay: { buttonType: 'plain' },
    googlePay: { buttonType: 'buy' },
  });
  const root = canvas().querySelector<HTMLElement>('.ff-tpl');
  const button = (key: string) =>
    root.querySelector(`.ff-tpl-preview-wallet--${key}`);
  const look = (key: string) => ({
    label: button(key).getAttribute('aria-label'),
    text: button(key).textContent,
    logos: button(key).querySelectorAll('svg.ff-tpl-wallet-logo').length,
  });
  expect(look('apple-pay')).toEqual({ label: 'Apple Pay', text: '', logos: 1 });
  expect(look('google-pay')).toEqual({
    label: 'Buy with Google Pay',
    text: 'Buy with',
    logos: 1,
  });
  expect(look('paypal')).toEqual({
    label: 'Pay with PayPal',
    text: 'Pay with',
    logos: 1,
  });
});

test('iDEAL is drawn as the iDEAL button the checkout shows, not as a wallet stand-in', async () => {
  await renderCheckoutTemplatePreview(canvas(), {
    template: 'express',
    methods: [ADYEN_IDEAL, PAYMENT_CARD],
    texts: { payWithIdeal: 'Betalen met iDEAL' },
  });
  const root = canvas().querySelector<HTMLElement>('.ff-tpl');
  const ideal = root.querySelector<HTMLButtonElement>(
    '.ff-tpl-method--adyen-ideal .ff-redirect-method-button'
  );
  expect(ideal.dataset.method).toBe(ADYEN_IDEAL);
  expect(ideal.querySelector('span').textContent).toBe('Betalen met iDEAL');
  expect(root.querySelector('.ff-tpl-preview-wallet')).toBeNull();
  expect(root.textContent).not.toContain('PayPal');
});

test('the cleanup removes the preview and two previews do not collide', async () => {
  document.body.innerHTML = '<div id="a"></div><div id="b"></div>';
  const a = document.getElementById('a');
  const b = document.getElementById('b');
  const removeA = await renderCheckoutTemplatePreview(a, {
    template: 'wallet-first',
    methods: [GOOGLE_PAY, PAYMENT_CARD],
  });
  await renderCheckoutTemplatePreview(b, {
    template: 'express',
    methods: [PAYMENT_CARD],
  });
  expect(a.querySelector('.ff-tpl--wallet-first')).not.toBeNull();
  expect(b.querySelector('.ff-tpl--express')).not.toBeNull();
  removeA();
  expect(a.querySelector('.ff-tpl')).toBeNull();
  expect(b.querySelector('.ff-tpl')).not.toBeNull();
});

test('classic has no preview', async () => {
  await expect(
    renderCheckoutTemplatePreview(canvas(), {
      template: 'classic' as never,
      methods: [PAYMENT_CARD],
    })
  ).rejects.toThrow('Classic has no template preview');
});
