/**
 * @jest-environment jsdom
 */

import { createMethodGroup, initMethod } from '../src/api';
import { PaymentMethod } from '../src/enums';
import sessionService from '../src/shared/services/session-service';
import PrimerWrapper from '../src/primer-wrapper';
import { PaymentMethodUnavailableError } from '../src/errors';
import * as errorImage from '../src/utils/error-image';

jest.mock('../src/primer-wrapper', () =>
  jest.fn(() => ({
    initializeHeadlessCheckout: jest.fn().mockResolvedValue(undefined),
    initMethod: jest.fn().mockResolvedValue({
      setDisabled: jest.fn(),
      destroy: jest.fn(),
    }),
    refreshClientSession: jest.fn().mockResolvedValue(undefined),
    destroy: jest.fn().mockResolvedValue(undefined),
    disableButtons: jest.fn(),
  }))
);

jest.mock('../src/skins/card', () =>
  jest.fn(() => ({
    init: jest.fn(),
    getCheckoutOptions: jest.fn(() => ({ cardElements: {} })),
    onInputError: jest.fn(),
    onMethodRender: jest.fn(),
    onDestroy: jest.fn(),
  }))
);

const fetchMock = () => global.fetch as jest.MockedFunction<typeof fetch>;

function callsTo(endpoint: string) {
  return fetchMock().mock.calls.filter(([url]) =>
    String(url).includes(endpoint)
  );
}

function bodyOf(call: Parameters<typeof fetch>) {
  return JSON.parse(String(call[1]?.body));
}

function json(body: unknown): Promise<Response> {
  return Promise.resolve({
    ok: true,
    json: () => Promise.resolve(body),
  } as Response);
}

const recalcBody = {
  status: 'success',
  data: {
    amount_total: 1100,
    tax_amount: 100,
    currency: 'USD',
    tax_behavior: 'exclusive',
  },
};

let customerSeq = 0;

function respondByEndpoint(
  recalc: () => Promise<Response> = () => json(recalcBody)
) {
  const orderId = `order-${++customerSeq}`;
  fetchMock().mockImplementation(url => {
    const path = String(url);
    if (path.includes('create_client_session')) {
      return json({
        status: 'success',
        data: {
          client_token: 'ct',
          order_id: orderId,
          tax_enabled: true,
          detected_country_code: 'NL',
        },
      });
    }
    if (path.includes('recalculate_tax')) {
      return recalc();
    }
    return json({ status: 'success', data: {} });
  });
  return orderId;
}

const WALLETS = [
  PaymentMethod.APPLE_PAY,
  PaymentMethod.GOOGLE_PAY,
  PaymentMethod.PAYPAL,
];

function primerOptionsFor(method: PaymentMethod) {
  return (PrimerWrapper as unknown as jest.Mock).mock.results
    .map(result => result.value.initializeHeadlessCheckout.mock.calls[0])
    .find(call => call?.[2] === method)[1];
}

const primerHandler = () => ({
  handleSuccess: jest.fn(),
  handleFailure: jest.fn(),
  continueWithNewClientToken: jest.fn(),
});

async function mountGroup(onTaxChange = jest.fn()) {
  const group = createMethodGroup({
    orgId: 'org_123',
    baseUrl: 'https://api.example.com',
    priceId: 'price_b',
    externalId: `user-${customerSeq}`,
    onTaxChange,
  });
  const handles = await Promise.all(
    WALLETS.map(method =>
      group.initMethod(method, document.createElement('div'))
    )
  );
  return { group, handles, onTaxChange };
}

describe('createMethodGroup', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    fetchMock().mockReset();
    sessionService.clearCache();
  });
  afterEach(() => jest.useRealTimers());

  test('all methods share one client session', async () => {
    respondByEndpoint();
    await mountGroup();

    expect(callsTo('create_client_session')).toHaveLength(1);
  });

  test('a plan switch moves the order once and recalculates the tax once for every method', async () => {
    const orderId = respondByEndpoint();
    const { handles, onTaxChange } = await mountGroup();
    onTaxChange.mockClear();

    await Promise.all(handles.map(handle => handle.updatePrice('price_a')));
    await jest.advanceTimersByTimeAsync(1000);

    expect(callsTo('update_client_session')).toHaveLength(1);
    expect(bodyOf(callsTo('update_client_session')[0])).toMatchObject({
      order_id: orderId,
      pp_ident: 'price_a',
    });
    expect(callsTo('recalculate_tax')).toHaveLength(1);
    expect(onTaxChange).toHaveBeenCalledTimes(WALLETS.length);
    expect(onTaxChange).toHaveBeenCalledWith(
      expect.objectContaining({ amountTotal: 1100, taxAmount: 100 })
    );
  });

  test('a payment in progress on any method of the group locks the price for all', async () => {
    const orderId = respondByEndpoint();
    const respond = fetchMock().getMockImplementation()!;
    let releasePayment = () => {};
    fetchMock().mockImplementation((url, init) =>
      String(url).includes('create_payment')
        ? new Promise<Response>(resolve => {
            releasePayment = () =>
              resolve(
                json({
                  status: 'success',
                  data: { order_id: orderId, checkout_status: 'succeeded' },
                })
              );
          })
        : respond(url, init)
    );
    (PrimerWrapper as unknown as jest.Mock).mockClear();
    const { group } = await mountGroup();
    const paypal = primerOptionsFor(PaymentMethod.PAYPAL);
    paypal.onTokenizeShouldStart({ paymentMethodType: PaymentMethod.PAYPAL });
    const paying = paypal.onTokenizeSuccess(
      { token: 'pm_paypal' },
      primerHandler()
    );
    await jest.advanceTimersByTimeAsync(0);

    await expect(group.updatePrice('price_a')).rejects.toThrow(
      'Cannot update price while payment is processing'
    );
    expect(callsTo('update_client_session')).toHaveLength(0);

    releasePayment();
    await paying;
  });

  test('the group updatePrice is the same as calling it on one handle', async () => {
    respondByEndpoint();
    const { group } = await mountGroup();

    await group.updatePrice('price_a');
    await group.updatePrice('price_c');
    await group.updatePrice('price_c');

    expect(
      callsTo('update_client_session').map(call => bodyOf(call).pp_ident)
    ).toEqual(['price_a', 'price_c']);
  });

  test('a recalculation started for the old price is not reported after a plan switch', async () => {
    let releaseStale: (response: Response) => void = () => undefined;
    let recalcs = 0;
    respondByEndpoint(() =>
      ++recalcs === 1
        ? new Promise<Response>(resolve => (releaseStale = resolve))
        : json(recalcBody)
    );
    const { group, handles, onTaxChange } = await mountGroup();

    await group.updatePrice('price_a');
    await jest.advanceTimersByTimeAsync(1000);
    onTaxChange.mockClear();

    await handles[0].updatePrice('price_c');
    releaseStale({
      ok: true,
      json: () => Promise.resolve(recalcBody),
    } as Response);
    await jest.advanceTimersByTimeAsync(0);
    expect(onTaxChange).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(1000);
    expect(onTaxChange).toHaveBeenCalledTimes(WALLETS.length);
  });

  test('an address change while a plan switch is pending recalculates only after the switch', async () => {
    let releaseSwitch: () => void = () => undefined;
    let switchStarted = false;
    let switched = false;
    const recalcAfterSwitch: boolean[] = [];
    respondByEndpoint(() => {
      recalcAfterSwitch.push(switched);
      return json(recalcBody);
    });
    const createSession = fetchMock().getMockImplementation();
    fetchMock().mockImplementation(async (url, init) => {
      if (String(url).includes('update_client_session')) {
        switchStarted = true;
        await new Promise<void>(resolve => (releaseSwitch = resolve));
        switched = true;
        return json({ status: 'success', data: {} });
      }
      return createSession!(url, init);
    });
    const { group, onTaxChange } = await mountGroup();
    onTaxChange.mockClear();

    const priceUpdate = group.updatePrice('price_a');
    await jest.advanceTimersByTimeAsync(0);
    expect(switchStarted).toBe(true);
    group.scheduleTaxRecalc();
    await jest.advanceTimersByTimeAsync(2000);
    expect(recalcAfterSwitch).toEqual([]);

    releaseSwitch();
    await priceUpdate;
    await jest.advanceTimersByTimeAsync(2000);

    expect(recalcAfterSwitch).toEqual([true]);
    expect(onTaxChange).toHaveBeenCalledTimes(WALLETS.length);
  });

  test('a destroyed method gets no more tax updates, the others do', async () => {
    respondByEndpoint();
    const { handles, onTaxChange } = await mountGroup();
    await handles[0].destroy?.();
    onTaxChange.mockClear();

    await handles[1].updatePrice('price_a');
    await jest.advanceTimersByTimeAsync(1000);

    expect(onTaxChange).toHaveBeenCalledTimes(WALLETS.length - 1);
  });

  test('a failed recalculation reaches every method', async () => {
    respondByEndpoint(() =>
      json({ status: 'error', error: [{ msg: 'bad address' }] })
    );
    const onTaxError = jest.fn();
    const group = createMethodGroup({
      orgId: 'org_123',
      baseUrl: 'https://api.example.com',
      priceId: 'price_b',
      externalId: `user-${customerSeq}`,
      onTaxError,
    });
    await Promise.all(
      WALLETS.map(method =>
        group.initMethod(method, document.createElement('div'))
      )
    );
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    await group.updatePrice('price_a');
    await jest.advanceTimersByTimeAsync(10000);

    expect(callsTo('recalculate_tax').length).toBeGreaterThan(0);
    expect(onTaxError).toHaveBeenCalledTimes(WALLETS.length);
  });

  test('each method keeps its own button options', async () => {
    respondByEndpoint();
    const group = createMethodGroup({
      orgId: 'org_123',
      baseUrl: 'https://api.example.com',
      priceId: 'price_b',
      externalId: `user-${customerSeq}`,
      applePay: { buttonStyle: 'black' },
    });
    const wrappers = PrimerWrapper as unknown as jest.Mock;
    wrappers.mockClear();

    await group.initMethod(
      PaymentMethod.APPLE_PAY,
      document.createElement('div'),
      { applePay: { buttonStyle: 'white' } }
    );
    await group.initMethod(
      PaymentMethod.GOOGLE_PAY,
      document.createElement('div')
    );

    const [whiteWrapper, defaultWrapper] = wrappers.mock.results.map(
      result => result.value.initializeHeadlessCheckout.mock.calls[0][1]
    );
    expect(whiteWrapper.applePay).toMatchObject({ buttonStyle: 'white' });
    expect(defaultWrapper.applePay).toMatchObject({ buttonStyle: 'black' });
  });

  test('initMethod without a group keeps one session and one update per method', async () => {
    respondByEndpoint();
    const options = {
      orgId: 'org_123',
      baseUrl: 'https://api.example.com',
      priceId: 'price_b',
      externalId: `user-${customerSeq}`,
      sessionScope: 'legacy',
    };
    const handles = await Promise.all(
      WALLETS.map(method =>
        initMethod(method, document.createElement('div'), options)
      )
    );

    await Promise.all(handles.map(handle => handle.updatePrice('price_a')));

    expect(callsTo('create_client_session')).toHaveLength(1);
    expect(callsTo('update_client_session')).toHaveLength(WALLETS.length);
  });

  test('onPaymentStarted gets the method and the session order', async () => {
    const orderId = respondByEndpoint();
    const group = createMethodGroup({
      orgId: 'org_123',
      baseUrl: 'https://api.example.com',
      priceId: 'price_b',
      externalId: `user-${customerSeq}`,
    });
    const onPaymentStarted = jest.fn();
    (PrimerWrapper as unknown as jest.Mock).mockClear();
    await group.initMethod(
      PaymentMethod.GOOGLE_PAY,
      document.createElement('div'),
      { onPaymentStarted }
    );

    primerOptionsFor(PaymentMethod.GOOGLE_PAY).onTokenizeShouldStart({
      paymentMethodType: PaymentMethod.GOOGLE_PAY,
    });

    expect(onPaymentStarted).toHaveBeenCalledWith(PaymentMethod.GOOGLE_PAY, {
      orderId,
    });
  });

  test('after a card decline the price update and the next payment use the same order', async () => {
    const orderId = respondByEndpoint();
    const respond = fetchMock().getMockImplementation()!;
    fetchMock().mockImplementation((url, init) =>
      String(url).includes('create_payment')
        ? json({
            status: 'success',
            data: {
              order_id: 'order-declined',
              checkout_status: 'failed',
              decline_code: 'INSUFFICIENT_FUNDS',
            },
          })
        : respond(url, init)
    );
    const group = createMethodGroup({
      orgId: 'org_123',
      baseUrl: 'https://api.example.com',
      priceId: 'price_b',
      externalId: `user-${customerSeq}`,
    });
    const onPaymentFail = jest.fn();
    (PrimerWrapper as unknown as jest.Mock).mockClear();
    await group.initMethod(
      PaymentMethod.APPLE_PAY,
      document.createElement('div')
    );
    await group.initMethod(
      PaymentMethod.PAYMENT_CARD,
      document.createElement('div'),
      { onPaymentFail }
    );
    const card = primerOptionsFor(PaymentMethod.PAYMENT_CARD);
    const payByCard = async () => {
      card.onTokenizeShouldStart({
        paymentMethodType: PaymentMethod.PAYMENT_CARD,
      });
      await card.onTokenizeSuccess({ token: 'pm_card' }, primerHandler());
    };

    await payByCard();
    await group.updatePrice('price_a');
    await payByCard();

    expect(onPaymentFail).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: 'order-declined' })
    );
    expect(bodyOf(callsTo('update_client_session')[0]).order_id).toBe(orderId);
    expect(
      callsTo('create_payment').map(call => bodyOf(call).order_id)
    ).toEqual([orderId, orderId]);
  });

  test('another method paying the shared order ends a closed iDEAL page check', async () => {
    jest.useFakeTimers();
    try {
      const orderId = respondByEndpoint();
      const respond = fetchMock().getMockImplementation()!;
      fetchMock().mockImplementation((url, init) => {
        const path = String(url);
        if (path.includes('create_payment')) {
          return json({
            status: 'success',
            data: { order_id: orderId, action_required_token: 'redirect' },
          });
        }
        if (path.includes('order_status')) {
          return json({
            status: 'success',
            data: { order_id: orderId, checkout_status: 'processing' },
          });
        }
        return respond(url, init);
      });
      const group = createMethodGroup({
        orgId: 'org_123',
        baseUrl: 'https://api.example.com',
        priceId: 'price_b',
        externalId: `user-${customerSeq}`,
      });
      const onPaymentFail = jest.fn();
      (PrimerWrapper as unknown as jest.Mock).mockClear();
      await group.initMethod(
        PaymentMethod.ADYEN_IDEAL,
        document.createElement('div'),
        { onPaymentFail }
      );
      await group.initMethod(
        PaymentMethod.GOOGLE_PAY,
        document.createElement('div')
      );
      const ideal = primerOptionsFor(PaymentMethod.ADYEN_IDEAL);
      ideal.onTokenizeShouldStart({
        paymentMethodType: PaymentMethod.ADYEN_IDEAL,
      });
      ideal.onTokenizeStart();
      await ideal.onTokenizeSuccess({ token: 'pm_ideal' }, primerHandler());
      ideal.onPaymentMethodAction('PAYMENT_METHOD_UNSELECTED');
      await jest.advanceTimersByTimeAsync(1000);

      primerOptionsFor(PaymentMethod.GOOGLE_PAY).onTokenizeShouldStart({
        paymentMethodType: PaymentMethod.GOOGLE_PAY,
      });
      const polls = callsTo('order_status').length;
      await jest.advanceTimersByTimeAsync(15000);

      expect(callsTo('order_status')).toHaveLength(polls);
      expect(onPaymentFail).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('iDEAL button text', () => {
  const idealTexts = { payWithIdeal: 'Betalen met iDEAL' };

  const idealRenderOptions = () =>
    (PrimerWrapper as unknown as jest.Mock).mock.results
      .flatMap(result => result.value.initMethod.mock.calls)
      .find(call => call[0] === PaymentMethod.ADYEN_IDEAL)[2];

  beforeEach(() => {
    (PrimerWrapper as unknown as jest.Mock).mockClear();
  });

  test('initMethod passes the texts to the iDEAL button', async () => {
    respondByEndpoint();
    await initMethod(PaymentMethod.ADYEN_IDEAL, document.createElement('div'), {
      orgId: 'org_123',
      baseUrl: 'https://api.example.com',
      priceId: 'price_b',
      externalId: `user-${customerSeq}`,
      texts: idealTexts,
    });

    expect(idealRenderOptions().texts.payWithIdeal).toBe('Betalen met iDEAL');
  });

  test('a method group sends no crash report for iDEAL Primer does not offer', async () => {
    respondByEndpoint();
    const crashReport = jest.spyOn(errorImage, 'getErrorImage');
    const group = createMethodGroup({
      orgId: 'org_123',
      baseUrl: 'https://api.example.com',
      priceId: 'price_b',
      externalId: `user-${customerSeq}`,
    });
    const unavailable = new PaymentMethodUnavailableError(
      PaymentMethod.ADYEN_IDEAL
    );
    (PrimerWrapper as unknown as jest.Mock).mockImplementationOnce(() => ({
      initializeHeadlessCheckout: jest.fn().mockResolvedValue(undefined),
      initMethod: jest.fn().mockRejectedValue(unavailable),
      refreshClientSession: jest.fn().mockResolvedValue(undefined),
      destroy: jest.fn().mockResolvedValue(undefined),
      disableButtons: jest.fn(),
    }));

    await expect(
      group.initMethod(PaymentMethod.ADYEN_IDEAL, document.createElement('div'))
    ).rejects.toBe(unavailable);
    expect(crashReport).not.toHaveBeenCalled();
    crashReport.mockRestore();
  });

  test('a method group passes its texts to the iDEAL button', async () => {
    respondByEndpoint();
    const group = createMethodGroup({
      orgId: 'org_123',
      baseUrl: 'https://api.example.com',
      priceId: 'price_b',
      externalId: `user-${customerSeq}`,
      texts: idealTexts,
    });
    await group.initMethod(
      PaymentMethod.ADYEN_IDEAL,
      document.createElement('div')
    );

    expect(idealRenderOptions().texts.payWithIdeal).toBe('Betalen met iDEAL');
  });
});
