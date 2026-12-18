/**
 * @jest-environment jsdom
 */

import { configure, createCheckout } from '../src';
import { TAX_RECALC_DEBOUNCE_MS } from '../src/checkout';
import { CheckoutConfig } from '../src/types';
import PrimerWrapper from '../src/primer-wrapper';
import defaultSkinFactory from '../src/skins/default';
import templateSkinFactory from '../src/skins/templates';
import { PaymentMethod } from '../src/enums';

jest.mock('../src/primer-wrapper', () => {
  return jest.fn().mockImplementation(() => ({
    ensurePrimerAvailable: jest.fn(),
    ensurePrimerLoaded: jest.fn().mockResolvedValue(undefined),
    renderCheckout: jest.fn().mockResolvedValue(undefined),
    destroy: jest.fn().mockResolvedValue(undefined),
    disableButtons: jest.fn(),
    refreshClientSession: jest.fn().mockResolvedValue(undefined),
    validateContainer: jest.fn().mockReturnValue(document.createElement('div')),
  }));
});

const TEMPLATE_INPUT_STYLE = { input: { base: { color: '#123456' } } };

function stubSkin(checkoutConfig: CheckoutConfig, extra: object = {}) {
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
      ...extra,
    }),
  };
}

jest.mock('../src/skins/default', () => ({
  __esModule: true,
  default: jest.fn(async (config: CheckoutConfig) => stubSkin(config)),
}));

const mockAmountChange = jest.fn();
const mockMethodRenderError = jest.fn();

jest.mock('../src/skins/templates', () => ({
  __esModule: true,
  default: jest.fn(async (config: CheckoutConfig) => ({
    ...stubSkin(config, { cardInputStyle: TEMPLATE_INPUT_STYLE }),
    onAmountChange: mockAmountChange,
    onMethodRenderError: mockMethodRenderError,
  })),
}));

async function renderWith(extra: Partial<CheckoutConfig>) {
  configure({ baseUrl: 'https://api.example.com', orgId: 'test-org' });
  (global.fetch as jest.Mock).mockResolvedValue({
    ok: true,
    json: () =>
      Promise.resolve({
        status: 'success',
        data: {
          client_token: 'test-token',
          order_id: 'order-123',
          amount: 999,
          currency: 'usd',
        },
      }),
  } as Response);

  await createCheckout({
    priceId: 'price-123',
    customer: { externalId: 'user-1', email: 'test@example.com' },
    container: '#test-container',
    ...extra,
  });

  const renderCheckout = (PrimerWrapper as unknown as jest.Mock).mock.results
    .map(result => result.value)
    .find(
      instance => (instance.renderCheckout as jest.Mock).mock.calls.length > 0
    ).renderCheckout as jest.Mock;
  const [, primerOptions, renderOptions] = renderCheckout.mock.calls[0];
  return { primerOptions, renderOptions };
}

describe('checkout template routing', () => {
  beforeEach(() => {
    (PrimerWrapper as unknown as jest.Mock).mockClear();
    (defaultSkinFactory as jest.Mock).mockClear();
    (templateSkinFactory as jest.Mock).mockClear();
    mockAmountChange.mockClear();
    const container = document.createElement('div');
    container.id = 'test-container';
    document.body.appendChild(container);
  });

  test.each([
    ['no template', {}],
    ['classic', { template: 'classic' as const }],
    ['an unknown template', { template: 'neon' as never }],
    [
      'classic with a theme (theme is ignored)',
      {
        template: 'classic' as const,
        theme: { accentColor: '#ff0000', mode: 'dark' as const },
      },
    ],
  ])(
    '%s keeps the classic skin and its built-in input style',
    async (_, extra) => {
      const { primerOptions, renderOptions } = await renderWith(extra);

      expect(defaultSkinFactory).toHaveBeenCalledTimes(1);
      expect(templateSkinFactory).not.toHaveBeenCalled();
      expect(renderOptions.cardInputStyle).toBeUndefined();
      expect(primerOptions).not.toHaveProperty('cardInputStyle');
      // UI-only settings never reach Primer: classic gets the same options as before templates existed.
      expect(primerOptions).not.toHaveProperty('template');
      expect(primerOptions).not.toHaveProperty('theme');
    }
  );

  test.each(['express', 'wallet-first', 'tiles'] as const)(
    '%s uses the template skin and passes its input style to Primer inputs',
    async template => {
      const { primerOptions, renderOptions } = await renderWith({ template });

      expect(templateSkinFactory).toHaveBeenCalledTimes(1);
      expect(defaultSkinFactory).not.toHaveBeenCalled();
      expect(renderOptions.cardInputStyle).toEqual(TEMPLATE_INPUT_STYLE);
      // The amount due today from the session reaches the template's pay button.
      expect(mockAmountChange).toHaveBeenCalledWith({
        value: 999,
        currency: 'usd',
      });
      // The input style is for hosted inputs only, never part of Primer's headless options.
      expect(primerOptions).not.toHaveProperty('cardInputStyle');
    }
  );

  test('the template passes its paymentMethodOrder so only those methods are mounted', async () => {
    const paymentMethodOrder = [PaymentMethod.PAYMENT_CARD];
    const { renderOptions } = await renderWith({
      template: 'wallet-first',
      paymentMethodOrder,
    });
    expect(renderOptions.paymentMethodOrder).toEqual(paymentMethodOrder);
  });

  test('a method Primer fails to render reaches the template skin', async () => {
    mockMethodRenderError.mockClear();
    const { renderOptions } = await renderWith({ template: 'tiles' });
    renderOptions.onMethodRenderError(PaymentMethod.PAYPAL);
    expect(mockMethodRenderError).toHaveBeenCalledWith(PaymentMethod.PAYPAL);
  });

  test('after a price update the pay button gets the new amount and never the old tax total', async () => {
    configure({ baseUrl: 'https://api.example.com', orgId: 'test-org' });
    (global.fetch as jest.Mock).mockImplementation((url: string) =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            status: 'success',
            data: url.includes('update_client_session')
              ? { amount_total: 1999, currency: 'usd' }
              : {
                  client_token: 'test-token',
                  order_id: 'order-123',
                  amount_total: 999,
                  currency: 'usd',
                  tax_enabled: true,
                },
          }),
      } as Response)
    );
    const checkout = await createCheckout({
      priceId: 'price-123',
      customer: { externalId: 'user-1', email: 'test@example.com' },
      container: '#test-container',
      template: 'express',
    });
    (
      checkout as unknown as { receiveTaxInfo: (info: object) => void }
    ).receiveTaxInfo({
      amountTotal: 1099,
      currency: 'usd',
    });
    mockAmountChange.mockClear();

    await checkout.updatePrice('price-456');
    (
      checkout as unknown as { receiveTaxError: (err: Error) => void }
    ).receiveTaxError(new Error('recalculation failed'));

    expect(mockAmountChange.mock.calls).toEqual([
      [{ value: 1999, currency: 'usd' }],
    ]);
  });

  test('a tax response for the old price that lands after a price update never reaches the pay button', async () => {
    configure({ baseUrl: 'https://api.example.com', orgId: 'test-org' });
    let releaseOldTax: () => void = () => undefined;
    const oldTaxResponse = new Promise<void>(resolve => {
      releaseOldTax = resolve;
    });
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (url.includes('recalculate_tax')) {
        await oldTaxResponse;
        return {
          ok: true,
          json: () =>
            Promise.resolve({
              status: 'success',
              data: { amount_total: 1099, currency: 'usd' },
            }),
        } as Response;
      }
      return {
        ok: true,
        json: () =>
          Promise.resolve({
            status: 'success',
            data: url.includes('update_client_session')
              ? { amount_total: 1999, currency: 'usd' }
              : {
                  client_token: 'test-token',
                  order_id: 'order-123',
                  amount_total: 999,
                  currency: 'usd',
                  tax_enabled: true,
                },
          }),
      } as Response;
    });
    const checkout = await createCheckout({
      priceId: 'price-123',
      customer: { externalId: 'user-1', email: 'test@example.com' },
      container: '#test-container',
      template: 'express',
    });
    const internals = checkout as unknown as {
      handleCardInputValueChange: (name: 'countryCode', value: string) => void;
      runTaxRecalc: () => Promise<void>;
    };
    internals.handleCardInputValueChange('countryCode', 'US');
    const oldTaxRecalc = internals.runTaxRecalc();
    mockAmountChange.mockClear();

    await checkout.updatePrice('price-456');
    expect(mockAmountChange.mock.calls).toEqual([
      [{ value: 1999, currency: 'usd' }],
    ]);

    releaseOldTax();
    await oldTaxRecalc;

    expect(mockAmountChange.mock.calls).toEqual([
      [{ value: 1999, currency: 'usd' }],
    ]);
    await checkout.destroy();
  });

  test('an address change while a price update is pending recalculates tax for the new price with the latest address', async () => {
    configure({ baseUrl: 'https://api.example.com', orgId: 'test-org' });
    let releasePriceUpdate: () => void = () => undefined;
    const priceUpdateResponse = new Promise<void>(resolve => {
      releasePriceUpdate = resolve;
    });
    let priceUpdated = false;
    let priceUpdateStarted = false;
    const taxRequests: { country: string; afterPriceUpdate: boolean }[] = [];
    (global.fetch as jest.Mock).mockImplementation(
      async (url: string, init?: RequestInit) => {
        if (url.includes('recalculate_tax')) {
          const body = JSON.parse(String(init?.body ?? '{}'));
          taxRequests.push({
            country: body.country_code,
            afterPriceUpdate: priceUpdated,
          });
          return {
            ok: true,
            json: () =>
              Promise.resolve({
                status: 'success',
                data: {
                  amount_total: priceUpdated ? 2199 : 1099,
                  currency: 'usd',
                },
              }),
          } as Response;
        }
        if (url.includes('update_client_session')) {
          priceUpdateStarted = true;
          await priceUpdateResponse;
          priceUpdated = true;
          return {
            ok: true,
            json: () =>
              Promise.resolve({
                status: 'success',
                data: { amount_total: 1999, currency: 'usd' },
              }),
          } as Response;
        }
        return {
          ok: true,
          json: () =>
            Promise.resolve({
              status: 'success',
              data: {
                client_token: 'test-token',
                order_id: 'order-123',
                amount_total: 999,
                currency: 'usd',
                tax_enabled: true,
              },
            }),
        } as Response;
      }
    );
    const checkout = await createCheckout({
      priceId: 'price-123',
      customer: { externalId: 'user-1', email: 'test@example.com' },
      container: '#test-container',
      template: 'express',
    });
    const internals = checkout as unknown as {
      handleCardInputValueChange: (name: 'countryCode', value: string) => void;
    };
    internals.handleCardInputValueChange('countryCode', 'US');
    mockAmountChange.mockClear();
    jest.useFakeTimers();
    try {
      const priceUpdate = checkout.updatePrice('price-456');
      await jest.advanceTimersByTimeAsync(0);
      expect(priceUpdateStarted).toBe(true);
      internals.handleCardInputValueChange('countryCode', 'DE');
      await jest.advanceTimersByTimeAsync(TAX_RECALC_DEBOUNCE_MS * 2);
      expect(taxRequests).toEqual([]);

      releasePriceUpdate();
      await priceUpdate;
      await jest.advanceTimersByTimeAsync(TAX_RECALC_DEBOUNCE_MS * 2);
    } finally {
      jest.useRealTimers();
    }

    expect(taxRequests).toEqual([{ country: 'DE', afterPriceUpdate: true }]);
    expect(mockAmountChange.mock.calls).toEqual([
      [{ value: 1999, currency: 'usd' }],
      [{ value: 2199, currency: 'usd' }],
    ]);
    await checkout.destroy();
  });
});
