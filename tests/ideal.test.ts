import '../src/index';
import PrimerWrapper from '../src/primer-wrapper';
import { PaymentMethod } from '../src/enums';
import { ALLOWED_PAYMENT_METHODS } from '../src/constants';
import type { PaymentButtonElements } from '../src/types';
import { DEFAULT_TEXTS } from '../src/texts';

function redirectHeadless(
  start = jest.fn().mockResolvedValue(undefined),
  getPaymentMethodAsset = jest.fn().mockResolvedValue(null)
) {
  return {
    headless: {
      createPaymentMethodManager: jest.fn().mockResolvedValue({
        start,
        addEventListener: jest.fn(),
      }),
      getAssetsManager: () => ({ getPaymentMethodAsset }),
    },
    start,
    getPaymentMethodAsset,
  };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function host() {
  const node = document.createElement('div');
  document.body.appendChild(node);
  return node;
}

const noop = () => {};

describe('iDEAL', () => {
  beforeEach(() => {
    (window as any).Primer = { createHeadless: jest.fn() };
    document.body.innerHTML = '';
  });

  it('is an allowed method', () => {
    expect(ALLOWED_PAYMENT_METHODS).toContain(PaymentMethod.ADYEN_IDEAL);
  });

  it('draws our own button that starts the redirect flow', async () => {
    const wrapper = new PrimerWrapper();
    const { headless, start } = redirectHeadless();
    (wrapper as any).currentHeadless = Promise.resolve(headless);
    const node = host();
    const onMethodRender = jest.fn();

    await wrapper.initMethod(PaymentMethod.ADYEN_IDEAL, node, {
      onMethodRender,
      onMethodRenderError: noop,
    } as any);

    expect(headless.createPaymentMethodManager).toHaveBeenCalledWith(
      PaymentMethod.ADYEN_IDEAL
    );
    const button = node.querySelector<HTMLButtonElement>(
      'button[data-method="ADYEN_IDEAL"]'
    );
    expect(button?.textContent).toContain('iDEAL');
    expect(onMethodRender).toHaveBeenCalledWith(PaymentMethod.ADYEN_IDEAL);

    button!.click();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('swaps in the iDEAL logo Primer serves for the method', async () => {
    const wrapper = new PrimerWrapper();
    const { headless, getPaymentMethodAsset } = redirectHeadless(
      undefined,
      jest.fn().mockResolvedValue({
        backgroundColor: {},
        iconUrl: {
          colored: 'https://assets.example/ideal-colored.svg',
          light: 'https://assets.example/ideal-light.svg',
          dark: 'https://assets.example/ideal-dark.svg',
        },
      })
    );
    (wrapper as any).currentHeadless = Promise.resolve(headless);
    const node = host();

    await wrapper.initMethod(PaymentMethod.ADYEN_IDEAL, node, {
      onMethodRender: noop,
      onMethodRenderError: noop,
    } as any);
    await flush();

    expect(getPaymentMethodAsset).toHaveBeenCalledWith(
      PaymentMethod.ADYEN_IDEAL
    );
    const logo = node.querySelector<HTMLImageElement>('button img');
    expect(logo?.src).toBe('https://assets.example/ideal-colored.svg');
    expect(node.querySelector('button svg')).toBeNull();
  });

  it.each([
    ['has no asset', jest.fn().mockResolvedValue(null)],
    ['fails to load the asset', jest.fn().mockRejectedValue(new Error('x'))],
  ])(
    'keeps the built-in logo when Primer %s',
    async (_case, getPaymentMethodAsset) => {
      const wrapper = new PrimerWrapper();
      const { headless } = redirectHeadless(undefined, getPaymentMethodAsset);
      (wrapper as any).currentHeadless = Promise.resolve(headless);
      const node = host();

      await wrapper.initMethod(PaymentMethod.ADYEN_IDEAL, node, {
        onMethodRender: noop,
        onMethodRenderError: noop,
      } as any);
      await flush();

      expect(node.querySelector('button svg')).not.toBeNull();
      expect(node.querySelector('button img')).toBeNull();
    }
  );

  it('takes the button text from the checkout texts', async () => {
    const wrapper = new PrimerWrapper();
    (wrapper as any).currentHeadless = Promise.resolve(
      redirectHeadless().headless
    );
    const node = host();

    await wrapper.initMethod(PaymentMethod.ADYEN_IDEAL, node, {
      onMethodRender: noop,
      onMethodRenderError: noop,
      texts: { ...DEFAULT_TEXTS, payWithIdeal: 'Betalen met iDEAL' },
    } as any);

    expect(node.querySelector('button span')?.textContent).toBe(
      'Betalen met iDEAL'
    );
  });

  it('does not start while disabled, and the button goes away on destroy', async () => {
    const wrapper = new PrimerWrapper();
    const { headless, start } = redirectHeadless();
    (wrapper as any).currentHeadless = Promise.resolve(headless);
    const node = host();

    const method = await wrapper.initMethod(PaymentMethod.ADYEN_IDEAL, node, {
      onMethodRender: noop,
      onMethodRenderError: noop,
    } as any);
    method.setDisabled(true);
    node.querySelector<HTMLButtonElement>('button')!.click();
    expect(start).not.toHaveBeenCalled();

    await wrapper.destroy();
    expect(node.querySelector('button')).toBeNull();
  });

  it('reports a render error when Primer has no manager for it', async () => {
    const wrapper = new PrimerWrapper();
    (wrapper as any).currentHeadless = Promise.resolve({
      createPaymentMethodManager: jest.fn().mockResolvedValue(null),
    });
    const onMethodRenderError = jest.fn();

    await expect(
      wrapper.initMethod(PaymentMethod.ADYEN_IDEAL, host(), {
        onMethodRender: noop,
        onMethodRenderError,
      } as any)
    ).rejects.toThrow();
    expect(onMethodRenderError).toHaveBeenCalledWith(PaymentMethod.ADYEN_IDEAL);
  });

  describe('renderCheckout', () => {
    const elements = (ideal?: HTMLElement): PaymentButtonElements => ({
      paypal: host(),
      googlePay: host(),
      applePay: host(),
      ideal,
    });

    async function render(paymentButtonElements: PaymentButtonElements) {
      const wrapper = new PrimerWrapper();
      const { headless } = redirectHeadless();
      const internals = wrapper as any;
      internals.initializeHeadlessCheckout = jest.fn(async () => {
        internals.currentHeadless = Promise.resolve(headless);
        internals.availableMethods = [PaymentMethod.ADYEN_IDEAL];
      });
      const onMethodsAvailable = jest.fn();
      await wrapper.renderCheckout(
        'token',
        {} as any,
        {
          container: host(),
          paymentButtonElements,
          onMethodsAvailable,
          onMethodRender: noop,
          onMethodRenderError: noop,
        } as any
      );
      return onMethodsAvailable;
    }

    it('offers iDEAL when the skin has a container for it', async () => {
      const ideal = host();
      const onMethodsAvailable = await render(elements(ideal));
      expect(onMethodsAvailable).toHaveBeenCalledWith([
        PaymentMethod.ADYEN_IDEAL,
      ]);
      expect(ideal.querySelector('button')).not.toBeNull();
    });

    it('leaves iDEAL out for an integration without a container', async () => {
      const onMethodsAvailable = await render(elements());
      expect(onMethodsAvailable).toHaveBeenCalledWith([]);
    });
  });
});
