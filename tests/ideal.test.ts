import '../src/index';
import PrimerWrapper from '../src/primer-wrapper';
import { PaymentMethod } from '../src/enums';
import { ALLOWED_PAYMENT_METHODS, EVENTS } from '../src/constants';
import { DEFAULT_TEXTS } from '../src/texts';
import { PaymentMethodUnavailableError } from '../src/errors';
import CheckoutInstance from '../src/checkout';
import type {
  CheckoutConfigWithCallbacks,
  PaymentButtonElements,
} from '../src/types';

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

  it('reports iDEAL that Primer does not offer for the session as unavailable', async () => {
    const wrapper = new PrimerWrapper();
    const { headless } = redirectHeadless();
    headless.createPaymentMethodManager.mockResolvedValue(null);
    (wrapper as any).currentHeadless = Promise.resolve(headless);
    const node = host();
    const onMethodRenderError = jest.fn();

    await expect(
      wrapper.initMethod(PaymentMethod.ADYEN_IDEAL, node, {
        onMethodRender: noop,
        onMethodRenderError,
      } as any)
    ).rejects.toBeInstanceOf(PaymentMethodUnavailableError);
    expect(onMethodRenderError).toHaveBeenCalledWith(PaymentMethod.ADYEN_IDEAL);
    expect(node.querySelector('button')).toBeNull();
  });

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

  it('hands a failed start to the checkout instead of only logging it', async () => {
    const wrapper = new PrimerWrapper();
    const failure = new Error('popup failed');
    const { headless } = redirectHeadless(jest.fn().mockRejectedValue(failure));
    (wrapper as any).currentHeadless = Promise.resolve(headless);
    const node = host();
    const onPaymentStartError = jest.fn();

    await wrapper.initMethod(PaymentMethod.ADYEN_IDEAL, node, {
      onMethodRender: noop,
      onMethodRenderError: noop,
      onPaymentStartError,
    } as any);
    node.querySelector<HTMLButtonElement>('button')!.click();
    await flush();

    expect(onPaymentStartError).toHaveBeenCalledWith(
      PaymentMethod.ADYEN_IDEAL,
      failure
    );
  });

  it('a failed start reaches the host as purchase-failure', () => {
    const checkout = new CheckoutInstance({
      orgId: 'org',
      checkoutConfig: {
        customer: {},
      } as unknown as CheckoutConfigWithCallbacks,
    });
    checkout.orderId = 'o1';
    const onFailure = jest.fn();
    checkout.on(EVENTS.PURCHASE_FAILURE, onFailure);

    (checkout as any).handlePaymentStartError(
      PaymentMethod.ADYEN_IDEAL,
      new Error('popup failed')
    );

    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls[0][0].message).toBe('popup failed');
  });

  it.each([
    [PaymentMethod.ADYEN_IDEAL, true],
    [PaymentMethod.PAYMENT_CARD, true],
    [PaymentMethod.APPLE_PAY, false],
  ])(
    'a pending tax recalc lands before the %s payment is created: %s',
    async (method, flushes) => {
      const checkout = new CheckoutInstance({
        orgId: 'org',
        checkoutConfig: {
          customer: {},
        } as unknown as CheckoutConfigWithCallbacks,
      });
      checkout.orderId = 'o1';
      const internals = checkout as any;
      internals.activePaymentMethodType = method;
      const calls: string[] = [];
      internals.flushTaxRecalc = jest.fn(async () => {
        calls.push('flush');
      });
      checkout.apiClient.createPayment = jest.fn(async () => {
        calls.push('create_payment');
        return {
          status: 'success',
          data: { order_id: 'o1', checkout_status: 'succeeded' },
        };
      }) as any;

      await internals.handleTokenizeSuccess(
        { token: 'tok' },
        {
          handleSuccess: jest.fn(),
          handleFailure: jest.fn(),
          continueWithNewClientToken: jest.fn(),
        }
      );

      expect(calls).toEqual(
        flushes ? ['flush', 'create_payment'] : ['create_payment']
      );
    }
  );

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
