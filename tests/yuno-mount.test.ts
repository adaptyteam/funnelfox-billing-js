import {
  setup,
  cleanup,
  Shop,
  primer,
  reply,
  selected,
  options,
  tick,
  origin,
  deferred,
  Answer,
  token,
  stripeOptions,
  status,
  card,
} from './helpers/yuno';
let shop: Shop;
beforeEach(() => {
  shop = setup();
});
afterEach(cleanup);

const root = () => document.querySelector<HTMLElement>('#checkout');
const stripeSession = (id: string) => ({
  ...primer,
  order_id: id,
  stripe_public_key: 'fixture-' + id,
  currency: 'EUR',
  amount: 1250,
});
const stripeParams = (priceId = 'plan') => ({ ...stripeOptions, priceId });
function stripeFixture() {
  const issue = jest.fn(async () => ({
    paymentMethod: { id: 'synthetic-method' },
  }));
  const challenge = jest.fn(async () => ({}));
  const ready: Record<string, () => void> = {};
  function provider(id: string, wait = false) {
    return {
      createPaymentMethod: issue,
      handleNextAction: challenge,
      elements: () => ({
        submit: async () => ({}),
        create: () => ({
          mount: (target: HTMLElement) => {
            const frame = document.createElement('iframe');
            frame.title = id;
            target.appendChild(frame);
          },
          once: (event: string, callback: () => void) => {
            if (event === 'ready') {
              ready[id] = callback;
              if (!wait) callback();
            }
          },
        }),
      }),
    };
  }
  shop.stripe.mockImplementation(async (key: string) =>
    provider(key.slice('fixture-'.length))
  );
  shop.routes.create_client_session = ({ body }) =>
    reply(
      body.integration_type === 'stripe'
        ? stripeSession(body.pp_ident)
        : body.yuno_card_v2
          ? selected
          : primer
    );
  shop.routes.create_payment = ({ body }) =>
    reply({ order_id: body.order_id, checkout_status: 'succeeded' });
  return { issue, challenge, ready, provider };
}

test.each(['session', 'loader', 'ready'])(
  'legacy Stripe price remount during %s keeps the later completed form',
  async phase => {
    const { provider, ready } = stripeFixture();
    const session = deferred<Answer>();
    const loader = deferred<ReturnType<typeof provider>>();
    const { createCardForm } = shop.Billing.stripe;
    const second = deferred<Answer>();
    shop.routes.create_client_session = ({ body }) =>
      body.pp_ident === 'B'
        ? second.promise
        : phase === 'session'
          ? session.promise
          : reply(stripeSession('A'));
    if (phase === 'loader') shop.stripe.mockReturnValueOnce(loader.promise);
    if (phase === 'ready')
      shop.stripe.mockResolvedValueOnce(provider('A', true));
    const a = createCardForm(root(), stripeParams('A'));
    await tick();
    const b = createCardForm(root(), stripeParams('B'));
    session.resolve(reply(stripeSession('A')));
    loader.resolve(provider('A'));
    ready.A?.();
    await a;
    second.resolve(reply(stripeSession('B')));
    const [, form] = await Promise.all([a, b]);
    expect(Array.from(root().querySelectorAll('iframe'), e => e.title)).toEqual(
      ['B']
    );
    await form.submit();
    expect(shop.matching('create_payment').map(c => c.body.order_id)).toEqual([
      'B',
    ]);
  }
);
test.each(['same', 'ancestor', 'descendant'])(
  'protects the submitted challenge against Stripe and Primer on %s',
  async position => {
    stripeFixture();
    const checkout = await shop.checkout();
    const tx = shop.current();
    await shop.press();
    await tx.deliver();
    await tick();
    const form = root().querySelector<HTMLElement>('.ff-card-form-container');
    form.id = 'challenge-form';
    const selector = {
      same: '#checkout',
      ancestor: 'main',
      descendant: '#challenge-form',
    }[position];
    const target = document.querySelector<HTMLElement>(selector);
    const challenge = document.createElement('button');
    const clicked = jest.fn();
    challenge.onclick = clicked;
    form.append(challenge);
    const count = shop.matching('create_client_session').length;
    await expect(
      shop.Billing.stripe.createCardForm(target, stripeParams('B'))
    ).rejects.toThrow();
    await expect(
      shop.checkout({ container: selector, paymentMethodOrder: undefined })
    ).rejects.toThrow();
    await expect(
      shop.Billing.initMethod(card, target, {
        ...stripeOptions,
        baseUrl: origin,
      })
    ).rejects.toThrow();
    const group = shop.Billing.createMethodGroup({
      ...stripeOptions,
      baseUrl: origin,
    });
    await expect(group.initMethod(card, target)).rejects.toThrow();
    expect(shop.matching('create_client_session')).toHaveLength(count);
    expect(form.isConnected && challenge.isConnected).toBe(true);
    challenge.click();
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(tx.unmount).not.toHaveBeenCalled();
    expect(shop.matching('create_payment')).toHaveLength(1);
    const separate = await shop.Billing.stripe.createCardForm(
      document.querySelector('#other'),
      stripeParams('B')
    );
    await separate.submit();
    expect(shop.matching('create_payment')[1].body.order_id).toBe('B');
    await checkout.destroy();
  }
);

test.each(['session', 'loader'])(
  'occupied Stripe %s suppresses capability but permits legacy overlap',
  async phase => {
    const { provider } = stripeFixture();
    const session = deferred<Answer>();
    const loader = deferred<ReturnType<typeof provider>>();
    if (phase === 'session')
      shop.routes.create_client_session = ({ body }) =>
        body.integration_type === 'stripe' ? session.promise : reply(primer);
    else shop.stripe.mockReturnValueOnce(loader.promise);
    const stripe = shop.Billing.stripe.createCardForm(
      root(),
      stripeParams('A')
    );
    await tick();
    const legacy = await shop.checkout({
      priceId: 'new',
      checkoutGrant: undefined,
    });
    expect(shop.calls[1].body).not.toHaveProperty('yuno_card_v2');
    expect(shop.render).toHaveBeenCalledTimes(1);
    session.resolve(reply(stripeSession('A')));
    loader.resolve(provider('A'));
    await stripe;
    expect(root().querySelector('iframe').title).toBe('A');
    await legacy.destroy();
  }
);

function checkStripeErrors(reason: unknown, failures: unknown[][]) {
  expect(reason).toBeInstanceOf(Error);
  expect(failures[0][0]).toBeInstanceOf(Error);
  shop.clean(reason, failures);
}

test('displaced Stripe rejection and normalized callback are separate disclosure surfaces', () => {
  const safe = Error('form retired');
  const unsafe = Error(token.token);
  checkStripeErrors(safe, [[safe]]);
  expect(() => checkStripeErrors(unsafe, [[safe]])).toThrow(
    'Private checkout data disclosed'
  );
  expect(() => checkStripeErrors(safe, [[unsafe]])).toThrow(
    'Private checkout data disclosed'
  );
});

test.each([
  ['same', 'selected'],
  ['nested', 'selected'],
  ['whole', 'selected'],
  ['same', 'primer'],
  ['nested', 'failed'],
])(
  'replacing a removed Stripe form invalidates old %s token and callable handle through %s negotiation',
  async (nesting, outcome) => {
    const { issue } = stripeFixture();
    const delay = deferred<Awaited<ReturnType<typeof issue>>>();
    issue.mockReturnValueOnce(delay.promise);
    const busy = jest.fn();
    const failed = jest.fn();
    const success = jest.fn();
    const target =
      nesting !== 'nested'
        ? root()
        : root().appendChild(document.createElement('section'));
    const a = await shop.Billing.stripe.createCardForm(target, {
      ...stripeParams('A'),
      onLoaderChange: busy,
      onPaymentFail: failed,
      onPaymentSuccess: success,
    });
    const submit = () =>
      a.submit().then(
        () => null,
        reason => reason
      );
    const result = submit();
    await tick();
    expect(issue).toHaveBeenCalledTimes(1);
    if (nesting === 'whole') root().replaceWith(root().cloneNode(false));
    else root().replaceChildren();
    const session = deferred<Answer>();
    shop.routes.create_client_session = () => session.promise;
    const pending = shop.checkout().then(
      checkout => ({ checkout, error: null }),
      error => ({ checkout: null, error })
    );
    await tick();
    expect(shop.matching('create_client_session')).toHaveLength(2);
    if (outcome === 'selected') {
      session.resolve(reply(selected));
      expect((await pending).checkout.isReady()).toBe(true);
    }
    delay.resolve({ paymentMethod: { id: token.token } });
    const revoked = await result;
    expect(shop.matching('create_payment')).toHaveLength(0);
    expect(busy.mock.calls).toEqual([[true], [false]]);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(success).not.toHaveBeenCalled();
    expect(shop.calls[1].body.yuno_card_v2).toBe(true);
    checkStripeErrors(revoked, failed.mock.calls);
    if (outcome !== 'selected') {
      expect(shop.render).not.toHaveBeenCalled();
      expect(shop.transactions).toHaveLength(0);
      session.resolve(
        outcome === 'primer' ? reply(primer) : reply({ ...selected, yuno: {} })
      );
    }
    const b = await pending;
    if (outcome === 'failed') {
      expect(b.error).toBeInstanceOf(Error);
      shop.clean(b.error);
    } else {
      expect(b.checkout.isReady()).toBe(true);
      expect(shop.transactions).toHaveLength(outcome === 'selected' ? 1 : 0);
      expect(shop.render).toHaveBeenCalledTimes(outcome === 'primer' ? 1 : 0);
      if (outcome === 'primer')
        checkStripeErrors(await submit(), failed.mock.calls);
      await b.checkout.destroy();
    }
    checkStripeErrors(await submit(), failed.mock.calls);
    expect(issue).toHaveBeenCalledTimes(1);
    expect(shop.matching('create_payment')).toHaveLength(0);
  }
);
test('Stripe remounts retire only removed idle forms and keep containment work bounded', async () => {
  stripeFixture();
  const pending = deferred<Answer>();
  shop.routes.create_payment = () => pending.promise;
  const mount = (id: string) =>
    shop.Billing.stripe.createCardForm(root(), stripeParams(id));
  const first = await mount('first');
  const payment = first.submit();
  await tick();
  expect(shop.matching('create_payment')).toHaveLength(1);
  const contains = jest.spyOn(root(), 'contains');
  const costs: number[] = [];
  const forms = [];
  for (let i = 0; i < 24; i++) {
    root().replaceChildren();
    contains.mockClear();
    forms.push(await mount('form-' + i));
    costs.push(contains.mock.calls.length);
  }
  expect(costs[23]).toBeLessThanOrEqual(costs[2]);
  await expect(forms[0].submit()).rejects.toThrow('Checkout no longer active');
  root().replaceChildren();
  const blocked = await shop.checkout({
    priceId: 'blocked',
    checkoutGrant: undefined,
  });
  expect(shop.transactions).toHaveLength(0);
  await blocked.destroy();
  pending.resolve(reply({ order_id: 'first', checkout_status: 'succeeded' }));
  await payment;
  root().replaceChildren();
  const fresh = await shop.checkout({ priceId: 'fresh' });
  expect(shop.transactions).toHaveLength(1);
  await fresh.destroy();
});

test('preserves a dispatched Stripe charge and its challenge after DOM removal', async () => {
  const { challenge } = stripeFixture();
  const payment = deferred<Answer>();
  shop.routes.create_payment = () => payment.promise;
  const success = jest.fn();
  const form = await shop.Billing.stripe.createCardForm(root(), {
    ...stripeParams('A'),
    onPaymentSuccess: success,
  });
  const result = form.submit();
  await tick();
  expect(shop.matching('create_payment')).toHaveLength(1);
  root().replaceChildren();
  await expect(shop.checkout()).rejects.toThrow();
  const b = await shop.checkout({ checkoutGrant: undefined });
  expect(shop.calls[2].body).not.toHaveProperty('yuno_card_v2');
  payment.resolve(
    reply({ order_id: 'A', action_required_token: 'mock-action' })
  );
  await result;
  expect(challenge).toHaveBeenCalledTimes(1);
  expect(challenge).toHaveBeenCalledWith({ clientSecret: 'mock-action' });
  expect(success).toHaveBeenCalledTimes(1);
  expect(success).toHaveBeenCalledWith(expect.anything(), 'A');
  expect(shop.matching('create_payment')).toHaveLength(1);
  await b.destroy();
});

test.each([
  ['price', { priceId: 'changed' }],
  ['currency', { displayCurrency: 'GBP' }],
  ['country', { displayCountry: 'FR' }],
  ['absent', { displayCountry: undefined }],
  ['buyer', { customer: { ...options.customer, externalId: 'another' } }],
] as const)(
  'competing %s selection invalidates held session and token',
  async (_name, other) => {
    const original = { displayCurrency: 'EUR', displayCountry: 'DE' };
    const session = deferred<Answer>();
    shop.routes.create_client_session = () =>
      shop.calls.length === 1 ? session.promise : reply(primer);
    const a = shop.checkout(original).then(
      () => false,
      () => true
    );
    await tick();
    const conflict = shop.checkout({ ...original, ...other }).then(
      () => false,
      () => true
    );
    await tick();
    session.resolve(reply(primer));
    expect(await conflict).toBe(true);
    expect(await a).toBe(true);
    expect(shop.render).not.toHaveBeenCalled();
    expect(shop.calls).toHaveLength(1);
    shop.routes.create_client_session = () => reply(selected);
    const b = await shop.checkout(original);
    const tx = shop.current();
    await shop.press();
    await expect(shop.checkout({ ...original, ...other })).rejects.toThrow();
    expect(await tx.deliver()).toBe('rejected');
    expect(shop.matching('create_payment')).toHaveLength(0);
    await b.destroy();
    const intent = { ...original, ...other };
    shop.routes.create_client_session = () =>
      reply({ ...selected, currency: intent.displayCurrency });
    const c = await shop.checkout(intent);
    const sent = shop.calls[shop.calls.length - 1].body;
    expect(sent.display_country_code).toBe(intent.displayCountry);
    expect(sent.display_currency_code).toBe(intent.displayCurrency);
    expect(sent.pp_ident).toBe(
      'priceId' in intent ? intent.priceId : options.priceId
    );
    expect(sent.yuno_card_v2).toBe(true);
    await c.destroy();
  }
);
test('equivalent locale leaves the original usable and a later conflict preserves its settlement', async () => {
  const a = await shop.checkout({
    displayCountry: 'de',
    displayCurrency: ' eur ',
  });
  const tx = shop.current();
  await expect(
    shop.checkout({ displayCountry: ' DE ', displayCurrency: 'EUR' })
  ).rejects.toThrow();
  await shop.press();
  await tx.deliver();
  await expect(
    shop.checkout({ displayCountry: 'GB', displayCurrency: 'GBP' })
  ).rejects.toThrow();
  shop.routes.order_status = () => reply(status('succeeded'));
  await tick(2100);
  expect(a.getStatus().state).toBe('completed');
  expect(shop.matching('create_payment')).toHaveLength(1);
  expect(shop.matching('create_client_session')).toHaveLength(1);
  await a.destroy();
});

test.each(['fulfilled', 'rejected'])(
  'Primer sibling cannot forward provider errors during challenge or %s disposal',
  async outcome => {
    shop.routes.create_client_session = ({ body }) =>
      reply(
        body.yuno_card_v2
          ? selected
          : { ...primer, sdk_telemetry_enabled: true }
      );
    const sibling = await shop.checkout({
      container: '#other',
      paymentMethodOrder: undefined,
    });
    const a = await shop.checkout();
    const tx = shop.current();
    await shop.press();
    await tx.deliver();
    const inject = (marker: string) => {
      const rejection = new Event('unhandledrejection');
      Object.defineProperty(rejection, 'reason', { value: { data: marker } });
      window.dispatchEvent(rejection);
      window.dispatchEvent(new ErrorEvent('error', { message: marker }));
    };
    const reports = shop.reports.length;
    inject(token.token);
    const release = deferred();
    tx.unmount.mockReturnValueOnce(release.promise);
    const cleanup = a.destroy();
    await tick();
    inject(token.checkout_session);
    expect(shop.reports).toHaveLength(reports);
    shop.clean();
    if (outcome === 'rejected') release.reject(Error(token.token));
    else release.resolve();
    await cleanup;
    if (outcome === 'rejected') {
      inject(token.token);
      await expect(tx.deliver()).resolves.toBe('rejected');
      await tick();
      expect(shop.reports).toHaveLength(reports);
      expect(shop.matching('create_payment')).toHaveLength(1);
      shop.clean();
    }
    inject('ordinary-fixture');
    expect(
      shop.reports.slice(reports).some(url => url.includes('ordinary-fixture'))
    ).toBe(outcome === 'fulfilled');
    shop.clean();
    expect(sibling.isReady()).toBe(true);
    await sibling.destroy();
  }
);

test('detaching a pending checkout cannot overwrite a replacement using the previous selector', async () => {
  const delayed = deferred<Answer>();
  shop.routes.create_client_session = () => delayed.promise;
  const a = shop.checkout().then(
    () => false,
    () => true
  );
  await tick();
  const replacement = document.createElement('section');
  replacement.id = 'checkout';
  replacement.innerHTML = '<button>New checkout</button>';
  root().replaceWith(replacement);
  const original = replacement.firstChild;
  delayed.resolve(reply(selected));
  expect(await a).toBe(true);
  expect(replacement.firstChild === original).toBe(true);
  expect(shop.load).not.toHaveBeenCalled();
  expect(shop.render).not.toHaveBeenCalled();
});

test('a failed Stripe reservation leaves the root available for a new selection', async () => {
  stripeFixture();
  shop.stripe.mockRejectedValueOnce(Error('test load failed'));
  await expect(
    shop.Billing.stripe.createCardForm(root(), stripeParams('A'))
  ).rejects.toThrow();
  const checkout = await shop.checkout();
  expect(shop.calls[1].body.yuno_card_v2).toBe(true);
  expect(shop.transactions).toHaveLength(1);
  await checkout.destroy();
});

test('each initialization removes only its own loader', async () => {
  const left = deferred<Answer>(),
    right = deferred<Answer>();
  shop.routes.create_client_session = ({ body }) =>
    body.pp_ident === 'plan' ? left.promise : right.promise;
  const first = shop.checkout();
  const second = shop.checkout({ container: '#other', priceId: 'other' });
  await tick();
  const loaders = () => document.querySelectorAll('.ff-sdk-loader-container');
  expect(loaders()).toHaveLength(2);
  const sibling = document.querySelector('#other .ff-sdk-loader-container');
  left.resolve(reply(selected));
  const ready = await first;
  expect(Array.from(loaders())).toEqual([sibling]);
  await ready.destroy();
  expect(sibling.isConnected).toBe(true);
  right.resolve(reply(primer));
  const other = await second;
  expect(loaders()).toHaveLength(0);
  await other.destroy();
});

describe.each(['stripe', 'tokenize', 'resume', 'approve'])(
  '%s payment ownership',
  path => {
    test.each(['failed', 'cancelled', 'succeeded', 'processing', 'lost'])(
      'handoff after %s',
      async outcome => {
        stripeFixture();
        const terminal = ['failed', 'cancelled', 'succeeded'].includes(outcome);
        const refused = outcome === 'failed' || outcome === 'cancelled';
        const initial = shop.routes.create_client_session;
        shop.routes.create_client_session = call =>
          path === 'approve' && call.body.pp_ident === 'plan'
            ? reply({ ...primer, primer_sdk: 'checkout' })
            : initial(call);
        const endpoint =
          path === 'resume'
            ? 'resume_payment'
            : path === 'approve'
              ? 'approve_payment'
              : 'create_payment';
        if (path === 'resume')
          shop.routes.create_payment = () =>
            reply({
              order_id: primer.order_id,
              action_required_token: 'next-step',
            });
        shop.routes[endpoint] = () => {
          if (outcome === 'lost') throw Error('lost');
          return reply({ order_id: primer.order_id, checkout_status: outcome });
        };
        shop.routes.order_status = () =>
          reply({ order_id: primer.order_id, checkout_status: outcome });
        if (path === 'stripe') {
          const form = await shop.Billing.stripe.createCardForm(
            root(),
            stripeParams(primer.order_id)
          );
          const result = form.submit().then(
            () => null,
            err => err
          );
          await tick(16000);
          if (refused || outcome === 'lost')
            expect(await result).toBeInstanceOf(Error);
          else expect(await result).toBeNull();
        } else {
          const checkout = await shop.checkout({
            paymentMethodOrder: undefined,
          });
          if (path === 'approve') {
            const [hooks] = shop.manual;
            await hooks.beforePayment(card);
            const error = await hooks.approve('attempt').then(
              () => null,
              err => err
            );
            if (error) await hooks.onFailure(error, true);
            else hooks.onSuccess();
            await tick();
          } else {
            const config = shop.render.mock.calls[0][1] as {
              onTokenizeSuccess: (
                value: unknown,
                handler: unknown
              ) => Promise<void>;
              onResumeSuccess: (
                value: unknown,
                handler: unknown
              ) => Promise<void>;
            };
            const handler = {
              handleFailure: jest.fn(),
              handleSuccess: jest.fn(),
              continueWithNewClientToken: jest.fn(),
            };
            const create = config.onTokenizeSuccess(
              { token: 'method' },
              handler
            );
            await tick(16000);
            await create;
            if (path === 'resume') {
              expect(handler.continueWithNewClientToken).toHaveBeenCalledTimes(
                1
              );
              const resume = config.onResumeSuccess(
                { resumeToken: 'resume' },
                handler
              );
              await tick(16000);
              await resume;
            }
            expect(handler.handleFailure).toHaveBeenCalledTimes(
              refused || outcome === 'lost' ? 1 : 0
            );
            expect(handler.handleSuccess).toHaveBeenCalledTimes(
              outcome === 'succeeded' ? 1 : 0
            );
          }
          await checkout.destroy();
        }
        expect(shop.matching(endpoint).length).toBeGreaterThan(0);
        root().replaceChildren();
        if (!terminal)
          await expect(shop.checkout({ priceId: 'next' })).rejects.toThrow();
        const next = await shop.checkout({
          priceId: 'next',
          ...(terminal ? {} : { checkoutGrant: undefined }),
        });
        expect(shop.transactions).toHaveLength(terminal ? 1 : 0);
        await next.destroy();
      }
    );
  }
);

describe('host lifetime', () => {
  test.each(['pending', 'ambiguous', 'both settled'])(
    'two Stripe submissions keep independent holds when one is %s',
    async state => {
      const { challenge } = stripeFixture();
      const first = deferred<Answer>(),
        second = deferred<Answer>();
      const keys = () =>
        shop.matching('create_payment').map(call => call.body.idempotency_key);
      shop.routes.create_payment = ({ body }) =>
        body.idempotency_key === keys()[0] ? first.promise : second.promise;
      const success = jest.fn();
      const form = await shop.Billing.stripe.createCardForm(root(), {
        ...stripeParams('A'),
        onPaymentSuccess: success,
      });
      const outstanding = form.submit().then(
        () => true,
        () => false
      );
      await tick();
      const other = form.submit();
      await tick();
      expect(
        shop.matching('create_payment').map(call => call.body.order_id)
      ).toEqual(['A', 'A']);
      const [a, b] = keys();
      expect(a).toEqual(expect.any(String));
      expect(b).toEqual(expect.any(String));
      expect(a).not.toBe(b);
      const paid = reply({ order_id: 'A', checkout_status: 'succeeded' });
      if (state === 'ambiguous') {
        first.reject(Error('Lost reply'));
        await tick(15000);
        expect(keys()).toEqual([a, b, a, a]);
        expect(await outstanding).toBe(false);
      }
      second.resolve(paid);
      await other;
      expect(success).toHaveBeenCalledTimes(1);
      if (state === 'both settled') {
        first.resolve(paid);
        expect(await outstanding).toBe(true);
      }
      root().replaceChildren();
      const settled = state === 'both settled';
      if (!settled)
        await expect(shop.checkout({ priceId: 'new' })).rejects.toThrow();
      const contender = await shop.checkout({
        priceId: 'new',
        ...(settled ? {} : { checkoutGrant: undefined }),
      });
      const request = shop.matching('create_client_session')[1];
      if (settled) {
        expect(request.body.yuno_card_v2).toBe(true);
        expect(shop.transactions).toHaveLength(1);
      } else {
        expect(request.body).not.toHaveProperty('yuno_card_v2');
        expect(shop.render).toHaveBeenCalledTimes(1);
      }
      if (state === 'pending') {
        first.resolve(
          reply({ order_id: 'A', action_required_token: 'mock-action' })
        );
        expect(await outstanding).toBe(true);
        expect(challenge.mock.calls).toEqual([
          [{ clientSecret: 'mock-action' }],
        ]);
      }
      expect(success).toHaveBeenCalledTimes(state === 'ambiguous' ? 1 : 2);
      expect(keys()).toEqual(state === 'ambiguous' ? [a, b, a, a] : [a, b]);
      await contender.destroy();
    }
  );

  test.each([
    'lost reply',
    'timeout and destroy',
    'cancel before approval',
    'later cancel',
  ])('Primer handoff after %s', async phase => {
    shop.routes.create_client_session = ({ body }) =>
      reply(
        body.pp_ident === 'plan'
          ? { ...primer, primer_sdk: 'checkout' }
          : body.yuno_card_v2
            ? selected
            : primer
      );
    const original = await shop.checkout({ paymentMethodOrder: undefined });
    const [hooks] = shop.manual;
    await hooks.beforePayment(card);
    if (phase === 'cancel before approval') hooks.onCancel();
    else {
      const approval = deferred<Answer>();
      shop.routes.approve_payment = () => approval.promise;
      const result = hooks.approve('fixture-attempt').then(
        () => null,
        reason => reason
      );
      await tick();
      expect(shop.matching('approve_payment')).toHaveLength(1);
      if (phase === 'lost reply') approval.reject(Error('Lost approval'));
      else await tick(60001);
      const reason = await result;
      expect(reason).toBeInstanceOf(Error);
      await hooks.onFailure(reason, true);
      expect(
        shop.observe().filter(([name]) => name === 'failure')
      ).toHaveLength(1);
      if (phase === 'timeout and destroy') await original.destroy();
      if (phase === 'later cancel') {
        await hooks.beforePayment(card);
        hooks.onCancel();
      }
    }
    root().replaceChildren();
    const released = phase === 'cancel before approval';
    if (!released)
      await expect(shop.checkout({ priceId: 'new' })).rejects.toThrow();
    const next = await shop.checkout({
      priceId: 'new',
      ...(released ? {} : { checkoutGrant: undefined }),
    });
    const requests = shop.matching('create_client_session');
    expect(requests).toHaveLength(2);
    if (released) {
      expect(requests[1].body.yuno_card_v2).toBe(true);
      expect(shop.transactions).toHaveLength(1);
      expect(shop.matching('approve_payment')).toHaveLength(0);
    } else {
      expect(requests[1].body).not.toHaveProperty('yuno_card_v2');
      expect(shop.transactions).toHaveLength(0);
      expect(shop.matching('approve_payment')).toHaveLength(1);
    }
    expect(shop.matching('create_payment')).toHaveLength(0);
    await next.destroy();
    if (phase !== 'timeout and destroy') await original.destroy();
  });

  test('late legacy initialization cannot erase a nested submitted challenge', async () => {
    const delayed = deferred<Answer>();
    shop.routes.create_client_session = ({ body }) =>
      body.yuno_card_v2 ? reply(selected) : delayed.promise;
    const legacy = shop
      .checkout({ container: '#other', paymentMethodOrder: undefined })
      .then(
        () => null,
        error => error
      );
    await tick();
    expect(shop.calls).toHaveLength(1);
    const checkout = await shop.checkout();
    const tx = shop.current();
    await shop.press();
    expect(await tx.deliver()).toBe('continued');
    const challenge = document.createElement('button');
    const clicked = jest.fn();
    challenge.onclick = clicked;
    root().querySelector('.ff-card-form-container').append(challenge);
    document.querySelector('#other').append(root());
    delayed.resolve(reply(primer));
    expect(await legacy).toBeInstanceOf(Error);
    expect(challenge.isConnected).toBe(true);
    expect(root().contains(challenge)).toBe(true);
    challenge.click();
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(tx.unmount).not.toHaveBeenCalled();
    shop.routes.order_status = () => reply(status('succeeded'));
    tx.signal('SUCCEEDED');
    await tick(6000);
    expect(checkout.getStatus().state).toBe('completed');
    expect(shop.matching('create_payment')).toHaveLength(1);
    await checkout.destroy();
  });

  test.each(['displaced', 'detached', 'current'])(
    'Stripe tokenization rejection with %s ownership',
    async owner => {
      const { issue } = stripeFixture();
      const delay = deferred<Awaited<ReturnType<typeof issue>>>();
      issue.mockReturnValueOnce(delay.promise);
      const busy = jest.fn(),
        failed = jest.fn(),
        success = jest.fn();
      const form = await shop.Billing.stripe.createCardForm(root(), {
        ...stripeParams('A'),
        onLoaderChange: busy,
        onPaymentFail: failed,
        onPaymentSuccess: success,
      });
      const result = form.submit().then(
        () => null,
        reason => reason
      );
      await tick();
      expect(issue).toHaveBeenCalledTimes(1);
      const displaced = owner !== 'current';
      if (owner === 'detached') root().replaceWith(root().cloneNode(false));
      else if (displaced) root().replaceChildren();
      const next = displaced ? await shop.checkout() : undefined;
      if (displaced) expect(shop.transactions).toHaveLength(1);
      const original = Error(
        displaced ? token.token : 'Card details incomplete'
      );
      delay.reject(original);
      const reason = await result;
      expect(shop.matching('create_payment')).toHaveLength(0);
      expect(busy.mock.calls).toEqual([[true], [false]]);
      expect(failed).toHaveBeenCalledTimes(1);
      expect(success).not.toHaveBeenCalled();
      checkStripeErrors(reason, failed.mock.calls);
      expect(reason === original).toBe(!displaced);
      const message = displaced
        ? 'Checkout no longer active'
        : original.message;
      expect(reason.message).toBe(message);
      expect(failed.mock.calls[0][0].message).toBe(message);
      await next?.destroy();
    }
  );

  test('direct Stripe still accepts a session without a Primer token', async () => {
    stripeFixture();
    shop.routes.create_client_session = () =>
      reply({ ...stripeSession('A'), client_token: '' });
    const form = await shop.Billing.stripe.createCardForm(
      root(),
      stripeParams('A')
    );
    await form.submit();
    expect(
      shop.matching('create_payment').map(call => call.body.order_id)
    ).toEqual(['A']);
    expect(shop.render).not.toHaveBeenCalled();
  });

  test('a once destroy listener rejecting after disposal cannot report through the Primer sibling', async () => {
    shop.routes.create_client_session = ({ body }) =>
      reply(
        body.yuno_card_v2
          ? selected
          : { ...primer, sdk_telemetry_enabled: true }
      );
    const sibling = await shop.checkout({
      container: '#other',
      paymentMethodOrder: undefined,
    });
    const checkout = await shop.checkout();
    const pending = deferred();
    const observer = jest.spyOn(pending.promise, 'then');
    const listener = jest.fn(() => pending.promise);
    const unhandled = jest.fn();
    window.addEventListener('unhandledrejection', unhandled);
    try {
      checkout.once('destroy', listener);
      await checkout.destroy();
      await tick();
      expect(listener).toHaveBeenCalledTimes(1);
      const handled = observer.mock.calls.some(
        ([, reject]) => typeof reject === 'function'
      );
      const count = shop.reports.length;
      const observed = pending.promise.catch(reason => {
        if (!handled) {
          const event = new Event('unhandledrejection');
          Object.defineProperty(event, 'reason', { value: reason });
          window.dispatchEvent(event);
        }
      });
      pending.reject(Error(token.token));
      await observed;
      await tick();
      expect(unhandled.mock.calls.length).toBe(0);
      expect(shop.reports).toHaveLength(count);
      shop.clean();
      window.dispatchEvent(
        new ErrorEvent('error', { message: 'ordinary-fixture' })
      );
      expect(
        shop.reports.slice(count).some(url => url.includes('ordinary-fixture'))
      ).toBe(true);
    } finally {
      window.removeEventListener('unhandledrejection', unhandled);
      await sibling.destroy();
    }
  });
});
