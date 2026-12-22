import { createHash } from 'crypto';
import { PaymentMethod } from '../src/enums';
import type { Billing } from '../src/types';
import {
  Shop,
  setup,
  cleanup,
  card,
  origin,
  options,
  stripeOptions,
  token,
  binding,
  descriptor,
  checkPrivate,
  reply,
  primer,
  tick,
  selected,
  status,
  submission,
} from './helpers/yuno';

const grant = (seed: string) =>
  createHash('sha256').update(seed).digest('base64url');
const checkoutGrant = grant('synthetic guest session');
const otherGrant = grant('another authorization');
const session = 'create_client_session';
let shop: Shop;

beforeEach(() => {
  shop = setup();
});
afterEach(cleanup);

function privateGrant(...extra: unknown[]) {
  const values = [checkoutGrant, otherGrant];
  checkPrivate(
    values,
    shop.publicOutputs(binding, token, values),
    shop.initialize.mock.calls,
    shop.make.mock.calls,
    shop.render.mock.calls,
    shop.headless.mock.calls,
    ...extra
  );
}

async function rejectPrivately(
  request: Promise<unknown>,
  message = 'Card checkout unavailable',
  raw?: unknown
) {
  const error = await request.then(
    () => null,
    reason => reason
  );
  expect(error).toBeInstanceOf(Error);
  expect(error.message).toBe(message);
  privateGrant(error);
  if (typeof raw === 'string' && raw.length >= 6)
    checkPrivate([raw], error, shop.publicOutputs());
}

test('a host can verify grant support before it creates a test customer', () => {
  const supported: typeof Billing.supportsCheckoutGrant =
    shop.Billing.supportsCheckoutGrant;
  expect(supported).toBe(true);
  expect(window.Billing).toBe(shop.Billing);
  expect(shop.matching(session)).toHaveLength(0);
});

test('retries keep each authorization with its own organization and buyer', async () => {
  shop.routes[session] = () =>
    shop.matching(session).length === 1 ? reply({}, 429, 1) : reply(primer);
  const a = { ...options, checkoutGrant };
  const pending = shop.Billing.createCheckout(a);
  await tick();
  expect(shop.matching(session)).toHaveLength(1);
  a.checkoutGrant = otherGrant;
  a.orgId = 'second';
  const b = await shop.checkout({
    orgId: 'second',
    container: '#other',
    checkoutGrant: otherGrant,
    customer: { ...options.customer, externalId: 'another' },
  });
  await tick(1000);
  const first = await pending;
  expect(
    shop
      .matching(session)
      .map(({ url, body }) => [url, body.external_id, body.yuno_checkout_grant])
  ).toEqual([
    [origin + '/fixture/v1/checkout/' + session, 'buyer', checkoutGrant],
    [origin + '/second/v1/checkout/' + session, 'another', otherGrant],
    [origin + '/fixture/v1/checkout/' + session, 'buyer', checkoutGrant],
  ]);
  checkPrivate(
    [checkoutGrant, otherGrant],
    first,
    b,
    shop.render.mock.calls,
    shop.reports,
    shop.events,
    shop.output,
    shop.calls.map(c => c.init.headers)
  );
  await b.destroy();
  await first.destroy();
});

test.each([false, true])(
  'a grant is sent only to Billing during protected negotiation, rotated=%s',
  async rotated => {
    const pair = {
      ...token,
      checkout_session: rotated
        ? token.checkout_session
        : descriptor.checkout_session,
    };
    const expected = { ...binding, yuno_submission_hash: submission(pair) };
    const request = { checkoutGrant, clientMetadata: { source: 'pilot' } };
    shop.routes[session] = () =>
      shop.matching(session).length === 1 ? reply({}, 429, 1) : reply(selected);
    const started = shop.checkout(request);
    await tick(1000);
    const checkout = await started;
    let dispatches = 0;
    let closed = false;
    let paid = false;
    shop.routes.create_payment = ({ body }) => {
      if (body.yuno_checkout_session === descriptor.checkout_session)
        dispatches++;
      else closed = true;
      throw Error('Simulated lost reply');
    };
    shop.routes.order_status = () =>
      reply({
        ...status(
          closed ? 'failed' : paid ? 'succeeded' : 'processing',
          closed ? 'closed' : 'created'
        ),
        yuno_submission_hash: expected.yuno_submission_hash,
      });
    const tx = shop.current();
    await shop.press();
    const outcome = tx.deliver(pair);
    await tick();
    expect(await outcome).toBe(rotated ? 'rejected' : 'continued');
    expect(shop.matching('create_payment').map(c => c.body)).toEqual([
      {
        ...expected,
        yuno_checkout_session: pair.checkout_session,
        yuno_payment_method_token: pair.token,
        idempotency_key: expect.any(String),
      },
    ]);
    expect(dispatches).toBe(rotated ? 0 : 1);
    expect(tx.challenge).toHaveBeenCalledTimes(rotated ? 0 : 1);
    expect(
      shop.observe().filter(([event]) => event === 'success')
    ).toHaveLength(0);
    if (!rotated) {
      paid = true;
      await tick(2100);
    }
    expect(checkout.getStatus().state).toBe(rotated ? 'error' : 'completed');
    expect(
      shop.events.filter(
        ([event]) => event === (rotated ? 'failure' : 'success')
      )
    ).toHaveLength(1);
    for (const call of shop.matching('order_status'))
      expect(call.body).toEqual(expected);
    expect(shop.matching('order_status')).toHaveLength(rotated ? 1 : 2);
    const attempts = shop.matching(session);
    expect(attempts).toHaveLength(2);
    for (const call of attempts) {
      expect(call.url).toBe(origin + '/fixture/v1/checkout/' + session);
      expect(call.init).toMatchObject({
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
      });
      expect(call.body).toEqual({
        region: 'default',
        integration_type: 'primer',
        pp_ident: options.priceId,
        external_id: options.customer.externalId,
        email_address: options.customer.email,
        country_code: options.customer.countryCode,
        client_metadata: { source: 'pilot' },
        yuno_card_v2: true,
        yuno_checkout_grant: checkoutGrant,
      });
    }
    expect(attempts[1].init.body).toBe(attempts[0].init.body);
    privateGrant(checkout);
    await checkout.destroy();
    privateGrant(checkout, tx.rejections);
  }
);

test('authorization never enters a Primer checkout or an ordinary session cache', async () => {
  shop.routes[session] = () => reply(primer);
  const first = await shop.checkout({ checkoutGrant });
  await first.destroy();
  const next = await shop.checkout({ checkoutGrant: otherGrant });
  await next.destroy();
  const ordinary = await shop.checkout({ paymentMethodOrder: undefined });
  expect(shop.matching(session).map(c => c.body.yuno_checkout_grant)).toEqual([
    checkoutGrant,
    otherGrant,
    undefined,
  ]);
  expect(shop.render).toHaveBeenCalledTimes(3);
  expect(shop.load).not.toHaveBeenCalled();
  privateGrant(first, next, ordinary);
  await ordinary.destroy();
});

test.each([
  null,
  '',
  ' ' + checkoutGrant,
  checkoutGrant.slice(1),
  'a'.repeat(43),
  checkoutGrant + '\n',
  { token: checkoutGrant },
])(
  'malformed explicit checkout grant %# fails before loading or reporting',
  async bad => {
    const request = { checkoutGrant: bad as string };
    await rejectPrivately(shop.checkout(request), undefined, bad);
    expect(shop.calls).toHaveLength(0);
    expect(shop.reports).toEqual([]);
    expect(shop.initialize).not.toHaveBeenCalled();
    expect(shop.render).not.toHaveBeenCalled();
    privateGrant();
  }
);

test.each([
  { enableTax: true },
  { paymentMethodOrder: [card, PaymentMethod.PAYPAL] },
  { apiConfig: { baseUrl: 'https://demo:synthetic@billing.test' } },
])(
  'no grant disclosure from an ineligible or untrusted checkout %#',
  async extra => {
    shop.routes[session] = () => reply(primer);
    await rejectPrivately(
      shop.checkout({ ...extra, checkoutGrant }),
      extra.apiConfig ? 'Invalid Billing origin' : undefined
    );
    expect(shop.calls).toHaveLength(0);
    expect(shop.reports).toEqual([]);
    expect(shop.render).not.toHaveBeenCalled();
    privateGrant();
  }
);

test('a legacy mount cannot downgrade an authorized negotiation or keep it blocked after teardown', async () => {
  shop.routes[session] = () => reply(primer);
  const legacy = await shop.checkout({ paymentMethodOrder: undefined });
  const nodes = Array.from(document.querySelector('#checkout').childNodes);
  await rejectPrivately(shop.checkout({ checkoutGrant }));
  expect(Array.from(document.querySelector('#checkout').childNodes)).toEqual(
    nodes
  );
  expect(shop.matching(session)).toHaveLength(1);
  expect(shop.render).toHaveBeenCalledTimes(1);
  await legacy.destroy();
  shop.routes[session] = () => reply(selected);
  const retry = await shop.checkout({ checkoutGrant: otherGrant });
  expect(shop.matching(session).map(c => c.body.yuno_checkout_grant)).toEqual([
    undefined,
    otherGrant,
  ]);
  privateGrant(retry);
  await retry.destroy();
});

test('a failed negotiation cannot expose an echoed grant in an error or callback', async () => {
  shop.routes[session] = () =>
    reply({ ...selected, detail: checkoutGrant }, 403);
  await rejectPrivately(shop.checkout({ checkoutGrant }));
  expect(shop.calls[0].body.yuno_checkout_grant).toBe(checkoutGrant);
  expect(shop.calls).toHaveLength(1);
});

test('a spread on direct and per-method clients cannot forward a checkout grant', async () => {
  shop.routes[session] = () => reply(primer);
  const input = {
    ...stripeOptions,
    baseUrl: origin,
    checkoutGrant,
    yuno_checkout_grant: checkoutGrant,
    yuno_card_v2: true,
  };
  await shop.Billing.createClientSession(input);
  const mount = await shop.Billing.initMethod(
    card,
    document.querySelector<HTMLElement>('#checkout'),
    input
  );
  expect(shop.matching(session)).toHaveLength(2);
  for (const { body } of shop.matching(session)) {
    expect(body).not.toHaveProperty('yuno_card_v2');
    expect(body).not.toHaveProperty('yuno_checkout_grant');
  }
  privateGrant(mount);
  await mount.destroy();
});

test.each(['metadata', 'origin', 'unprotected'])(
  'grant inspection catches the wrong session recipient or location, %s',
  async which => {
    const send = async (url: string, extra = {}) =>
      fetch(url, {
        method: 'POST',
        body: JSON.stringify({
          yuno_card_v2: true,
          yuno_checkout_grant: checkoutGrant,
          ...extra,
        }),
      }).catch(() => undefined);
    const url = origin + '/fixture/v1/checkout/' + session;
    await send(url);
    privateGrant();
    if (which === 'metadata')
      await send(url, { client_metadata: { extra: checkoutGrant } });
    if (which === 'origin')
      await send('https://other.invalid/fixture/v1/checkout/' + session);
    if (which === 'unprotected') await send(url, { yuno_card_v2: false });
    expect(() => privateGrant()).toThrow('Private checkout data disclosed');
  }
);

test('a checkout grant cannot downgrade in a browser without mount protection', async () => {
  let isolated: Shop['Billing'];
  const weak = Object.getOwnPropertyDescriptor(globalThis, 'WeakRef');
  try {
    Reflect.deleteProperty(globalThis, 'WeakRef');
    jest.isolateModules(() => {
      isolated = jest.requireActual<typeof import('../src')>('../src').Billing;
    });
  } finally {
    if (weak) Object.defineProperty(globalThis, 'WeakRef', weak);
  }
  shop.routes[session] = () => reply(primer);
  await rejectPrivately(shop.checkout({ checkoutGrant }, isolated));
  expect(shop.calls).toHaveLength(0);
  expect(shop.reports).toEqual([]);
  expect(shop.render).not.toHaveBeenCalled();
  privateGrant();
});

test.each([true, false])(
  'inherited Billing origin wins over a distinct configured default, authorized=%s',
  async authorized => {
    shop.Billing.configure({
      orgId: 'default',
      baseUrl: 'https://default.invalid',
    });
    const request = Object.create({
      get apiConfig() {
        return options.apiConfig;
      },
    });
    const fields = { ...options };
    delete fields.apiConfig;
    Object.assign(request, fields, authorized ? { checkoutGrant } : {});
    shop.routes[session] = () => reply(primer);
    const instance = await shop.Billing.createCheckout(request);
    expect(
      shop.matching(session).map(c => [c.url, c.body.yuno_checkout_grant])
    ).toEqual([
      [
        origin + '/fixture/v1/checkout/' + session,
        authorized ? checkoutGrant : undefined,
      ],
    ]);
    privateGrant(instance);
    await instance.destroy();
  }
);

test.each(['missing', 'occupied'])(
  'authorization keeps a %s mount failure private',
  async state => {
    const owner = state === 'occupied' ? await shop.checkout() : undefined;
    const before = shop.reports.slice();
    const root = document.querySelector('#checkout');
    const content = root.innerHTML;
    await rejectPrivately(
      shop.checkout({
        checkoutGrant,
        container: owner ? '#checkout' : '#missing',
      })
    );
    expect(shop.calls).toHaveLength(owner ? 1 : 0);
    expect(shop.reports).toEqual(before);
    expect(root.innerHTML).toBe(content);
    if (owner) {
      expect(owner.isReady()).toBe(true);
      await shop.press();
      expect(shop.current().start).toHaveBeenCalledTimes(1);
      await owner.destroy();
    }
  }
);
