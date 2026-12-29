/**
 * @jest-environment jsdom
 */

import {
  createCheckout,
  createMethodGroup,
  getAvailablePaymentMethods,
  initMethod,
} from '../src/api';
import {
  PRIMER_CHECKOUT_LOAD_TIMEOUT_MS,
  PRIMER_LEGACY_LOAD_TIMEOUT_MS,
} from '../src/constants';
import { PaymentMethod } from '../src/enums';
import { PaymentMethodUnavailableError } from '../src/errors';
import { PRIMER_REDIRECT_KEY, saveRedirectOrder } from '../src/redirect-return';
import sessionService from '../src/shared/services/session-service';
import {
  resetLoadReportSampling,
  resetPrimerFallbackReport,
} from '../src/utils/load-report';
import {
  loadPrimerCheckout,
  resetPrimerCheckoutLoader,
} from '../src/utils/primer-checkout-loader';
import {
  importPrimerCheckoutFallback,
  importPrimerCheckoutModule,
} from '../src/utils/primer-checkout-module';
import { loadPrimerSDK } from '../src/utils/primer-loader';
import {
  choosePrimerSdk,
  resetPrimerSdkChoice,
} from '../src/utils/primer-sdk-choice';

const source = { fallback: 'https://cdn.test/primer-loader.js' };

jest.mock('../src/utils/primer-checkout-module', () => ({
  PRIMER_CHECKOUT_SOURCE: 'https://shop.test/primer-js/primer-loader.js',
  get PRIMER_CHECKOUT_FALLBACK_SOURCE() {
    return source.fallback;
  },
  importPrimerCheckoutModule: jest.fn(),
  importPrimerCheckoutFallback: jest.fn(),
}));

jest.mock('../src/assets/loader/loader.html', () => ({
  __esModule: true,
  default: '<div class="ff-sdk-loader-container"></div>',
}));

jest.mock('../src/utils/primer-loader', () => ({ loadPrimerSDK: jest.fn() }));

const ownHost = importPrimerCheckoutModule as jest.Mock;
const cdn = importPrimerCheckoutFallback as jest.Mock;
const legacySdk = loadPrimerSDK as jest.Mock;
const loadPrimer = jest.fn();
const missing = () => Promise.reject(new TypeError('404'));
const found = () => Promise.resolve({ loadPrimer });

let userSeq = 0;
const methodOptions = () => ({
  orgId: 'org',
  baseUrl: 'https://billing.test',
  priceId: 'price',
  externalId: `user-${++userSeq}`,
});

/** checkout-web v2 as it comes with the `window.Primer` script. */
function installLegacyPrimer(types: string[]) {
  const createHeadless = jest.fn(
    async (
      _token: string,
      options: { onAvailablePaymentMethodsLoad: (items: unknown[]) => void }
    ) => ({
      start: async () =>
        options.onAvailablePaymentMethodsLoad(types.map(type => ({ type }))),
      createPaymentMethodManager: async () => ({
        createButton: () => ({
          render: async () => undefined,
          setDisabled: jest.fn(),
          clean: jest.fn(),
        }),
      }),
    })
  );
  legacySdk.mockImplementation(async () => {
    (window as unknown as { Primer: unknown }).Primer = { createHeadless };
  });
  return createHeadless;
}

const fallbackReports = () =>
  Array.from(document.querySelectorAll('img'))
    .map(img => new URL(img.src))
    .filter(url => url.searchParams.get('outcome') === 'fallback')
    .map(url => [
      url.searchParams.get('entry'),
      url.searchParams.get('code'),
      url.pathname,
    ]);

function returnFromBank(orgId = 'org', paymentId = 'pay-1') {
  saveRedirectOrder(orgId, 'order-at-bank');
  sessionStorage.setItem(`${PRIMER_REDIRECT_KEY}${paymentId}`, '{}');
  const claims = btoa(JSON.stringify({ intent: 'REDIRECTION_END', paymentId }));
  window.location.href = `http://localhost/?clientToken=h.${claims}.s`;
}

let warn: jest.SpyInstance;

beforeEach(() => {
  document.body.innerHTML = '';
  sessionStorage.clear();
  window.location.href = 'http://localhost/';
  jest
    .spyOn(window.history, 'replaceState')
    .mockImplementation((_state, _title, url) => {
      window.location.href = String(url);
    });
  delete (window as unknown as { Primer?: unknown }).Primer;
  [ownHost, cdn, legacySdk, loadPrimer].forEach(mock => mock.mockReset());
  source.fallback = 'https://cdn.test/primer-loader.js';
  resetPrimerCheckoutLoader();
  resetPrimerSdkChoice();
  resetPrimerFallbackReport();
  resetLoadReportSampling(false);
  sessionService.clearCache();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  (global.fetch as jest.Mock).mockImplementation(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      status: 'success',
      data: {
        client_token: `token-${userSeq}`,
        order_id: `order-${userSeq}`,
        primer_sdk: 'checkout',
      },
    }),
  }));
});

afterEach(() => {
  warn.mockRestore();
  jest.useRealTimers();
});

afterAll(() => resetLoadReportSampling());

describe('loading Primer Checkout', () => {
  test('the CDN copy is not touched while the own host works', async () => {
    ownHost.mockImplementation(found);

    await expect(choosePrimerSdk('org')).resolves.toEqual({ sdk: 'checkout' });
    expect(cdn).not.toHaveBeenCalled();
    expect(legacySdk).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  test('a missing folder on the own host is replaced by the CDN copy', async () => {
    ownHost.mockImplementation(missing);
    cdn.mockImplementation(found);

    await expect(choosePrimerSdk('org')).resolves.toEqual({
      sdk: 'checkout',
      fallbackCode: 'PRIMER_JS_CDN',
    });
    expect(loadPrimer).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain(
      'https://shop.test/primer-js/primer-loader.js'
    );
  });

  test('a build without a CDN copy fails with the error of its own host', async () => {
    source.fallback = '';
    ownHost.mockImplementation(missing);

    await expect(loadPrimerCheckout()).rejects.toThrow('404');
    expect(cdn).not.toHaveBeenCalled();
  });
});

describe('choosing the Primer SDK of the page', () => {
  test('checkout-web v2 takes over when no copy loads, for the whole page', async () => {
    ownHost.mockImplementation(missing);
    cdn.mockImplementation(missing);
    legacySdk.mockResolvedValue(undefined);

    const [first, second] = await Promise.all([
      choosePrimerSdk('org'),
      choosePrimerSdk('org'),
    ]);
    ownHost.mockImplementation(found);
    const later = await choosePrimerSdk('org');

    expect(first).toEqual({ sdk: 'legacy', fallbackCode: 'PRIMER_JS_LEGACY' });
    expect(second).toBe(first);
    expect(later).toBe(first);
    expect(ownHost).toHaveBeenCalledTimes(1);
  });

  test('a hanging host gives way to v2, never to a second copy next to it', async () => {
    jest.useFakeTimers();
    let arrive: (module: unknown) => void = () => undefined;
    ownHost.mockImplementation(
      () => new Promise(resolve => (arrive = resolve))
    );
    legacySdk.mockResolvedValue(undefined);

    const choice = choosePrimerSdk('org');
    await jest.advanceTimersByTimeAsync(PRIMER_CHECKOUT_LOAD_TIMEOUT_MS);

    const legacy = {
      sdk: 'legacy',
      fallbackCode: 'PRIMER_JS_LEGACY_TIMEOUT',
    };
    await expect(choice).resolves.toEqual(legacy);
    expect(cdn).not.toHaveBeenCalled();
    arrive({ loadPrimer });
    await expect(choosePrimerSdk('org')).resolves.toEqual(legacy);
  });

  test('a page where nothing loaded recovers on the next try', async () => {
    ownHost.mockImplementation(missing);
    cdn.mockImplementation(missing);
    legacySdk.mockRejectedValue(new Error('offline'));

    await expect(choosePrimerSdk('org')).rejects.toThrow(
      'Failed to load Primer Checkout from https://shop.test/primer-js/primer-loader.js'
    );
    ownHost.mockImplementation(found);

    await expect(choosePrimerSdk('org')).resolves.toEqual({ sdk: 'checkout' });
  });

  test.each(['Primer.min.js', 'Checkout.css'])(
    'a v2 %s that never answers is given up on, and the next try loads v2 again',
    async hanging => {
      jest.useFakeTimers();
      ownHost.mockImplementation(missing);
      cdn.mockImplementation(missing);
      const loader = jest.requireActual<
        typeof import('../src/utils/primer-loader')
      >('../src/utils/primer-loader');
      loader.resetPrimerLoader();
      legacySdk.mockImplementation(() => loader.loadPrimerSDK());
      const assets = () =>
        Array.from(
          document.head.querySelectorAll<HTMLScriptElement | HTMLLinkElement>(
            '[src*="sdk.primer.io"], [href*="sdk.primer.io"]'
          )
        );
      const url = (asset: HTMLScriptElement | HTMLLinkElement) =>
        asset instanceof HTMLScriptElement ? asset.src : asset.href;
      const finishLoading = (loaded: ReturnType<typeof assets>) =>
        loaded.forEach(asset => {
          if (asset instanceof HTMLScriptElement) {
            (window as unknown as { Primer: unknown }).Primer = {
              createHeadless: jest.fn(),
            };
          }
          asset.dispatchEvent(new Event('load'));
        });

      const failed = choosePrimerSdk('org');
      failed.catch(() => undefined);
      await jest.advanceTimersByTimeAsync(0);
      expect(assets()).toHaveLength(2);
      finishLoading(assets().filter(asset => !url(asset).endsWith(hanging)));
      await jest.advanceTimersByTimeAsync(PRIMER_LEGACY_LOAD_TIMEOUT_MS);
      await expect(failed).rejects.toThrow('Failed to load Primer Checkout');
      expect(assets().some(asset => url(asset).endsWith(hanging))).toBe(false);

      const retried = choosePrimerSdk('org');
      await jest.advanceTimersByTimeAsync(0);
      expect(
        assets().filter(asset => url(asset).endsWith(hanging))
      ).toHaveLength(1);
      finishLoading(assets());
      await jest.advanceTimersByTimeAsync(0);
      await expect(retried).resolves.toMatchObject({ sdk: 'legacy' });
      assets().forEach(asset => asset.remove());
      loader.resetPrimerLoader();
    }
  );

  test('a buyer back from the bank is not offered a second payment on v2', async () => {
    ownHost.mockImplementation(missing);
    cdn.mockImplementation(missing);
    legacySdk.mockResolvedValue(undefined);
    returnFromBank();

    await expect(choosePrimerSdk('org')).rejects.toThrow('Failed to load');
    expect(legacySdk).not.toHaveBeenCalled();
    expect(window.location.href).toContain('clientToken');
  });

  test('a bank return of one org holds back only that org', async () => {
    ownHost.mockImplementation(missing);
    cdn.mockImplementation(missing);
    legacySdk.mockResolvedValue(undefined);
    returnFromBank('org-b');

    const results = await Promise.allSettled([
      choosePrimerSdk('org-b'),
      choosePrimerSdk('org-a'),
      choosePrimerSdk('org-b'),
    ]);

    expect(results.map(result => result.status)).toEqual([
      'rejected',
      'fulfilled',
      'rejected',
    ]);
  });

  test('a buyer back from the bank waits for a slow host', async () => {
    jest.useFakeTimers();
    let arrive: (module: unknown) => void = () => undefined;
    ownHost.mockImplementation(
      () => new Promise(resolve => (arrive = resolve))
    );
    returnFromBank();

    const choice = choosePrimerSdk('org');
    await jest.advanceTimersByTimeAsync(PRIMER_CHECKOUT_LOAD_TIMEOUT_MS * 2);
    arrive({ loadPrimer });

    await expect(choice).resolves.toEqual({ sdk: 'checkout' });
    expect(legacySdk).not.toHaveBeenCalled();
  });

  test('an org back from the bank keeps Primer Checkout and its CDN copy while the page runs on v2', async () => {
    jest.useFakeTimers();
    let fail: (error: Error) => void = () => undefined;
    ownHost.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (fail = reject))
    );
    ownHost.mockImplementation(missing);
    cdn.mockImplementation(found);
    legacySdk.mockResolvedValue(undefined);
    returnFromBank('org-b');

    const returning = choosePrimerSdk('org-b');
    const other = choosePrimerSdk('org-a');
    await jest.advanceTimersByTimeAsync(PRIMER_CHECKOUT_LOAD_TIMEOUT_MS);
    await expect(other).resolves.toMatchObject({ sdk: 'legacy' });
    fail(new TypeError('timeout'));

    await expect(returning).resolves.toMatchObject({ sdk: 'checkout' });
    sessionStorage.clear();
    window.location.href = 'http://localhost/';
    await expect(choosePrimerSdk('org-b')).resolves.toMatchObject({
      sdk: 'checkout',
    });
  });

  test('a host that fails after the page moved to v2 does not bring in the CDN copy', async () => {
    jest.useFakeTimers();
    let fail: (error: Error) => void = () => undefined;
    ownHost.mockImplementation(
      () => new Promise((_resolve, reject) => (fail = reject))
    );
    legacySdk.mockResolvedValue(undefined);

    const choice = choosePrimerSdk('org');
    await jest.advanceTimersByTimeAsync(PRIMER_CHECKOUT_LOAD_TIMEOUT_MS);
    await choice;
    fail(new TypeError('timeout'));
    await jest.advanceTimersByTimeAsync(0);

    expect(cdn).not.toHaveBeenCalled();
  });

  test('a return that expired does not hold v2 back', async () => {
    ownHost.mockImplementation(missing);
    cdn.mockImplementation(missing);
    legacySdk.mockResolvedValue(undefined);
    returnFromBank();
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 61 * 60 * 1000);

    await expect(choosePrimerSdk('org')).resolves.toMatchObject({
      sdk: 'legacy',
    });
    expect(window.location.href).toBe('http://localhost/');
    jest.mocked(Date.now).mockRestore();
  });
});

describe('a primer_sdk=checkout session on checkout-web v2', () => {
  beforeEach(() => {
    ownHost.mockImplementation(missing);
    cdn.mockImplementation(missing);
  });

  test('initMethod renders the method on the same session and reports the fallback once, outside the sample', async () => {
    const createHeadless = installLegacyPrimer(['PAYPAL', 'GOOGLE_PAY']);
    const options = methodOptions();
    const onRenderSuccess = jest.fn();

    await initMethod(PaymentMethod.PAYPAL, document.createElement('div'), {
      ...options,
      onRenderSuccess,
    });
    await initMethod(
      PaymentMethod.GOOGLE_PAY,
      document.createElement('div'),
      methodOptions()
    );

    expect(onRenderSuccess).toHaveBeenCalledWith(PaymentMethod.PAYPAL);
    expect(createHeadless.mock.calls[0][0]).toBe('token-1');
    expect(document.querySelector('primer-checkout')).toBeNull();
    expect(fallbackReports()).toEqual([
      ['initMethod', 'PRIMER_JS_LEGACY', '/sdk_report/org/ready'],
    ]);
  });

  test('a method group runs all its methods on v2 and has no iDEAL', async () => {
    const createHeadless = installLegacyPrimer(['PAYPAL', 'ADYEN_IDEAL']);
    const group = createMethodGroup(methodOptions());

    const [paypal, ideal] = await Promise.allSettled([
      group.initMethod(PaymentMethod.PAYPAL, document.createElement('div')),
      group.initMethod(
        PaymentMethod.ADYEN_IDEAL,
        document.createElement('div')
      ),
    ]);

    expect(paypal.status).toBe('fulfilled');
    expect((ideal as PromiseRejectedResult).reason).toBeInstanceOf(
      PaymentMethodUnavailableError
    );
    expect(createHeadless).toHaveBeenCalled();
  });

  test('iDEAL is refused as unavailable even when v2 offers nothing else', async () => {
    const createHeadless = installLegacyPrimer(['ADYEN_IDEAL']);
    const onRenderError = jest.fn();
    const element = () => document.createElement('div');

    await expect(
      initMethod(PaymentMethod.ADYEN_IDEAL, element(), {
        ...methodOptions(),
        onRenderError,
      })
    ).rejects.toBeInstanceOf(PaymentMethodUnavailableError);
    await expect(
      createMethodGroup(methodOptions()).initMethod(
        PaymentMethod.ADYEN_IDEAL,
        element()
      )
    ).rejects.toBeInstanceOf(PaymentMethodUnavailableError);

    expect(onRenderError).toHaveBeenCalledTimes(1);
    expect(onRenderError).toHaveBeenCalledWith(PaymentMethod.ADYEN_IDEAL);
    expect(createHeadless).not.toHaveBeenCalled();
  });

  test('createCheckout takes a card payment on the same session', async () => {
    let tokenize: (data: { token: string }, handler: unknown) => unknown = () =>
      undefined;
    const hostedInput = () => ({
      addEventListener: jest.fn(),
      render: async () => undefined,
      setDisabled: jest.fn(),
    });
    const handler = {
      handleSuccess: jest.fn(),
      handleFailure: jest.fn(),
      continueWithNewClientToken: jest.fn(),
    };
    legacySdk.mockImplementation(async () => {
      (window as unknown as { Primer: unknown }).Primer = {
        createHeadless: async (
          _token: string,
          options: {
            onTokenizeSuccess: typeof tokenize;
            onAvailablePaymentMethodsLoad: (items: unknown[]) => void;
          }
        ) => {
          tokenize = options.onTokenizeSuccess;
          return {
            start: async () =>
              options.onAvailablePaymentMethodsLoad([{ type: 'PAYMENT_CARD' }]),
            createPaymentMethodManager: async () => ({
              createHostedInputs: () => ({
                cardNumberInput: hostedInput(),
                expiryInput: hostedInput(),
                cvvInput: hostedInput(),
              }),
              setCardholderName: jest.fn(),
              removeHostedInputs: jest.fn(),
              validate: async () => ({ valid: true, validationErrors: [] }),
              submit: async () => tokenize({ token: 'card-token' }, handler),
            }),
          };
        },
      };
    });
    const session = (global.fetch as jest.Mock).getMockImplementation()!;
    const payments: Record<string, unknown>[] = [];
    (global.fetch as jest.Mock).mockImplementation(async (url, init) => {
      if (!String(url).includes('create_payment')) {
        return session();
      }
      payments.push(JSON.parse(init.body));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'success',
          data: { checkout_status: 'succeeded', order_id: `order-${userSeq}` },
        }),
      };
    });
    document.body.innerHTML = `<div id="checkout"><div id="number"></div>
      <div id="expiry"></div><div id="cvv"></div><button id="pay"></button>
      <div id="paypal"></div><div id="google"></div><div id="apple"></div></div>`;
    const options = methodOptions();
    const onSuccess = jest.fn();

    const checkout = await createCheckout({
      orgId: options.orgId,
      apiConfig: { baseUrl: options.baseUrl },
      priceId: options.priceId,
      customer: { externalId: options.externalId, email: 'a@b.test' },
      container: '#checkout',
      cardSelectors: {
        cardNumber: '#number',
        expiryDate: '#expiry',
        cvv: '#cvv',
        button: '#pay',
      },
      paymentButtonSelectors: {
        paypal: '#paypal',
        googlePay: '#google',
        applePay: '#apple',
      },
      onSuccess,
    });
    document.querySelector<HTMLButtonElement>('#pay')!.click();
    await new Promise(resolve => setTimeout(resolve, 20));

    expect(payments).toEqual([
      expect.objectContaining({
        order_id: `order-${userSeq}`,
        payment_method_token: 'card-token',
      }),
    ]);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    await checkout.destroy();
  });

  test('two checkouts of one session each show their buttons and get their own payment', async () => {
    legacySdk.mockImplementation(async () => {
      (window as unknown as { Primer: unknown }).Primer = {
        createHeadless: async (
          _token: string,
          options: {
            onTokenizeSuccess: (data: unknown, handler: unknown) => unknown;
            onAvailablePaymentMethodsLoad: (items: unknown[]) => void;
          }
        ) => ({
          start: async () =>
            options.onAvailablePaymentMethodsLoad([{ type: 'PAYPAL' }]),
          createPaymentMethodManager: async () => ({
            createButton: () => {
              const button = document.createElement('button');
              button.onclick = () =>
                options.onTokenizeSuccess(
                  { token: 'paypal-token' },
                  {
                    handleSuccess: jest.fn(),
                    handleFailure: jest.fn(),
                    continueWithNewClientToken: jest.fn(),
                  }
                );
              return {
                render: async (node: HTMLElement) => node.appendChild(button),
                setDisabled: jest.fn(),
                clean: () => button.remove(),
              };
            },
          }),
        }),
      };
    });
    const session = (global.fetch as jest.Mock).getMockImplementation()!;
    (global.fetch as jest.Mock).mockImplementation(async url =>
      String(url).includes('create_payment')
        ? {
            ok: true,
            status: 200,
            json: async () => ({
              status: 'success',
              data: {
                checkout_status: 'succeeded',
                order_id: `order-${userSeq}`,
              },
            }),
          }
        : session()
    );
    const options = methodOptions();
    const mount = (name: string, onSuccess: () => void) => {
      const container = document.createElement('div');
      container.id = name;
      container.innerHTML = ['number', 'expiry', 'cvv', 'pay']
        .concat(['paypal', 'google', 'apple'])
        .map(part => `<div id="${name}-${part}"></div>`)
        .join('');
      document.body.appendChild(container);
      return createCheckout({
        orgId: options.orgId,
        apiConfig: { baseUrl: options.baseUrl },
        priceId: options.priceId,
        customer: { externalId: options.externalId, email: 'a@b.test' },
        container: `#${name}`,
        cardSelectors: {
          cardNumber: `#${name}-number`,
          expiryDate: `#${name}-expiry`,
          cvv: `#${name}-cvv`,
          button: `#${name}-pay`,
        },
        paymentButtonSelectors: {
          paypal: `#${name}-paypal`,
          googlePay: `#${name}-google`,
          applePay: `#${name}-apple`,
        },
        onSuccess,
      });
    };
    const firstPaid = jest.fn();
    const secondPaid = jest.fn();

    const [first, second] = await Promise.all([
      mount('first', firstPaid),
      mount('second', secondPaid),
    ]);
    const buttons = (name: string) =>
      document.querySelectorAll<HTMLButtonElement>(`#${name}-paypal button`);

    expect(second.orderId).toBe(first.orderId);
    expect(buttons('first')).toHaveLength(1);
    expect(buttons('second')).toHaveLength(1);
    await first.destroy();
    buttons('second')[0].click();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(secondPaid).toHaveBeenCalledTimes(1);
    expect(firstPaid).not.toHaveBeenCalled();
    await second.destroy();
  });

  test('a group destroyed while the module loads renders nothing and sends no crash report', async () => {
    let fail: (error: Error) => void = () => undefined;
    ownHost.mockImplementation(
      () => new Promise((_resolve, reject) => (fail = reject))
    );
    const createHeadless = installLegacyPrimer(['PAYPAL']);
    const element = document.createElement('div');
    const group = createMethodGroup(methodOptions());

    const paypal = group.initMethod(PaymentMethod.PAYPAL, element);
    paypal.catch(() => undefined);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(ownHost).toHaveBeenCalledTimes(1);
    await group.destroy();
    fail(new TypeError('404'));

    await expect(paypal).rejects.toThrow('destroyed while it was loading');
    expect(createHeadless).not.toHaveBeenCalled();
    expect(document.querySelectorAll('img')).toHaveLength(0);
  });

  test('a failure of both SDKs rejects the call', async () => {
    legacySdk.mockRejectedValue(new Error('offline'));

    await expect(
      initMethod(
        PaymentMethod.PAYPAL,
        document.createElement('div'),
        methodOptions()
      )
    ).rejects.toThrow('Failed to load Primer Checkout');
  });

  test('getAvailablePaymentMethods lists what v2 offers, without iDEAL', async () => {
    installLegacyPrimer(['PAYMENT_CARD', 'PAYPAL', 'ADYEN_IDEAL']);

    const methods = await getAvailablePaymentMethods({
      orgId: 'org',
      baseUrl: 'https://billing.test',
    });

    expect([...methods].sort()).toEqual(['PAYMENT_CARD', 'PAYPAL']);
    expect(fallbackReports()).toEqual([
      [
        'getAvailablePaymentMethods',
        'PRIMER_JS_LEGACY',
        '/sdk_report/org/ready',
      ],
    ]);
  });

  test('getAvailablePaymentMethods is empty when v2 offers only iDEAL', async () => {
    installLegacyPrimer(['ADYEN_IDEAL']);

    await expect(
      getAvailablePaymentMethods({
        orgId: 'org',
        baseUrl: 'https://billing.test',
      })
    ).resolves.toEqual([]);
  });

  test('getAvailablePaymentMethods still fails when v2 offers nothing', async () => {
    installLegacyPrimer([]);

    await expect(
      getAvailablePaymentMethods({
        orgId: 'org',
        baseUrl: 'https://billing.test',
      })
    ).rejects.toThrow('Failed to create Primer headless checkout');
  });
});
