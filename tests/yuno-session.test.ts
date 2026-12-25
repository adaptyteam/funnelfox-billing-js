import { PaymentMethod } from '../src/enums';
import type { CreateCheckoutOptions } from '../src/types';
import {
  setup,
  cleanup,
  Shop,
  primer,
  reply,
  card,
  order,
  proof,
  descriptor,
  selected,
  options,
  tick,
  origin,
  deferred,
  Answer,
  stripeOptions,
  token,
} from './helpers/yuno';
let shop: Shop;
beforeEach(() => {
  shop = setup();
});
afterEach(cleanup);
test.each(['inclusive', 'exclusive'] as const)(
  'reports a fixed %s total once without exposing the checkout session',
  async behavior => {
    const onTaxChange = jest.fn();
    shop.routes.create_client_session = () =>
      reply({
        ...selected,
        amount_total: selected.amount,
        tax_behavior: behavior,
        tax_amount: behavior === 'exclusive' ? 100 : 0,
        tax_inclusive_amount: behavior === 'inclusive' ? 100 : null,
      });
    const checkout = await shop.checkout({ onTaxChange });
    expect(onTaxChange.mock.calls).toEqual([
      [
        {
          currency: 'EUR',
          amountTotal: 1250,
          taxBehavior: behavior,
          taxAmount: 100,
        },
      ],
    ]);
    expect(shop.calls).toHaveLength(1);
    shop.clean(onTaxChange.mock.calls);
    await checkout.destroy();
  }
);

const legacy = { paymentMethodOrder: undefined };
const direct = { ...stripeOptions, baseUrl: origin };
const session = 'create_client_session';

async function rejected(request: Promise<unknown>) {
  const failed = request.then(
    () => null,
    error => error
  );
  await tick(5000);
  const error = await failed;
  expect(error).toBeInstanceOf(Error);
  shop.clean(error);
  return error;
}
function noProvider() {
  for (const provider of [
    shop.render,
    shop.headless,
    shop.load,
    shop.stripe,
    shop.airwallex,
    shop.radar,
    shop.initialize,
  ]) {
    expect(provider.mock.calls.length).toBe(0);
  }
  expect(shop.matching('create_payment')).toHaveLength(0);
}

test.each<[string, Partial<CreateCheckoutOptions>]>([
  ['implicit', legacy],
  ['mixed', { paymentMethodOrder: [card, PaymentMethod.PAYPAL] }],
  ['tax', { enableTax: true }],
  ['template', { template: 'tiles' }],
  ['locale', { locale: 'de' }],
  ['region', { apiConfig: { baseUrl: origin, region: 'other' } }],
  ['fallback', { clientMetadata: { ff_one_click_fallback_order_id: order } }],
  ['missing digest', {}],
])('no Yuno selection for %s', async (name, extra) => {
  if (name === 'missing digest') Reflect.deleteProperty(crypto, 'subtle');
  shop.routes[session] = () => reply(primer);
  const checkout = await shop.checkout({ checkoutGrant: undefined, ...extra });
  expect(shop.calls).toHaveLength(1);
  expect(shop.calls[0].body).not.toHaveProperty('yuno_card_v2');
  expect(shop.render).toHaveBeenCalledTimes(1);
  expect(shop.load).not.toHaveBeenCalled();
  await checkout.destroy();
});

test.each([
  { client_token: 'unexpected' },
  { stripe_public_key: 'fixture' },
  { airwallex_risk_enabled: true },
  { order_id: 'bad' },
  { is_livemode: true },
  { tax_enabled: true },
  { amount: 0 },
  { amount: 1.75 },
  { amount_total: 1300, tax_amount: 50, tax_behavior: 'exclusive' },
  { amount_total: 1250, tax_amount: 1300, tax_behavior: 'exclusive' },
  { amount_total: 1250, tax_amount: -1, tax_behavior: 'exclusive' },
  { amount_total: 1250, tax_amount: 1.75, tax_behavior: 'exclusive' },
  {
    amount_total: 1250,
    tax_amount: 0,
    tax_behavior: 'inclusive',
    tax_inclusive_amount: 1300,
  },
  {
    amount_total: 1250,
    tax_amount: 20,
    tax_behavior: 'inclusive',
    tax_inclusive_amount: 20,
  },
  {
    amount_total: 1250,
    tax_amount: 20,
    tax_behavior: 'exclusive',
    tax_inclusive_amount: 20,
  },
  { amount_total: 1250, tax_amount: 20, tax_behavior: 'bogus' },
  { amount: Number.MAX_SAFE_INTEGER + 1 },
  { currency: 'eur' },
  { show_country_selector_field: true },
  { show_postal_code_field: true },
  { yuno: { ...descriptor, public_key: 'prod_fixture' } },
  { yuno: { ...descriptor, checkout_session: ' ' } },
  { yuno: { ...descriptor, attempt_id: 'bad' } },
  { yuno: { ...descriptor, checkout_proof: 'bad' } },
  { yuno: { ...descriptor, country_code: 'XX1' } },
  { yuno: null },
])(
  'malformed or conflicting response %# is rejected before any PSP or risk loader',
  async bad => {
    shop.radar.mockResolvedValue(null);
    shop.airwallex.mockResolvedValue('');
    shop.routes[session] = () => reply({ ...selected, ...bad });
    await rejected(shop.checkout());
    noProvider();
    expect(shop.calls).toHaveLength(1);
  }
);

test.each([200, 429])(
  'unsolicited descriptor on HTTP %i cannot fulfill or poison the shared session',
  async http => {
    shop.routes[session] = () => reply({ ...selected, ...primer }, http, 1);
    const first = shop.checkout(legacy);
    const sibling = shop.checkout({ ...legacy, container: '#other' });
    await Promise.all([rejected(first), rejected(sibling)]);
    noProvider();
    expect(shop.calls).toHaveLength(1);
    shop.routes[session] = () => reply(primer);
    const checkout = await shop.checkout(legacy);
    expect(shop.calls).toHaveLength(2);
    expect(shop.render).toHaveBeenCalledTimes(1);
    expect(checkout.isReady()).toBe(true);
    await checkout.destroy();
  }
);

test.each(['group', 'direct', 'simple', 'stripe', 'method'])(
  'rejects unsolicited descriptor for %s',
  async kind => {
    const { Billing } = shop;
    const root = document.querySelector<HTMLElement>('#checkout');
    const group = Billing.createMethodGroup(direct);
    shop.routes[session] = shop.routes.create_simple_client_session = () =>
      reply({ ...selected, ...primer });
    shop.stripe.mockResolvedValue(null);
    const invoke = {
      group: () => group.initMethod(card, root),
      direct: () =>
        Billing.createClientSession({ ...direct, ...{ yuno_card_v2: true } }),
      simple: () =>
        Billing.getAvailablePaymentMethods({
          orgId: options.orgId,
          baseUrl: origin,
        }),
      stripe: () => Billing.stripe.createCardForm(root, stripeOptions),
      method: () => Billing.initMethod(card, root, direct),
    }[kind];
    await rejected(invoke());
    expect(shop.calls).toHaveLength(1);
    expect(shop.calls[0].body).not.toHaveProperty('yuno_card_v2');
    noProvider();
    if (kind === 'group') {
      shop.routes[session] = () => reply(primer);
      await group.initMethod(card, root);
      expect(shop.calls).toHaveLength(2);
      await group.destroy();
    }
  }
);

test.each([
  [429, 2, 2000],
  [409, 25, 10000],
  [503, 0, 1000],
])('session recovers from %i with bounded wait', async (http, after, delay) => {
  shop.routes[session] = () =>
    shop.calls.length === 1 ? reply({}, http, after) : reply(primer);
  const ready = shop.checkout();
  await tick(delay - 1);
  expect(shop.calls).toHaveLength(1);
  await tick(1);
  const checkout = await ready;
  expect(checkout.isReady()).toBe(true);
  expect(shop.calls).toHaveLength(2);
  for (const call of shop.calls) expect(call.body.yuno_card_v2).toBe(true);
  expect(shop.events.filter(([key]) => key === 'error')).toHaveLength(0);
  expect(shop.render).toHaveBeenCalledTimes(1);
  await checkout.destroy();
});
test('late descriptor after session timeout cannot replace the retry result', async () => {
  const delayed = deferred<Answer>();
  shop.routes[session] = () =>
    shop.calls.length === 1 ? delayed.promise : reply(primer);
  const ready = shop.checkout();
  await tick(30001);
  expect(shop.calls[0].init.signal?.aborted).toBe(true);
  await tick(1000);
  const checkout = await ready;
  expect(shop.calls).toHaveLength(2);
  expect(shop.calls[1].init.signal).not.toBe(shop.calls[0].init.signal);
  delayed.resolve(reply(selected));
  await tick();
  expect(checkout.getStatus().orderId).toBe(order);
  expect(shop.load).not.toHaveBeenCalled();
  expect(shop.render).toHaveBeenCalledTimes(1);
  expect(shop.matching('create_payment')).toHaveLength(0);
  shop.clean();
  await checkout.destroy();
});
test('transient session failures stop after three requests without surfacing raw errors', async () => {
  shop.routes[session] = () => {
    throw Error(token.token);
  };
  await rejected(shop.checkout());
  expect(shop.calls).toHaveLength(3);
  noProvider();
  expect(shop.calls[0].body.yuno_card_v2).toBe(true);
});
test('any descriptor ends negotiation retries even on 429', async () => {
  shop.routes[session] = () => reply(selected, 429, 1);
  await rejected(shop.checkout());
  expect(shop.calls).toHaveLength(1);
  noProvider();
});
test.each(['price', 'destroy', 'selected'])(
  'shared session isolation and eviction after %s',
  async change => {
    shop.routes[session] = ({ body }) =>
      reply(body.yuno_card_v2 && change === 'selected' ? selected : primer);
    const a = await shop.checkout(legacy);
    const b = await shop.checkout({ container: '#other' });
    expect(shop.calls).toHaveLength(2);
    expect(shop.calls[1].body.yuno_card_v2).toBe(true);
    if (change === 'price') {
      shop.routes.update_client_session = () => reply(primer);
      await b.updatePrice('next');
    } else await b.destroy();
    document.body.insertAdjacentHTML(
      'beforeend',
      '<section id="third"></section>'
    );
    const c = await shop.checkout({ ...legacy, container: '#third' });
    expect(shop.matching(session)).toHaveLength(change === 'selected' ? 2 : 3);
    await a.destroy();
    await b.destroy();
    await c.destroy();
  }
);
test.each(['cancel', 'failure', 'success'])(
  'manual Primer %s keeps its event and loader sequence',
  async kind => {
    shop.routes[session] = () => reply({ ...primer, primer_sdk: 'checkout' });
    shop.routes.order_status = () =>
      reply({ order_id: order, checkout_status: 'succeeded' });
    const checkout = await shop.checkout();
    checkout.on('purchase-completed', () => shop.events.push(['completed']));
    const [hooks] = shop.manual;
    await hooks.beforePayment(card);
    if (kind === 'cancel') hooks.onCancel();
    if (kind === 'failure')
      await hooks.onFailure(Error('fixture refusal'), false);
    if (kind === 'success') hooks.onSuccess();
    await tick();
    expect(shop.observe()).toEqual([
      ['start', card, { orderId: order }],
      ['loader', true],
      kind === 'cancel'
        ? ['cancel']
        : kind === 'failure'
          ? ['failure', expect.anything()]
          : ['success', { orderId: order, status: 'succeeded' }],
      ['loader', false],
    ]);
    expect(checkout.getStatus().state).toBe(
      kind === 'success' ? 'completed' : 'ready'
    );
    await checkout.destroy();
  }
);
test('legacy Primer resume failure completes before releasing loader and returning ready', async () => {
  shop.routes[session] = () => reply(primer);
  shop.routes.resume_payment = () =>
    reply({ order_id: order, checkout_status: 'failed' });
  const checkout = await shop.checkout();
  checkout.on('purchase-completed', () => shop.events.push(['completed']));
  const config = shop.render.mock.calls[0][1] as {
    onResumeSuccess: (data: unknown, handler: unknown) => Promise<void>;
  };
  await config.onResumeSuccess(
    { resumeToken: 'fixture' },
    { handleFailure: jest.fn() }
  );
  expect(shop.observe()).toEqual([
    ['loader', true],
    ['failure', expect.anything()],
    ['completed'],
    ['loader', false],
  ]);
  expect(checkout.isReady()).toBe(true);
  await checkout.destroy();
});

test.each([
  'http://billing.test',
  'https://billing.test/#fragment',
  'https://fixture@billing.test',
])(
  'does not send selected data to an invalid billing origin %#',
  async baseUrl => {
    await rejected(shop.checkout({ apiConfig: { baseUrl } }));
    expect(shop.calls.some(({ body }) => body.yuno_card_v2)).toBe(false);
    noProvider();
  }
);
test('an ordinary checkout keeps its HTTPS API prefix outside card negotiation', async () => {
  shop.routes[session] = () => reply(primer);
  const baseUrl = 'https://shop.test/billing';
  const checkout = await shop.checkout({
    apiConfig: { baseUrl },
    checkoutGrant: undefined,
  });
  expect(checkout.isReady()).toBe(true);
  expect(shop.calls[0].url).toBe(baseUrl + '/fixture/v1/checkout/' + session);
  expect(shop.calls[0].body).not.toHaveProperty('yuno_card_v2');
  expect(shop.render).toHaveBeenCalledTimes(1);
  await checkout.destroy();
  await expect(
    shop.checkout({ apiConfig: { baseUrl }, checkoutGrant: proof })
  ).rejects.toThrow();
  expect(shop.calls).toHaveLength(1);
});

test.each(['container', 'control'])(
  'ordinary missing %s reports initialization failure once',
  async kind => {
    const onError = jest.fn();
    const onStatusChange = jest.fn();
    const selectors =
      kind === 'container'
        ? { container: '#absent' }
        : {
            cardSelectors: {
              cardNumber: '#absent',
              expiryDate: '#expiry',
              cvv: '#code',
              button: '#submit',
            },
            paymentButtonSelectors: {
              paypal: '#paypal',
              applePay: '#apple',
              googlePay: '#google',
            },
          };
    const failure = await rejected(
      shop.checkout({
        ...selectors,
        checkoutGrant: undefined,
        onError,
        onStatusChange,
      })
    );
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(failure);
    expect(onStatusChange.mock.calls.map(([state]) => state)).toEqual([
      'error',
    ]);
    expect(shop.calls).toHaveLength(kind === 'container' ? 1 : 0);
  }
);

test('hidden required name rejects before creating fields', async () => {
  shop.routes[session] = () =>
    reply({ ...selected, show_cardholder_name_field: true });
  await rejected(
    shop.checkout({ card: { cardholderName: { required: false } } })
  );
  noProvider();
});

test('custom selectors keep the original provider and controls', async () => {
  shop.routes[session] = () => reply(primer);
  const target = document.querySelector('#checkout');
  target.innerHTML =
    '<div id="number"></div><div id="expiry"></div><div id="code"></div><button id="submit"></button><div id="paypal"></div><div id="google"></div><div id="apple"></div>';
  const button = target.querySelector('#submit');
  const checkout = await shop.checkout({
    checkoutGrant: undefined,
    cardSelectors: {
      cardNumber: '#number',
      expiryDate: '#expiry',
      cvv: '#code',
      button: '#submit',
    },
    paymentButtonSelectors: {
      paypal: '#paypal',
      googlePay: '#google',
      applePay: '#apple',
    },
  });
  expect(shop.calls[0].body).not.toHaveProperty('yuno_card_v2');
  expect(shop.render).toHaveBeenCalledTimes(1);
  expect(target.querySelector('#submit') === button).toBe(true);
  await checkout.destroy();
});

test('legacy overlap before readiness does not claim the root exclusively', async () => {
  const delayed = deferred<Answer>();
  shop.routes[session] = ({ body }) =>
    body.pp_ident === 'plan'
      ? delayed.promise
      : reply({ ...primer, order_id: 'other' });
  const first = shop.checkout(legacy);
  await tick();
  const second = shop.checkout({ ...legacy, priceId: 'other' });
  await tick();
  delayed.resolve(reply(primer));
  const checkouts = await Promise.all([first, second]);
  expect(shop.render).toHaveBeenCalledTimes(2);
  expect(shop.calls.map(c => c.body.pp_ident)).toEqual(['plan', 'other']);
  for (const checkout of checkouts) await checkout.destroy();
});

describe('host lifetime', () => {
  test.each(['globalThis and flatMap', 'flatMap'])(
    'public import and legacy checkout without %s',
    async absent => {
      shop.routes[session] = () => reply(primer);
      const globals = Object.getOwnPropertyDescriptor(window, 'globalThis');
      const flat = Object.getOwnPropertyDescriptor(Array.prototype, 'flatMap');
      let ready = false;
      try {
        Reflect.deleteProperty(Array.prototype, 'flatMap');
        if (absent !== 'flatMap') Reflect.deleteProperty(window, 'globalThis');
        let client: typeof shop.Billing;
        jest.isolateModules(() => {
          client =
            jest.requireActual<typeof import('../src')>('../src').Billing;
        });
        const checkout = await shop.checkout(
          absent === 'flatMap' ? legacy : { checkoutGrant: undefined },
          client
        );
        ready = checkout.isReady();
        await checkout.destroy();
      } finally {
        if (globals) Object.defineProperty(window, 'globalThis', globals);
        Object.defineProperty(Array.prototype, 'flatMap', flat);
      }
      expect(ready).toBe(true);
      expect(shop.calls).toHaveLength(1);
      expect(shop.calls[0].body).not.toHaveProperty('yuno_card_v2');
      expect(shop.render).toHaveBeenCalledTimes(1);
      expect(shop.load).not.toHaveBeenCalled();
    }
  );

  test('selected card session rejects recurring wallet instructions', async () => {
    shop.routes[session] = () =>
      reply({
        ...selected,
        apple_pay_recurring_payment_request: {
          paymentDescription: 'Plan',
          regularBilling: { label: 'Plan', amount: '12.50' },
          managementURL: 'https://billing.test/plan',
        },
      });
    const error = await rejected(shop.checkout());
    expect(error.message).toBe('Card checkout unavailable');
    noProvider();
    expect(shop.calls).toHaveLength(1);
  });

  test('ordinary Primer rejects an empty token before cache and risk initialization', async () => {
    shop.radar.mockResolvedValue(null);
    shop.airwallex.mockResolvedValue('');
    shop.routes[session] = () =>
      reply(
        shop.matching(session).length === 1
          ? {
              ...primer,
              client_token: '',
              stripe_public_key: 'fixture',
              airwallex_risk_enabled: true,
            }
          : primer
      );
    const error = await rejected(shop.checkout(legacy));
    expect(error.message).toBe('Invalid checkout session');
    noProvider();
    expect(shop.matching(session)).toHaveLength(1);
    const retry = await shop.checkout(legacy);
    expect(shop.matching(session)).toHaveLength(2);
    expect(
      shop.matching(session).every(call => !('yuno_card_v2' in call.body))
    ).toBe(true);
    expect(shop.render).toHaveBeenCalledTimes(1);
    expect(retry.isReady()).toBe(true);
    await retry.destroy();
  });
});

test.each([
  { adyen_google_pay_merchant_id: 'fixture' },
  { adyen_payment_methods: { paymentMethods: [] } },
  { adyen_client_key: 'fixture' },
  { stripe_link_enabled: true },
  { is_link_enabled: true },
])(
  'selected session excludes other backend payment instructions %#',
  async conflict => {
    shop.routes[session] = () => reply({ ...selected, ...conflict });
    const error = await rejected(shop.checkout());
    expect(error.message).toBe('Card checkout unavailable');
    noProvider();
    expect(shop.calls).toHaveLength(1);
  }
);
