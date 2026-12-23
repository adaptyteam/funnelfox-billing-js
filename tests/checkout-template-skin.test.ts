/**
 * @jest-environment jsdom
 */

import createTemplateSkin, {
  TemplateSkin,
  formatAmount,
  resolveMethodOrder,
} from '../src/skins/templates';
import {
  contrastText,
  resolveTheme,
  themeCardInputStyle,
} from '../src/skins/templates/theme';
import { isTemplateSkin } from '../src/skins/template-names';
import { PaymentMethod } from '../src/enums';
import { resolveTexts } from '../src/texts';
import type { CheckoutConfig, CheckoutTemplate } from '../src/types';

// The real card skin renders HTML templates, which are stubbed out in Jest; use a minimal stand-in.
jest.mock('../src/skins/card', () => ({
  __esModule: true,
  default: class FakeCardSkin {
    el: HTMLElement;
    onInputError = jest.fn();
    constructor(el: HTMLElement) {
      this.el = el;
      el.style.display = 'none';
    }
    init() {
      this.el.insertAdjacentHTML(
        'afterbegin',
        '<div id="cardNumberInput"></div><div id="expiryInput"></div>' +
          '<div id="cvvInput"><svg><defs><clipPath id="clip0_0_1"></clipPath></defs><g clip-path="url(#clip0_0_1)"></g></svg></div>' +
          '<label for="cardHolderInput">Cardholder</label><input id="cardHolderInput">'
      );
    }
    getCardInputElements() {
      return {
        cardNumber: this.el.querySelector('#cardNumberInput'),
        expiryDate: this.el.querySelector('#expiryInput'),
        cvv: this.el.querySelector('#cvvInput'),
        cardholderName: this.el.querySelector('#cardHolderInput'),
      };
    }
    getCheckoutOptions() {
      return { cardElements: this.getCardInputElements() };
    }
    onMethodRender() {
      this.el.style.display = 'block';
    }
  },
}));

const { APPLE_PAY, GOOGLE_PAY, PAYPAL, PAYMENT_CARD } = PaymentMethod;

async function mount(
  template: CheckoutTemplate,
  extra: Partial<CheckoutConfig> = {},
  containerId = 'checkout'
) {
  const container = document.createElement('div');
  container.id = containerId;
  document.body.appendChild(container);
  const skin = (await createTemplateSkin({
    priceId: 'p',
    customer: { externalId: 'u' },
    container: `#${containerId}`,
    template,
    ...extra,
  } as CheckoutConfig)) as TemplateSkin;
  const root = container.querySelector<HTMLElement>('.ff-tpl');
  return { skin, root, container };
}

const visible = (root: HTMLElement, selector: string) =>
  root.querySelector(selector)?.classList.contains('is-visible');

describe('template names', () => {
  test('only express, wallet-first and tiles are template skins', () => {
    expect(isTemplateSkin('express')).toBe(true);
    expect(isTemplateSkin('wallet-first')).toBe(true);
    expect(isTemplateSkin('tiles')).toBe(true);
    expect(isTemplateSkin('classic')).toBe(false);
    expect(isTemplateSkin(undefined)).toBe(false);
    expect(isTemplateSkin('Express')).toBe(false);
  });
});

describe('theme', () => {
  test('defaults: light, 12px radius, black accent with white text', () => {
    const t = resolveTheme();
    expect(t).toMatchObject({
      mode: 'light',
      radius: 12,
      accent: '#111111',
      accentContrast: '#ffffff',
    });
  });

  test('dark mode switches the palette and keeps a readable accent', () => {
    const t = resolveTheme({ mode: 'dark' });
    expect(t.mode).toBe('dark');
    expect(t.accent).toBe('#ffffff');
    expect(t.accentContrast).toBe('#111111');
  });

  test('radius is clamped to 0..28 and ignores junk', () => {
    expect(resolveTheme({ borderRadius: -5 }).radius).toBe(0);
    expect(resolveTheme({ borderRadius: 99 }).radius).toBe(28);
    expect(resolveTheme({ borderRadius: NaN }).radius).toBe(12);
  });

  test('accent text color follows the accent brightness', () => {
    expect(contrastText('#ffd400')).toBe('#111111');
    expect(contrastText('#1f9d63')).toBe('#ffffff');
    expect(contrastText('#fff')).toBe('#111111');
    expect(contrastText('rebeccapurple')).toBe('#ffffff');
  });

  test('a non-hex accent falls back to the default accent', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      resolveTheme({ accentColor: 'url(https://example.com/x)' }).accent
    ).toBe('#111111');
    expect(resolveTheme({ accentColor: 'nonsense', mode: 'dark' }).accent).toBe(
      '#ffffff'
    );
    expect(resolveTheme({ accentColor: ' #3A47D5 ' }).accent).toBe('#3A47D5');
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  test('card input style carries the theme into Primer hosted inputs', () => {
    const style = themeCardInputStyle(
      resolveTheme({ accentColor: '#3a47d5', borderRadius: 20 })
    );
    expect(style.input.base).toMatchObject({
      borderRadius: '20px',
      height: '48px',
      focus: { borderColor: '#3a47d5' },
    });
  });
});

describe('method order', () => {
  test('keeps the client order and hides methods the client left out', () => {
    const { order, excluded } = resolveMethodOrder([PAYPAL, PAYMENT_CARD]);
    expect(order).toEqual([
      PAYPAL,
      PAYMENT_CARD,
      APPLE_PAY,
      GOOGLE_PAY,
      PaymentMethod.ADYEN_IDEAL,
    ]);
    expect([...excluded]).toEqual([
      APPLE_PAY,
      GOOGLE_PAY,
      PaymentMethod.ADYEN_IDEAL,
    ]);
  });

  test('falls back to the default order', () => {
    const { order, excluded } = resolveMethodOrder();
    expect(order).toEqual([
      APPLE_PAY,
      GOOGLE_PAY,
      PAYPAL,
      PaymentMethod.ADYEN_IDEAL,
      PAYMENT_CARD,
    ]);
    expect(excluded.size).toBe(0);
  });
});

describe('express', () => {
  test('renders wallet containers, a divider and an open card form', async () => {
    const { skin, root } = await mount('express');
    expect(root.dataset.ffTemplate).toBe('express');
    expect(
      root.querySelector('.ff-tpl-method--apple-pay .ff-tpl-wallet-button')
    ).not.toBeNull();
    expect(
      root.querySelector('.ff-tpl-method--google-pay .ff-tpl-wallet-button')
    ).not.toBeNull();
    expect(
      root.querySelector('.ff-tpl-method--paypal .ff-tpl-wallet-button')
    ).not.toBeNull();
    expect(root.querySelector('.ff-tpl-card-toggle')).toBeNull();
    expect(root.querySelector('.ff-tpl-card-panel.is-collapsed')).toBeNull();

    skin.onMethodsAvailable([APPLE_PAY, PAYPAL, PAYMENT_CARD]);
    expect(root.classList.contains('has-wallets')).toBe(true);
    expect(root.classList.contains('has-card')).toBe(true);
    expect(visible(root, '.ff-tpl-method--apple-pay')).toBe(true);
    expect(visible(root, '.ff-tpl-method--paypal')).toBe(true);
    expect(visible(root, '.ff-tpl-method--google-pay')).toBe(false);
    expect(
      root.querySelector<HTMLElement>('.ff-tpl-card-form').style.display
    ).toBe('block');
  });

  test('without wallets there is nothing above the card form', async () => {
    const { skin, root } = await mount('express');
    skin.onMethodsAvailable([PAYMENT_CARD]);
    expect(root.classList.contains('has-wallets')).toBe(false);
  });

  test('checkout options: theme reaches inputs and wallets, client wallet options win', async () => {
    const { skin, root } = await mount('express', {
      theme: { mode: 'dark', accentColor: '#ff6a13', borderRadius: 18 },
      paypal: { buttonColor: 'blue' },
    });
    const options = skin.getCheckoutOptions();
    expect(options.cardInputStyle.input.base.focus.borderColor).toBe('#ff6a13');
    expect(options.googlePay).toMatchObject({ buttonColor: 'white' });
    expect(options.applePay).toMatchObject({ buttonStyle: 'white' });
    expect(options.paypal).toMatchObject({
      buttonColor: 'blue',
      buttonShape: 'pill',
    });
    expect(options.paymentButtonElements.applePay).toBe(
      root.querySelector('.ff-tpl-method--apple-pay .ff-tpl-wallet-button')
    );
    expect((options.cardElements as { button: HTMLElement }).button).toBe(
      root.querySelector('.ff-tpl-submit')
    );
    expect(root.classList.contains('ff-tpl--dark')).toBe(true);
    expect(root.style.getPropertyValue('--ff-accent')).toBe('#ff6a13');
    expect(root.style.getPropertyValue('--ff-radius')).toBe('18px');
  });

  test('a payment error lands under the method that failed, and clears', async () => {
    const { skin, root } = await mount('express');
    skin.onMethodsAvailable([PAYPAL, PAYMENT_CARD]);
    skin.onStartPurchase(PAYPAL);
    skin.onPurchaseFailure(new Error('Declined'));
    expect(
      root.querySelector('.ff-tpl-method--paypal .ff-tpl-errors').textContent
    ).toBe('Declined');
    skin.onError(undefined);
    expect(
      root.querySelector('.ff-tpl-method--paypal .ff-tpl-errors').textContent
    ).toBe('');
  });

  test('loader follows status changes', async () => {
    const { skin, root } = await mount('express');
    expect(root.classList.contains('is-loading')).toBe(true);
    skin.onStatusChange('ready', 'initializing');
    expect(root.classList.contains('is-loading')).toBe(false);
    skin.onStatusChange('updating', 'ready');
    expect(root.classList.contains('is-loading')).toBe(true);
    expect(root.getAttribute('aria-busy')).toBe('true');
    skin.onStatusChange('ready', 'updating');
    expect(root.getAttribute('aria-busy')).toBe('false');
  });

  test('a wallet that fails to render leaves no empty block', async () => {
    const { skin, root } = await mount('express');
    skin.onMethodsAvailable([PAYPAL, PAYMENT_CARD]);
    expect(root.classList.contains('has-wallets')).toBe(true);
    skin.onMethodRenderError(PAYPAL);
    expect(visible(root, '.ff-tpl-method--paypal')).toBe(false);
    expect(root.classList.contains('has-wallets')).toBe(false);
  });

  test('success replaces the form, destroy removes everything', async () => {
    const { skin, root, container } = await mount('express');
    skin.onSuccess();
    expect(root.querySelector('.ff-tpl-success')).not.toBeNull();
    expect(root.querySelector('.ff-tpl-card-form')).toBeNull();
    skin.onDestroy();
    expect(container.querySelector('.ff-tpl')).toBeNull();
  });

  test('leaves other content in the container alone', async () => {
    const container = document.createElement('div');
    container.id = 'checkout';
    container.innerHTML = '<p class="client">Plan summary</p>';
    document.body.appendChild(container);
    const skin = await createTemplateSkin({
      priceId: 'p',
      customer: { externalId: 'u' },
      container: '#checkout',
      template: 'express',
    } as CheckoutConfig);
    skin.onDestroy();
    expect(container.querySelector('.client')).not.toBeNull();
  });
});

describe('wallet-first', () => {
  test('card form starts collapsed and opens with the toggle', async () => {
    const { skin, root } = await mount('wallet-first');
    skin.onMethodsAvailable([GOOGLE_PAY, PAYPAL, PAYMENT_CARD]);
    const toggle = root.querySelector<HTMLButtonElement>('.ff-tpl-card-toggle');
    const panel = root.querySelector('.ff-tpl-card-panel');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel.classList.contains('is-collapsed')).toBe(true);

    toggle.click();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.classList.contains('is-collapsed')).toBe(false);

    toggle.click();
    expect(panel.classList.contains('is-collapsed')).toBe(true);
  });

  test('the collapsed card form is out of the tab order until opened', async () => {
    const { skin, root } = await mount('wallet-first');
    skin.onMethodsAvailable([GOOGLE_PAY, PAYMENT_CARD]);
    const panel = root.querySelector('.ff-tpl-card-panel');
    expect(panel.hasAttribute('inert')).toBe(true);
    root.querySelector<HTMLButtonElement>('.ff-tpl-card-toggle').click();
    expect(panel.hasAttribute('inert')).toBe(false);
  });

  test('opens the card form by itself when no wallet is available', async () => {
    const { skin, root } = await mount('wallet-first');
    skin.onMethodsAvailable([PAYMENT_CARD]);
    expect(
      root
        .querySelector('.ff-tpl-card-panel')
        .classList.contains('is-collapsed')
    ).toBe(false);
  });

  test('opens the card form when the only wallet fails to render', async () => {
    const { skin, root } = await mount('wallet-first');
    skin.onMethodsAvailable([APPLE_PAY, PAYMENT_CARD]);
    const panel = root.querySelector('.ff-tpl-card-panel');
    expect(panel.classList.contains('is-collapsed')).toBe(true);
    skin.onMethodRenderError(APPLE_PAY);
    expect(panel.classList.contains('is-collapsed')).toBe(false);
    expect(root.classList.contains('has-wallets')).toBe(false);
  });

  test('a wallet the client excluded does not count as available', async () => {
    const { skin, root } = await mount('wallet-first', {
      paymentMethodOrder: [PAYMENT_CARD],
    });
    skin.onMethodsAvailable([APPLE_PAY, PAYMENT_CARD]);
    expect(visible(root, '.ff-tpl-method--apple-pay')).toBe(false);
    expect(
      root
        .querySelector('.ff-tpl-card-panel')
        .classList.contains('is-collapsed')
    ).toBe(false);
  });
});

describe('tiles', () => {
  test('shows a tile per available method and selects the first one', async () => {
    const { skin, root } = await mount('tiles', {
      paymentMethodOrder: [PAYMENT_CARD, PAYPAL, APPLE_PAY, GOOGLE_PAY],
    });
    skin.onMethodsAvailable([APPLE_PAY, PAYPAL, PAYMENT_CARD]);

    const shown = Array.from(
      root.querySelectorAll<HTMLElement>('.ff-tpl-tile.is-visible')
    ).map(t => t.dataset.method);
    expect(shown).toEqual([PAYMENT_CARD, PAYPAL, APPLE_PAY]);
    expect(skin.selected).toBe(PAYMENT_CARD);
    expect(
      root.querySelector('.ff-tpl-panel.is-active').getAttribute('data-method')
    ).toBe(PAYMENT_CARD);
  });

  test('clicking and arrow keys switch the active panel', async () => {
    const { skin, root } = await mount('tiles', {
      paymentMethodOrder: [PAYMENT_CARD, PAYPAL, APPLE_PAY],
    });
    skin.onMethodsAvailable([APPLE_PAY, PAYPAL, PAYMENT_CARD]);

    root.querySelector<HTMLButtonElement>('.ff-tpl-tile--paypal').click();
    expect(skin.selected).toBe(PAYPAL);
    expect(
      root.querySelector('.ff-tpl-tile--paypal').getAttribute('aria-selected')
    ).toBe('true');
    expect(
      root
        .querySelector('.ff-tpl-panel.ff-tpl-method--payment-card')
        .getAttribute('aria-hidden')
    ).toBe('true');

    root
      .querySelector('.ff-tpl-tile--paypal')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(skin.selected).toBe(APPLE_PAY);
    root
      .querySelector('.ff-tpl-tile--apple-pay')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(skin.selected).toBe(PAYMENT_CARD);
    root
      .querySelector('.ff-tpl-tile--payment-card')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'End' }));
    expect(skin.selected).toBe(APPLE_PAY);
    root
      .querySelector('.ff-tpl-tile--apple-pay')
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Home' }));
    expect(skin.selected).toBe(PAYMENT_CARD);
  });

  test('a method that fails to render loses its tile and the selection moves on', async () => {
    const { skin, root } = await mount('tiles', {
      paymentMethodOrder: [PAYPAL, PAYMENT_CARD],
    });
    skin.onMethodsAvailable([PAYPAL, PAYMENT_CARD]);
    expect(skin.selected).toBe(PAYPAL);
    skin.onMethodRenderError(PAYPAL);
    expect(visible(root, '.ff-tpl-tile--paypal')).toBe(false);
    expect(skin.selected).toBe(PAYMENT_CARD);
    skin.onMethodRender(PAYPAL);
    expect(visible(root, '.ff-tpl-tile--paypal')).toBe(false);
  });

  test('a render error of another method keeps the current selection', async () => {
    const { skin } = await mount('tiles', {
      paymentMethodOrder: [PAYMENT_CARD, PAYPAL, APPLE_PAY],
    });
    skin.onMethodsAvailable([APPLE_PAY, PAYPAL, PAYMENT_CARD]);
    skin.selectMethod(PAYPAL);
    skin.onMethodRenderError(APPLE_PAY);
    expect(skin.selected).toBe(PAYPAL);
  });

  test('inactive panels are inert', async () => {
    const { skin, root } = await mount('tiles', {
      paymentMethodOrder: [PAYMENT_CARD, PAYPAL],
    });
    skin.onMethodsAvailable([PAYPAL, PAYMENT_CARD]);
    const panel = (key: string) =>
      root.querySelector(`.ff-tpl-panel.ff-tpl-method--${key}`);
    expect(panel('paypal').hasAttribute('inert')).toBe(true);
    expect(panel('payment-card').hasAttribute('inert')).toBe(false);
  });

  test('cannot select a method that is not available', async () => {
    const { skin } = await mount('tiles');
    skin.onMethodsAvailable([PAYMENT_CARD]);
    skin.selectMethod(PAYPAL);
    expect(skin.selected).toBe(PAYMENT_CARD);
  });
});

test('an order that hides every available method falls back to showing them', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const { skin, root } = await mount('express', {
    paymentMethodOrder: [PAYPAL],
  });
  skin.onMethodsAvailable([PAYMENT_CARD]);
  expect(visible(root, '.ff-tpl-method--payment-card')).toBe(true);
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});

test('methods arriving after destroy are ignored', async () => {
  const { skin } = await mount('tiles');
  skin.onDestroy();
  expect(() => skin.onMethodsAvailable([PAYMENT_CARD])).not.toThrow();
});

describe('amount on the pay button', () => {
  test('formats minor units per currency', () => {
    expect(formatAmount({ value: 999, currency: 'usd' })).toBe('$9.99');
    expect(formatAmount({ value: 1519, currency: 'EUR' })).toBe('€15.19');
    expect(formatAmount({ value: 500, currency: 'jpy' })).toBe('¥500');
    expect(formatAmount({ value: 100, currency: 'zzz-bad' })).toBeNull();
  });

  test('formatAmount with a locale still divides by ISO 4217 minor units', () => {
    expect(formatAmount({ value: 360000, currency: 'HUF' }, 'de')).toBe(
      new Intl.NumberFormat('de', {
        style: 'currency',
        currency: 'HUF',
      }).format(3600)
    );
  });

  test('formatAmount divides by ISO 4217 minor units, not by the digits Intl shows', () => {
    expect(formatAmount({ value: 360000, currency: 'HUF' })).toBe(
      new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'HUF',
      }).format(3600)
    );
    expect(formatAmount({ value: 1500000, currency: 'idr' })).toBe(
      new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'IDR',
      }).format(15000)
    );
    expect(formatAmount({ value: 5000000, currency: 'IQD' })).toBe(
      new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'IQD',
      }).format(5000)
    );
    expect(formatAmount({ value: 1250, currency: 'KWD' })).toBe(
      new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: 'KWD',
      }).format(1.25)
    );
    expect(formatAmount({ value: 15000, currency: 'KRW' })).toBe('₩15,000');
  });

  test('by default the button says Continue even when the amount is known', async () => {
    const { skin, root } = await mount('express');
    skin.onAmountChange({ value: 999, currency: 'usd' });
    expect(root.querySelector('.ff-tpl-submit span').textContent).toBe(
      'Continue'
    );
  });

  test('new texts replace the pay button text and keep the amount it shows', async () => {
    const { skin, root } = await mount('express', {
      theme: { showAmount: true },
    });
    const label = () => root.querySelector('.ff-tpl-submit span').textContent;
    skin.onTextsChange(resolveTexts({ submit: 'Pay €9.99 now' }));
    expect(label()).toBe('Pay €9.99 now');
    skin.onAmountChange({ value: 999, currency: 'usd' });
    skin.onTextsChange(resolveTexts({ payAmount: '{amount} bezahlen' }));
    expect(label()).toBe('$9.99 bezahlen');
  });

  test('with showAmount: the amount, falling back to Continue for zero, unknown or a price update', async () => {
    const { skin, root } = await mount('express', {
      theme: { showAmount: true },
    });
    const label = () => root.querySelector('.ff-tpl-submit span').textContent;
    expect(label()).toBe('Continue');
    skin.onAmountChange({ value: 999, currency: 'usd' });
    expect(label()).toBe('Pay $9.99');
    skin.onAmountChange({ value: 0, currency: 'usd' });
    expect(label()).toBe('Continue');
    skin.onAmountChange({ value: 1519, currency: 'usd' });
    skin.onStatusChange('updating', 'ready');
    expect(label()).toBe('Continue');
  });
});

test('a template gives Primer Checkout the text colours of its theme', async () => {
  const { skin } = await mount('express', { theme: { mode: 'dark' } });
  const tokens = skin.getCheckoutOptions().primerCheckoutTokens;
  const dark = resolveTheme({ mode: 'dark' });
  expect(tokens).toMatchObject({
    '--primer-color-text-outlined-default': dark.fg,
    '--primer-color-text-placeholder': dark.muted,
    '--primer-color-text-negative': dark.error,
  });
  document.body.innerHTML = '';
});

describe('texts and locale', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('express shows the given divider, button and secure note', async () => {
    const { root } = await mount('express', {
      texts: {
        orPayWithCard: 'oder mit Karte',
        submit: 'Weiter',
        secure: 'Sichere Zahlung',
      },
    });
    expect(root.querySelector('.ff-tpl-divider span').textContent).toBe(
      'oder mit Karte'
    );
    expect(root.querySelector('.ff-tpl-submit span').textContent).toBe(
      'Weiter'
    );
    expect(root.querySelector('.ff-tpl-secure span').textContent).toBe(
      'Sichere Zahlung'
    );
  });

  test('wallet-first uses the short divider and the card toggle text', async () => {
    const { root } = await mount('wallet-first', {
      texts: { or: 'oder', payWithCard: 'Mit Karte zahlen' },
    });
    expect(root.querySelector('.ff-tpl-divider span').textContent).toBe('oder');
    expect(root.querySelector('.ff-tpl-card-toggle span').textContent).toBe(
      'Mit Karte zahlen'
    );
  });

  test('tiles name the card tile and the tab list from texts', async () => {
    const { root } = await mount('tiles', {
      texts: { methodCard: 'Karte', paymentMethod: 'Zahlungsart' },
    });
    expect(
      root.querySelector('.ff-tpl-tile--payment-card span').textContent
    ).toBe('Karte');
    expect(root.querySelector('.ff-tpl-tiles').getAttribute('aria-label')).toBe(
      'Zahlungsart'
    );
  });

  test('texts are shown as text, never as markup', async () => {
    const { root } = await mount('express', {
      texts: { submit: '<img src=x onerror=alert(1)>' },
    });
    expect(root.querySelector('.ff-tpl-submit img')).toBeNull();
    expect(root.querySelector('.ff-tpl-submit span').textContent).toBe(
      '<img src=x onerror=alert(1)>'
    );
  });

  test('the amount follows the locale and the payAmount text', async () => {
    const { skin, root } = await mount('express', {
      theme: { showAmount: true },
      locale: 'de',
      texts: { payAmount: 'Zahlen {amount}' },
    });
    skin.onAmountChange({ value: 999, currency: 'eur' });
    expect(
      root.querySelector('.ff-tpl-submit span').textContent.replace(/\s/g, ' ')
    ).toBe('Zahlen 9,99 €');
  });

  test('a locale Intl rejects formats the amount in English', () => {
    expect(
      formatAmount({ value: 999, currency: 'usd' }, 'xx-invalid-locale!')
    ).toBe('$9.99');
  });

  test('the success screen uses the success text', async () => {
    const { skin, root } = await mount('express', {
      texts: { success: 'Zahlung erfolgreich' },
    });
    skin.onSuccess();
    expect(root.textContent).toContain('Zahlung erfolgreich');
  });
});

test('rejects a non-template name', () => {
  const container = document.createElement('div');
  container.id = 'checkout';
  document.body.appendChild(container);
  expect(
    () =>
      new TemplateSkin({
        container: '#checkout',
        template: 'classic',
      } as CheckoutConfig)
  ).toThrow('Unknown checkout template');
});

describe('two checkouts on one page', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  test.each(['express', 'wallet-first', 'tiles'] as const)(
    '%s: every id is unique and every reference stays inside its own checkout',
    async template => {
      const first = await mount(template, {}, 'checkout-a');
      const second = await mount(template, {}, 'checkout-b');
      const ids = Array.from(document.querySelectorAll('[id]')).map(
        el => el.id
      );
      expect(new Set(ids).size).toBe(ids.length);

      for (const { root } of [first, second]) {
        const refs: string[] = [];
        root
          .querySelectorAll('[for]')
          .forEach(el => refs.push(el.getAttribute('for')));
        root
          .querySelectorAll('[aria-controls], [aria-labelledby]')
          .forEach(el =>
            refs.push(
              el.getAttribute('aria-controls') ??
                el.getAttribute('aria-labelledby')
            )
          );
        root
          .querySelectorAll('[clip-path]')
          .forEach(el =>
            refs.push(
              el.getAttribute('clip-path').replace(/^url\(#(.*)\)$/, '$1')
            )
          );
        expect(refs.length).toBeGreaterThan(0);
        refs.forEach(ref =>
          expect(root.contains(document.getElementById(ref))).toBe(true)
        );
      }

      // Each checkout still finds its own parts.
      for (const { skin, root } of [first, second]) {
        const options = skin.getCheckoutOptions();
        expect(root.contains(options.paymentButtonElements.paypal)).toBe(true);
        expect(
          root.contains(
            (options.cardElements as { button: HTMLElement }).button
          )
        ).toBe(true);
      }
    }
  );
});
