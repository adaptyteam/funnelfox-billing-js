import {
  setup,
  cleanup,
  Shop,
  primer,
  reply,
  card,
  order,
  script,
  descriptor,
  selected,
  tick,
  token,
  binding,
  status,
  submission,
  deferred,
  Answer,
  origin,
  proof,
  attempt,
} from './helpers/yuno';
let shop: Shop;
beforeEach(() => {
  shop = setup();
});
afterEach(cleanup);

test('the disclosure check reaches hidden causes, checkout properties and logged fragments', () => {
  const hidden = (cause: unknown) =>
    Object.defineProperty(Error('safe'), 'cause', { value: cause });
  const cyclic = { self: {} };
  cyclic.self = cyclic;
  shop.clean(hidden(hidden(cyclic)));
  expect(() => shop.clean(hidden(hidden({ detail: proof })))).toThrow(
    'Private checkout data disclosed'
  );
  expect(() =>
    shop.clean(Object.defineProperty({}, 'session', { value: selected }))
  ).toThrow('Private checkout data disclosed');
  expect(() => shop.clean(hidden(token.checkout_session.slice(-6)))).toThrow(
    'Private checkout data disclosed'
  );
  shop.output.push([token.token.slice(0, 8)]);
  expect(() => shop.clean()).toThrow('Private checkout data disclosed');
});

test('live input and checkout accessors are checked independently of serialized properties', () => {
  const input = document.body.appendChild(document.createElement('input'));
  input.value = proof;
  expect(document.body.innerHTML.includes(proof)).toBe(false);
  expect(() => shop.clean()).toThrow('Private checkout data disclosed');
  input.value = 'ordinary';
  shop.clean();
  const view = {
    get checkoutProof() {
      return proof;
    },
  };
  expect(() => shop.clean(view)).toThrow('Private checkout data disclosed');
  expect(() => shop.clean(Object.create(view))).toThrow(
    'Private checkout data disclosed'
  );
});

test.each([
  'GET URL',
  'mutable URL',
  'headers object',
  'headers list',
  'Headers',
])(
  'disclosure capture includes a bodyless request with a marker in %s',
  async source => {
    const url = new URL('/synthetic', origin);
    const fields = { 'X-Test': proof };
    const pairs: [string, string][] = [['X-Test', proof]];
    const headers = new Headers(fields);
    if (source === 'GET URL' || source === 'mutable URL')
      url.searchParams.set('probe', proof);
    const variants: Record<string, HeadersInit> = {
      'headers object': fields,
      'headers list': pairs,
      Headers: headers,
    };
    const pending =
      source === 'GET URL'
        ? fetch(url.href)
        : fetch(url, { headers: variants[source] });
    fields['X-Test'] = 'clean';
    pairs[0][1] = 'clean';
    headers.set('X-Test', 'clean');
    url.search = '';
    await pending.catch(() => undefined);
    expect(() => shop.clean()).toThrow('Private checkout data disclosed');
  }
);

const billingRoot = origin + '/fixture/v1/checkout/';
const paymentBody = {
  ...binding,
  yuno_checkout_session: token.checkout_session,
  yuno_payment_method_token: token.token,
  idempotency_key: order,
};

test('only bound payment and status POST fields can carry their synthetic values', async () => {
  for (const [path, data] of [
    ['create_payment', paymentBody],
    ['order_status', binding],
  ] as const) {
    await fetch(billingRoot + path, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }
  expect(shop.calls).toHaveLength(2);
  shop.clean();
});

test.each([
  ['plain text', origin + '/metrics', 'POST', proof],
  ['JSON', origin + '/metrics', 'POST', JSON.stringify({ message: proof })],
  [
    'wrong host',
    'https://other.test/fixture/v1/checkout/create_payment',
    'POST',
    JSON.stringify(paymentBody),
  ],
  [
    'wrong tenant',
    origin + '/another/v1/checkout/order_status',
    'POST',
    JSON.stringify(binding),
  ],
  [
    'wrong method',
    billingRoot + 'order_status',
    'PUT',
    JSON.stringify(binding),
  ],
  [
    'wrong route',
    billingRoot + 'create_client_session',
    'POST',
    JSON.stringify(paymentBody),
  ],
  [
    'wrong order',
    billingRoot + 'order_status',
    'POST',
    JSON.stringify({ ...binding, order_id: attempt }),
  ],
  [
    'extra field',
    billingRoot + 'create_payment',
    'POST',
    JSON.stringify({ ...paymentBody, debug: proof }),
  ],
  [
    'misplaced proof',
    billingRoot + 'create_payment',
    'POST',
    JSON.stringify({ ...paymentBody, email_address: proof }),
  ],
  [
    'status token',
    billingRoot + 'order_status',
    'POST',
    JSON.stringify(paymentBody),
  ],
])(
  'captures unauthorized request bodies before parsing - %s',
  async (_name, url, method, body) => {
    const init = { method, body };
    const pending = fetch(url, init);
    init.body = 'clean';
    await pending.catch(() => undefined);
    expect(() => shop.clean()).toThrow('Private checkout data disclosed');
  }
);

test('local Web Crypto accepts views, buffers and algorithm objects before the next simulated timer', async () => {
  const bytes = new TextEncoder().encode(
    token.checkout_session + '\0' + token.token
  );
  const hashes: string[] = [];
  for (const [algorithm, data] of [
    ['SHA-256', bytes],
    ['SHA-256', bytes.buffer],
    [{ name: 'SHA-256' }, bytes],
  ] as const) {
    void crypto.subtle
      .digest(algorithm, data)
      .then(hash => hashes.push(Buffer.from(hash).toString('hex')));
  }
  const timer = jest.fn();
  setTimeout(() => timer(hashes.length), 1);
  await tick(1);
  expect(timer.mock.calls).toEqual([[3]]);
  expect(hashes).toEqual([submission(), submission(), submission()]);
});

test.each(['legacy', 'checkout'])(
  'negotiates on an old backend and renders Primer %s',
  async sdk => {
    shop.routes.create_client_session = () =>
      reply({ ...primer, primer_sdk: sdk });
    const checkout = await shop.checkout();
    expect(shop.render).toHaveBeenCalledTimes(1);
    expect(shop.manual.length).toBe(sdk === 'checkout' ? 1 : 0);
    expect(checkout.isReady()).toBe(true);
    expect(shop.load).not.toHaveBeenCalled();
    expect(shop.calls[0].body).toMatchObject({
      integration_type: 'primer',
      yuno_card_v2: true,
    });
    await checkout.destroy();
  }
);
test('mounts three hosted fields inside the selected card without initializing another PSP', async () => {
  const checkout = await shop.checkout();
  await tick();
  expect(shop.render.mock.calls.length).toBe(0);
  expect(shop.load).toHaveBeenCalledTimes(1);
  expect(shop.load.mock.calls[0][0].src).toBe(script);
  expect(shop.initialize).toHaveBeenCalledWith(descriptor.public_key);
  expect(shop.make).toHaveBeenCalledWith(
    expect.objectContaining({
      checkoutSession: descriptor.checkout_session,
      countryCode: 'DE',
      showStatusScreen: false,
      createPayment: expect.any(Function),
      onStatus: expect.any(Function),
    })
  );
  const tx = shop.current();
  expect([...tx.fields.keys()].sort()).toEqual(['cvv', 'expiration', 'pan']);
  expect(document.querySelectorAll('#checkout iframe')).toHaveLength(3);
  expect(document.querySelectorAll('#other iframe')).toHaveLength(0);
  expect(
    shop.events.filter(([key]) =>
      ['methods', 'initialized'].includes(String(key))
    )
  ).toEqual([['methods', [card]], ['initialized']]);
  expect(checkout.getStatus()).toMatchObject({
    state: 'ready',
    orderId: order,
  });
  expect(shop.reports.some(url => url.includes('/ready?outcome=ready'))).toBe(
    true
  );
  shop.clean(checkout);
  expect(JSON.stringify(shop.make.mock.calls)).not.toContain(proof);
  await checkout.destroy();
  expect(tx.unmount).toHaveBeenCalledTimes(1);
});

const start = [
  ['start', card, { orderId: order }],
  ['loader', true],
];
const success = ['success', { orderId: order, status: 'succeeded' }];
async function begin() {
  const checkout = await shop.checkout();
  const tx = shop.current();
  checkout.on('purchase-completed', () => shop.events.push(['completed']));
  await shop.press();
  expect(tx.start).toHaveBeenCalledTimes(1);
  expect(tx.start).toHaveBeenCalledWith({
    paymentMethod: {
      type: 'CARD',
      data: { card: { holderName: 'Test Buyer' } },
    },
  });
  expect(shop.observe()).toEqual(start);
  return { checkout, tx };
}
function verifyWire() {
  const [payment] = shop.matching('create_payment');
  expect(shop.matching('create_payment')).toHaveLength(1);
  expect(payment.body).toEqual({
    ...binding,
    yuno_checkout_session: token.checkout_session,
    yuno_payment_method_token: token.token,
    idempotency_key: expect.stringMatching(/^[\da-f-]{36}$/i),
  });
  expect(shop.matching('order_status').length).toBeGreaterThan(0);
  for (const call of shop.calls) {
    expect(call.url).toBe(origin + '/fixture/v1/checkout/' + call.path);
    expect([
      'create_client_session',
      'create_payment',
      'order_status',
    ]).toContain(call.path);
    expect(call.init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
    });
    if (call.path === 'order_status') expect(call.body).toEqual(binding);
  }
  shop.clean();
}

test.each(['dropped', 'delayed', 'timeout'])(
  'automatic 3DS after %s creation reply waits for bound evidence once',
  async kind => {
    const create = deferred<Answer>();
    let observed = false;
    shop.routes.create_payment = async () => {
      if (kind === 'dropped') throw Error(token.token);
      return create.promise;
    };
    const { checkout, tx } = await begin();
    shop.routes.order_status = () =>
      reply(
        status(
          tx.challenge.mock.calls.length === 1 ? 'succeeded' : 'processing',
          observed ? 'created' : 'unconfirmed'
        )
      );
    shop.button().click();
    const first = tx.deliver();
    const duplicate = tx.deliver();
    const changed = tx.deliver({ ...token, token: 'other-fixture' });
    await tick();
    expect(shop.matching('order_status')).toHaveLength(1);
    expect(shop.matching('create_payment')).toHaveLength(1);
    expect(tx.challenge).not.toHaveBeenCalled();
    tx.signal('SUCCEEDED');
    tx.signal('INTERNAL_ERROR');
    await tick(kind === 'timeout' ? 10001 : 2000);
    if (kind === 'timeout')
      expect(shop.matching('create_payment')[0].init.signal.aborted).toBe(true);
    expect(shop.observe()).toEqual(start);
    expect(tx.challenge).not.toHaveBeenCalled();
    observed = true;
    await tick(2000);
    expect(await Promise.all([first, duplicate, changed])).toEqual([
      'continued',
      'rejected',
      'rejected',
    ]);
    expect(tx.challenge).toHaveBeenCalledTimes(1);
    create.resolve(reply(status()));
    tx.signal('USER_CANCEL');
    tx.signal('SUCCEEDED');
    await tick(4000);
    expect(tx.start).toHaveBeenCalledTimes(1);
    expect(tx.challenge).toHaveBeenCalledTimes(1);
    expect(shop.observe()).toEqual([...start, success, ['loader', false]]);
    expect(checkout.getStatus().state).toBe('completed');
    verifyWire();
    await checkout.destroy();
  }
);

test.each(['succeeded', 'failed'])(
  'a matching terminal create invalidates older processing and waits for fresh %s status',
  async finalStatus => {
    const create = deferred<Answer>(),
      old = deferred<Answer>(),
      fresh = deferred<Answer>();
    shop.routes.create_payment = () => create.promise;
    shop.routes.order_status = () =>
      shop.matching('order_status').length === 1 ? old.promise : fresh.promise;
    const { checkout, tx } = await begin();
    const outcome = tx.deliver();
    await tick();
    expect(shop.matching('order_status')).toHaveLength(1);
    create.resolve(reply(status('succeeded')));
    await tick();
    expect(shop.observe()).toEqual(start);
    expect(tx.challenge).not.toHaveBeenCalled();
    old.resolve(reply(status()));
    await tick();
    expect(shop.matching('order_status')).toHaveLength(2);
    expect(shop.observe()).toEqual(start);
    expect(tx.challenge).not.toHaveBeenCalled();
    fresh.resolve(reply(status(finalStatus)));
    await tick(6000);
    expect(await outcome).toBe('rejected');
    expect(tx.challenge).not.toHaveBeenCalled();
    expect(shop.observe()).toEqual([
      ...start,
      finalStatus === 'succeeded' ? success : ['failure', expect.any(Error)],
      ['loader', false],
    ]);
    verifyWire();
    await checkout.destroy();
  }
);

test.each([
  ['create_payment', 'processing'],
  ['order_status', 'processing'],
  ['create_payment', 'succeeded'],
  ['order_status', 'succeeded'],
])('HTTP 200 error from %s cannot authorize %s', async (channel, state) => {
  const { checkout, tx } = await begin();
  shop.routes.create_payment = shop.routes.order_status = () =>
    reply(status('processing', 'unconfirmed'));
  const envelope = jest.fn(async () => ({
    status: 'error',
    data: status(state),
  }));
  shop.routes[channel] = () => ({ ...reply(null), json: envelope });
  const result = tx.deliver();
  await tick(4000);
  expect(envelope).toHaveBeenCalled();
  expect(shop.observe()).toEqual(start);
  expect(tx.challenge).not.toHaveBeenCalled();
  shop.routes.order_status = () => reply(status());
  await tick(2500);
  expect(await result).toBe('continued');
  expect(tx.challenge).toHaveBeenCalledTimes(1);
  expect(shop.observe()).toEqual(start);
  shop.routes.order_status = () => reply(status('failed'));
  await tick(4000);
  expect(shop.observe()).toEqual([
    ...start,
    ['failure', expect.any(Error)],
    ['loader', false],
  ]);
  expect(tx.challenge).toHaveBeenCalledTimes(1);
  verifyWire();
  await checkout.destroy();
});

const foreignBindings = [
  { order_id: attempt },
  { yuno_attempt_id: order },
  { yuno_submission_hash: submission({ ...token, token: 'different' }) },
];
test.each([
  {
    field: 'error envelope',
    answer: {
      ...reply(null),
      json: async () => ({ status: 'error', data: status('succeeded') }),
    },
  },
  ...foreignBindings.map(mismatch => ({
    field: Object.keys(mismatch)[0],
    answer: reply({ ...status('succeeded'), ...mismatch }),
  })),
])(
  'a manual read ignores $field and reports only a bound refusal',
  async ({ answer }) => {
    const { checkout, tx } = await begin();
    const beforeReads = shop.events.length;
    const transitions = () =>
      shop.events.slice(beforeReads).filter(([name]) => name === 'state');
    expect(checkout.getStatus().state).toBe('processing');
    const first = deferred<Answer>(),
      next = deferred<Answer>();
    shop.routes.create_payment = () =>
      reply(status('processing', 'unconfirmed'));
    shop.routes.order_status = () =>
      shop.matching('order_status').length === 1 ? first.promise : next.promise;
    const delivery = tx.deliver();
    await tick();
    expect(shop.matching('order_status')).toHaveLength(1);
    const reported = jest.fn();
    const initial = checkout.checkOrderStatus().then(reported);
    await tick();
    expect(reported).not.toHaveBeenCalled();
    expect(shop.matching('order_status')).toHaveLength(1);
    first.resolve(answer);
    await tick();
    await initial;
    expect(reported.mock.calls).toEqual([['processing']]);
    expect(checkout.getStatus().state).toBe('processing');
    expect(transitions()).toEqual([]);
    expect(shop.observe()).toEqual(start);
    expect(tx.challenge).not.toHaveBeenCalled();
    const final = checkout.checkOrderStatus().then(reported);
    await tick();
    expect(reported.mock.calls).toEqual([['processing']]);
    expect(shop.matching('order_status')).toHaveLength(2);
    next.resolve(reply(status('failed')));
    await tick(5000);
    await final;
    expect(reported.mock.calls).toEqual([['processing'], ['failed']]);
    expect(await delivery).toBe('rejected');
    expect(checkout.getStatus().state).toBe('error');
    expect(transitions()).toEqual([['state', 'error', 'processing']]);
    expect(tx.challenge).not.toHaveBeenCalled();
    expect(shop.observe()).toEqual([
      ...start,
      ['failure', expect.any(Error)],
      ['loader', false],
    ]);
    verifyWire();
    await checkout.destroy();
  }
);

test.each(
  foreignBindings.flatMap(mismatch =>
    ['create_payment', 'order_status'].map(channel => ({
      channel,
      mismatch,
      field: Object.keys(mismatch)[0],
    }))
  )
)(
  'foreign $field processing on $channel cannot open a challenge',
  async ({ channel, mismatch }) => {
    shop.routes.create_payment = shop.routes.order_status = () =>
      reply(status('processing', 'unconfirmed'));
    shop.routes[channel] = () => reply({ ...status(), ...mismatch });
    const { checkout, tx } = await begin();
    const outcome = tx.deliver();
    await tick(4000);
    expect(shop.matching('order_status').length).toBeGreaterThan(0);
    expect(shop.observe()).toEqual(start);
    expect(tx.challenge).not.toHaveBeenCalled();
    shop.routes.order_status = () => reply(status('succeeded'));
    await tick(4000);
    expect(await outcome).toBe('rejected');
    expect(tx.challenge).not.toHaveBeenCalled();
    expect(shop.observe()).toEqual([...start, success, ['loader', false]]);
    verifyWire();
    await checkout.destroy();
  }
);

test.each([
  ...foreignBindings,
  { checkout_status: 'unknown' },
  { checkout_status: undefined },
  { action_required_token: 'foreign' },
  { yuno_creation: 'closed' },
  { yuno_creation: 'unconfirmed' },
  { yuno_creation: undefined },
])(
  'invalid settlement %# never releases an unanswered charge',
  async mismatch => {
    shop.routes.order_status = shop.routes.create_payment = () =>
      reply({ ...status('succeeded'), ...mismatch });
    const { checkout, tx } = await begin();
    const outcome = tx.deliver();
    tx.signal('SUCCEEDED');
    await tick(32000);
    expect(await outcome).toBe('rejected');
    expect(tx.challenge).not.toHaveBeenCalled();
    expect(shop.observe()).toEqual([...start, ['pending', { orderId: order }]]);
    checkout.setDisabled(false);
    shop.button()?.click();
    await expect(checkout.updatePrice('changed')).rejects.toThrow();
    expect(tx.start).toHaveBeenCalledTimes(1);
    shop.routes.order_status = () => reply(status('succeeded'));
    await tick(10000);
    expect(shop.observe()).toEqual([
      ...start,
      ['pending', { orderId: order }],
      success,
      ['loader', false],
    ]);
    expect(tx.challenge).not.toHaveBeenCalled();
    verifyWire();
    await checkout.destroy();
  }
);

test.each(['none', 'manual', 'notification'])(
  'extra %s reads preserve the automatic confirmation window',
  async mode => {
    const started = Date.now();
    shop.routes.order_status = () =>
      reply(
        status(Date.now() - started >= 905000 ? 'succeeded' : 'processing')
      );
    const { checkout, tx } = await begin();
    await tx.deliver();
    await tick(28000);
    expect(shop.observe()).toContainEqual(['pending', { orderId: order }]);
    for (let i = 0; i < 6; i++) {
      await tick(5000);
      if (mode === 'manual')
        await expect(checkout.checkOrderStatus()).resolves.toBe('processing');
      if (mode === 'notification') tx.signal('SUCCEEDED');
    }
    await tick(870000);
    expect(shop.observe().slice(-2)).toEqual([success, ['loader', false]]);
    expect(shop.matching('create_payment')).toHaveLength(1);
    await checkout.destroy();
  }
);

test.each(['succeeded', 'failed', 'cancelled'])(
  'checks after %s never return an old result',
  async state => {
    const { checkout, tx } = await begin();
    const read = deferred<Answer>();
    shop.routes.order_status = () => read.promise;
    await tx.deliver();
    const checks = [checkout.checkOrderStatus(), checkout.checkOrderStatus()];
    read.resolve(reply(status(state)));
    const result = state === 'succeeded' ? 'succeeded' : 'failed';
    expect(await Promise.all(checks)).toEqual([result, result]);
    await expect(checkout.checkOrderStatus()).rejects.toThrow(
      'No payment is waiting'
    );
    expect(shop.matching('order_status')).toHaveLength(1);
    await checkout.destroy();
  }
);

test('exhaustion and invalidated fetch never overlap manual status or repeat a payment', async () => {
  const { checkout, tx } = await begin();
  let active = 0,
    peak = 0,
    aborts = 0;
  const late = deferred<Answer>();
  const final = deferred<Answer>();
  shop.routes.order_status = async ({ init }) => {
    active++;
    peak = Math.max(peak, active);
    init.signal.addEventListener('abort', () => {
      aborts++;
    });
    try {
      const n = shop.matching('order_status').length;
      if (n === 16) return await late.promise;
      if (n > 105) return await final.promise;
      return reply(status());
    } finally {
      active--;
    }
  };
  await tx.deliver();
  await tick();
  for (let n = 0; n < 50 && shop.matching('order_status').length < 16; n++)
    await tick(1000);
  expect(shop.matching('order_status')).toHaveLength(16);
  await tick(5000);
  expect(aborts).toBe(1);
  const manual = jest.fn();
  void checkout.checkOrderStatus().then(manual);
  await tick(11000);
  expect(manual).toHaveBeenCalledWith('processing');
  expect(shop.matching('order_status')).toHaveLength(16);
  late.resolve(reply(status('failed')));
  await tick(950000);
  expect(shop.observe()).toEqual([...start, ['pending', { orderId: order }]]);
  expect(shop.matching('order_status')).toHaveLength(105);
  const checks = [checkout.checkOrderStatus(), checkout.checkOrderStatus()];
  await tick();
  expect(shop.matching('order_status')).toHaveLength(106);
  final.resolve(reply(status('succeeded')));
  expect(await Promise.all(checks)).toEqual(['succeeded', 'succeeded']);
  expect(peak).toBe(1);
  expect(aborts).toBe(1);
  expect(shop.observe().slice(-2)).toEqual([success, ['loader', false]]);
  verifyWire();
  await checkout.destroy();
});

test('status deadline spans body parsing and holds the read slot until stale JSON settles', async () => {
  const { checkout, tx } = await begin();
  const body = deferred<Awaited<ReturnType<Answer['json']>>>();
  const json = jest.fn(() => body.promise);
  const aborted = jest.fn();
  const fresh = deferred<Answer>();
  shop.routes.create_payment = () => reply(status('processing', 'unconfirmed'));
  shop.routes.order_status = ({ init }) => {
    init.signal.addEventListener('abort', aborted);
    if (shop.matching('order_status').length === 1)
      return { ...reply(null), json };
    return fresh.promise;
  };
  const delivered = tx.deliver();
  await tick(4999);
  expect(json).toHaveBeenCalledTimes(1);
  expect(aborted).not.toHaveBeenCalled();
  const waiting = jest.fn(),
    manual = jest.fn();
  void checkout.checkOrderStatus().then(waiting);
  await tick(1);
  expect(aborted).toHaveBeenCalledTimes(1);
  expect(waiting.mock.calls).toEqual([['processing']]);
  void checkout.checkOrderStatus().then(manual);
  await tick();
  expect(manual.mock.calls).toEqual([['processing']]);
  await tick(2200);
  expect(shop.matching('order_status')).toHaveLength(1);
  expect(shop.observe()).toEqual(start);
  body.resolve(await reply(status('succeeded')).json());
  await tick(2500);
  expect(shop.matching('order_status')).toHaveLength(2);
  expect(shop.observe()).toEqual(start);
  expect(tx.challenge).not.toHaveBeenCalled();
  fresh.resolve(reply(status('failed')));
  await tick(3000);
  expect(await delivered).toBe('rejected');
  expect(tx.challenge).not.toHaveBeenCalled();
  expect(shop.observe()).toEqual([
    ...start,
    ['failure', expect.any(Error)],
    ['loader', false],
  ]);
  expect(aborted).toHaveBeenCalledTimes(1);
  verifyWire();
  await checkout.destroy();
});

test('destroy aborts body consumption, rejects a waiting callback and discards late creation', async () => {
  const pending = deferred<Answer>();
  const body = deferred<Awaited<ReturnType<Answer['json']>>>();
  shop.routes.create_payment = () => pending.promise;
  shop.routes.order_status = () => ({ ...reply({}), json: () => body.promise });
  const { checkout, tx } = await begin();
  const result = tx.deliver();
  await tick();
  await Promise.all([checkout.destroy(), checkout.destroy()]);
  for (const path of ['create_payment', 'order_status']) {
    expect(shop.matching(path)[0].init.signal.aborted).toBe(true);
  }
  body.resolve(await reply(status('succeeded')).json());
  pending.resolve(reply(status()));
  await tick(60000);
  expect(await result).toBe('rejected');
  expect(tx.challenge).not.toHaveBeenCalled();
  expect(tx.unmount).toHaveBeenCalledTimes(1);
  expect(shop.matching('order_status')).toHaveLength(1);
  expect(shop.observe().map(([name]) => name)).not.toContain('success');
  verifyWire();
});

test.each(['failed', 'cancelled'])(
  'only status can declare %s and a spent order stays locked',
  async outcome => {
    const { checkout, tx } = await begin();
    shop.routes.create_payment = () => reply(status(outcome, 'closed'));
    shop.routes.order_status = () => reply(status('processing', 'unconfirmed'));
    const delivery = tx.deliver();
    await tick();
    expect(shop.observe()).toEqual(start);
    shop.routes.order_status = () => reply(status(outcome, 'closed'));
    tx.signal('SUCCEEDED');
    await tick(4000);
    expect(await delivery).toBe('rejected');
    checkout.setDisabled(false);
    shop.button()?.click();
    await expect(checkout.updatePrice('new')).rejects.toThrow();
    await expect(
      checkout.initMethod(card, document.querySelector('#other'), {})
    ).rejects.toThrow();
    expect(checkout.getStatus().state).toBe('error');
    expect(shop.observe()).toEqual([
      ...start,
      outcome === 'failed' ? ['failure', expect.any(Error)] : ['cancel'],
      ['loader', false],
    ]);
    expect(tx.start).toHaveBeenCalledTimes(1);
    verifyWire();
    await checkout.destroy();
  }
);

test.each([
  'FORM_INVALID',
  'COLLECT_FAILED',
  'USER_CANCEL',
  'silent',
  'rejected',
])('retires %s before rearming the card', async problem => {
  const checkout = await shop.checkout();
  const a = shop.current();
  await expect(a.deliver()).resolves.toBe('rejected');
  const release = deferred();
  a.unmount.mockReturnValueOnce(release.promise);
  if (problem === 'rejected') a.start.mockRejectedValueOnce(Error(token.token));
  await shop.press();
  if (!['silent', 'rejected'].includes(problem)) a.signal(problem);
  await tick(problem === 'silent' ? 30001 : 0);
  shop.button()?.click();
  expect(a.unmount).toHaveBeenCalledTimes(1);
  expect(shop.transactions).toHaveLength(1);
  release.resolve();
  await tick();
  const b = shop.current();
  expect(b).not.toBe(a);
  expect(checkout.isReady()).toBe(true);
  expect(shop.observe()).toEqual([
    ...start,
    problem === 'USER_CANCEL' ? ['cancel'] : ['failure', expect.any(Error)],
    ['loader', false],
  ]);
  await shop.press();
  await expect(a.deliver({ ...token, token: 'abandoned' })).resolves.toBe(
    'rejected'
  );
  expect(shop.matching('create_payment')).toHaveLength(0);
  expect(await b.deliver()).toBe('continued');
  await tick();
  verifyWire();
  await checkout.destroy();
});

test.each(['succeeded', 'failed'])(
  'synchronous host reentry cannot duplicate a %s purchase',
  async outcome => {
    let attempted = false;
    let replay: Promise<string>;
    const checkout = await shop.checkout({
      onPaymentStarted(method, info) {
        shop.events.push(['start', method, info]);
        if (attempted) return;
        attempted = true;
        shop
          .button()
          .dispatchEvent(
            new MouseEvent('click', { bubbles: true, cancelable: true })
          );
      },
      onSuccess: result => terminal('success', result),
      onPaymentFail: error => terminal('failure', error),
    });
    const button = shop.button();
    const tx = shop.current();
    function terminal(label: string, payload: unknown) {
      shop.events.push([label, payload]);
      if (replay) return;
      checkout.setDisabled(false);
      button.click();
      replay = tx.deliver();
    }
    await shop.press();
    expect(shop.observe()).toEqual(start);
    expect(tx.start).toHaveBeenCalledTimes(1);
    expect(await tx.deliver()).toBe('continued');
    shop.routes.order_status = () => reply(status(outcome));
    tx.signal('SUCCEEDED');
    await tick(6000);
    await expect(replay).resolves.toBe('rejected');
    expect(shop.observe()).toEqual([
      ...start,
      outcome === 'succeeded' ? success : ['failure', expect.any(Error)],
      ['loader', false],
    ]);
    expect(tx.start).toHaveBeenCalledTimes(1);
    expect(tx.challenge).toHaveBeenCalledTimes(1);
    expect(shop.transactions).toHaveLength(1);
    verifyWire();
    await checkout.destroy();
  }
);

test('confirmed settlement survives a throwing host and rejected cleanup', async () => {
  const onSuccess = jest.fn(() => {
    throw Error(token.token);
  });
  const checkout = await shop.checkout({ onSuccess });
  const tx = shop.current();
  tx.unmount.mockRejectedValueOnce(Error(token.token));
  await shop.press();
  shop.routes.order_status = () => reply(status('succeeded'));
  await tx.deliver();
  tx.signal('ERROR');
  await tick(10000);
  expect(onSuccess).toHaveBeenCalledTimes(1);
  expect(checkout.getStatus().state).toBe('completed');
  expect(shop.observe()).toEqual([...start, ['loader', false]]);
  await checkout.destroy();
  verifyWire();
});

test('card validation and host disable guard tokenization, teardown guards stale callbacks', async () => {
  const checkout = await shop.checkout();
  const tx = shop.current();
  const holder = document.querySelector<HTMLInputElement>(
    '#checkout input[type="text"]'
  );
  expect(holder.parentElement.style.display).not.toBe('none');
  await shop.press('');
  checkout.setDisabled(true);
  await shop.press();
  expect(tx.start).not.toHaveBeenCalled();
  checkout.setDisabled(false);
  await shop.press();
  expect(tx.start).toHaveBeenCalledTimes(1);
  await checkout.destroy();
  await expect(tx.deliver()).resolves.toBe('rejected');
  expect(shop.matching('create_payment')).toHaveLength(0);
  shop.clean();
});

test.each([
  { token: ' ' },
  { checkout_session: '' },
  { token: token.token + 'b\0c' },
  { checkout_session: token.checkout_session + 'a\0b' },
  { token: token.token + '\ud800' },
  { checkout_session: token.checkout_session + '\udfff' },
  { token: token.token + 'x'.repeat(65536) },
  { checkout_session: token.checkout_session + 'x'.repeat(65536) },
  null,
])(
  'invalid callback or digest failure %# cannot dispatch or select Primer',
  async invalid => {
    const { checkout, tx } = await begin();
    if (!invalid)
      jest
        .mocked(window.crypto.subtle.digest)
        .mockRejectedValueOnce(Error(token.token));
    expect(await tx.deliver({ ...token, ...invalid })).toBe('rejected');
    await tick();
    if (!invalid) expect(window.crypto.subtle.digest).toHaveBeenCalledTimes(1);
    expect(tx.rejections).toEqual([expect.any(Error)]);
    shop.clean(tx.rejections);
    expect(tx.challenge).not.toHaveBeenCalled();
    expect(shop.calls.map(call => call.path)).toEqual([
      'create_client_session',
    ]);
    expect(shop.render).not.toHaveBeenCalled();
    expect(shop.headless).not.toHaveBeenCalled();
    await checkout.destroy();
    shop.clean();
  }
);

test.each(['destroy', 'selection conflict'])(
  'a valid digest finishing after %s cannot submit',
  async retirement => {
    const { checkout, tx } = await begin();
    const gate = deferred();
    const digest = jest.mocked(window.crypto.subtle.digest);
    const calculate = digest.getMockImplementation();
    const calculated = jest.fn();
    digest.mockImplementationOnce(async (algorithm, bytes) => {
      const hash = await calculate(algorithm, bytes);
      calculated(Buffer.from(hash).toString('hex'));
      await gate.promise;
      return hash;
    });
    const result = tx.deliver();
    await tick();
    expect(calculated.mock.calls).toEqual([[submission()]]);
    expect(shop.matching('create_payment')).toHaveLength(0);
    const retire =
      retirement === 'destroy'
        ? checkout.destroy()
        : expect(shop.checkout({ priceId: 'other-plan' })).rejects.toThrow();
    await tick();
    gate.resolve();
    await retire;
    await tick(35000);
    expect(await result).toBe('rejected');
    expect(tx.rejections).toEqual([expect.any(Error)]);
    expect(tx.challenge).not.toHaveBeenCalled();
    expect(shop.calls.map(call => call.path)).toEqual([
      'create_client_session',
    ]);
    expect(shop.render).not.toHaveBeenCalled();
    shop.clean();
    if (retirement !== 'destroy') await checkout.destroy();
  }
);

test.each(['fields', 'mount'])(
  'a stalled %s setup expires once and does not resume on a replacement',
  async step => {
    const late = deferred();
    const onRenderError = jest.fn();
    shop.prepare.mockImplementationOnce(tx => {
      if (step === 'fields') {
        tx.secureFields.mockImplementationOnce(async () => {
          await late.promise;
          return { create: tx.create };
        });
      } else {
        const create = tx.create.getMockImplementation();
        tx.create.mockImplementationOnce(config => {
          const field = create(config);
          field.mount.mockImplementationOnce(() => late.promise);
          return field;
        });
      }
    });
    const failure = jest.fn();
    const pending = shop.checkout({ onRenderError }).catch(failure);
    await tick(31000);
    expect(failure).toHaveBeenCalledTimes(1);
    await pending;
    expect(onRenderError.mock.calls).toEqual([[card]]);
    const old = shop.current();
    expect(old.unmount).toHaveBeenCalledTimes(1);
    const replacement = await shop.checkout();
    await tick();
    const html = document.querySelector('#checkout').innerHTML;
    late.resolve();
    await tick();
    expect(old.create).toHaveBeenCalledTimes(step === 'fields' ? 0 : 1);
    expect(document.querySelector('#checkout').innerHTML).toBe(html);
    expect(shop.current()).not.toBe(old);
    await expect(old.deliver()).resolves.toBe('rejected');
    await replacement.destroy();
  }
);

test('a stalled unmount settles destroy without permitting an unsafe replacement', async () => {
  const checkout = await shop.checkout();
  const tx = shop.current();
  const late = deferred();
  tx.unmount.mockReturnValueOnce(late.promise);
  const done = jest.fn();
  void checkout.destroy().then(done);
  await tick(31000);
  expect(done).toHaveBeenCalledTimes(1);
  await expect(shop.checkout()).rejects.toThrow();
  expect(tx.unmount).toHaveBeenCalledTimes(1);
  late.resolve();
  await tick();
  expect(shop.transactions).toHaveLength(1);
  await expect(tx.deliver()).resolves.toBe('rejected');
});

test('a failed remount reports the card render error and retires that transaction once', async () => {
  const onRenderError = jest.fn();
  const checkout = await shop.checkout({ onRenderError });
  shop.prepare.mockImplementationOnce(tx =>
    tx.secureFields.mockRejectedValueOnce(Error(token.token))
  );
  await shop.press();
  shop.current().signal('FORM_INVALID');
  await tick();
  expect(checkout.getStatus().state).toBe('error');
  expect(onRenderError.mock.calls).toEqual([[card]]);
  const failed = shop.current();
  expect(failed.unmount).toHaveBeenCalledTimes(1);
  await expect(failed.deliver()).resolves.toBe('rejected');
  await checkout.destroy();
  expect(failed.unmount).toHaveBeenCalledTimes(1);
  shop.clean();
});

test('partial secure-field mount rejection disposes once and permits a fresh checkout', async () => {
  shop.prepare.mockImplementationOnce(tx => {
    const real = tx.create.getMockImplementation();
    tx.create.mockImplementation(config => {
      if (config.name === 'cvv') throw Error(token.token);
      return real(config);
    });
  });
  const onRenderError = jest.fn();
  const result = await shop.checkout({ onRenderError }).then(
    () => null,
    e => e
  );
  expect(result).toBeInstanceOf(Error);
  expect(shop.current().unmount).toHaveBeenCalledTimes(1);
  expect(onRenderError.mock.calls).toEqual([[card]]);
  expect(document.querySelectorAll('#checkout iframe')).toHaveLength(0);
  shop.clean(result);
  const retry = await shop.checkout();
  expect(shop.initialize).toHaveBeenCalledTimes(1);
  expect(shop.transactions).toHaveLength(2);
  expect(retry.isReady()).toBe(true);
  await retry.destroy();
});

test('a session cannot initialize a different browser key on the same page', async () => {
  const first = await shop.checkout();
  shop.current();
  await first.destroy();
  shop.routes.create_client_session = () =>
    reply({
      ...selected,
      yuno: { ...descriptor, public_key: 'sandbox_different' },
    });
  await expect(shop.checkout()).rejects.toThrow();
  expect(shop.initialize).toHaveBeenCalledTimes(1);
  expect(shop.load).toHaveBeenCalledTimes(1);
  expect(shop.transactions).toHaveLength(1);
});

test('missing secure fields show inline feedback and retry clears the purchase error', async () => {
  const checkout = await shop.checkout();
  const tx = shop.current();
  const holder = document.querySelector<HTMLInputElement>(
    '#checkout input[type=text]'
  );
  holder.value = 'Test Buyer';
  for (const field of ['pan', 'expiration']) {
    const changed = tx.fields.get(field).options.onChange as (
      event: unknown
    ) => void;
    changed({ isDirty: true, error: false });
  }
  const error = document
    .querySelector('#checkout iframe[title=cvv]')
    .closest('[id]')
    .parentElement.parentElement.querySelector('.errorContainer');
  expect(error.textContent).toBe('');
  shop.button().click();
  expect(error.textContent).toBeTruthy();
  expect(tx.start).not.toHaveBeenCalled();
  await shop.press();
  expect(error.textContent).toBe('');
  tx.signal('COLLECT_FAILED');
  await tick();
  const banner = document.querySelector(
    '#checkout .ff-payment-method-card .payment-errors-container'
  );
  expect(banner.textContent).toMatch(/Payment could not be completed/);
  await shop.press();
  expect(shop.current().start).toHaveBeenCalledTimes(1);
  expect(banner.textContent).toBe('');
  await checkout.destroy();
});

test.each([
  ['buyer@example.invalid', undefined],
  ['edited@example.test', 'test+edited@example.test'],
])(
  'payment email template only applies to a valid edited email %s',
  async (value, expected) => {
    const checkout = await shop.checkout({
      card: { emailAddress: { visible: true, template: 'test+{{email}}' } },
    });
    const email = document.querySelector<HTMLInputElement>(
      '#checkout input[type=email]'
    );
    email.value = 'invalid';
    await shop.press();
    expect(shop.current().start).not.toHaveBeenCalled();
    email.value = value;
    await shop.press();
    await shop.current().deliver();
    expect(shop.matching('create_payment')[0].body.email_address).toBe(
      expected
    );
    await checkout.destroy();
  }
);

test('dirty hosted-field feedback and editable email remain separate from provider data', async () => {
  shop.routes.create_client_session = () =>
    reply({ ...selected, show_email_field: true });
  const checkout = await shop.checkout();
  const tx = shop.current();
  const input = jest.fn();
  checkout.on('input-error', input);
  for (const [field, name] of [
    ['pan', 'cardNumber'],
    ['expiration', 'expiryDate'],
    ['cvv', 'cvv'],
  ]) {
    const change = tx.fields.get(field).options.onChange as (
      event: unknown
    ) => void;
    const invalid = {
      isDirty: true,
      error: true,
      errorMessage: token.token,
    };
    change(invalid);
    expect(input).toHaveBeenLastCalledWith({
      name,
      error: expect.stringMatching(/.+/),
    });
    change({ isDirty: true, error: false });
    expect(input).toHaveBeenLastCalledWith({ name, error: null });
  }
  const email = document.querySelector<HTMLInputElement>(
    '#checkout input[type=email]'
  );
  const edit = (text: string) => {
    email.value = text;
    email.dispatchEvent(new Event('input', { bubbles: true }));
    email.dispatchEvent(new Event('change', { bubbles: true }));
  };
  edit('invalid');
  await shop.press();
  expect(tx.start).not.toHaveBeenCalled();
  edit('changed@example.invalid');
  await shop.press();
  await tx.deliver();
  expect(shop.matching('create_payment')[0].body.email_address).toBe(
    'changed@example.invalid'
  );
  shop.clean(input.mock.calls);
  await checkout.destroy();
});

test('a failed owned script download can be retried on the same page', async () => {
  const { loadScript } = jest.requireActual<
    typeof import('../src/utils/script-loader')
  >('../src/utils/script-loader');
  shop.load.mockImplementationOnce(opts =>
    loadScript({ ...opts, type: 'application/x-test' })
  );
  const failure = expect(shop.checkout()).rejects.toThrow(
    'Card checkout unavailable'
  );
  await tick();
  const node = document.querySelector('script[src="' + script + '"]');
  node.dispatchEvent(new Event('error'));
  await failure;
  expect(node.isConnected).toBe(false);
  expect(shop.initialize).not.toHaveBeenCalled();
  const retry = await shop.checkout();
  expect(retry.isReady()).toBe(true);
  expect(shop.load).toHaveBeenCalledTimes(2);
  expect(shop.initialize).toHaveBeenCalledTimes(1);
  await retry.destroy();
});

test.each(['rejection', 'timeout', 'conflict', 'initialization'])(
  'pinned script %s fails closed',
  async reason => {
    if (reason === 'rejection')
      shop.load.mockRejectedValueOnce(Error(token.token));
    if (reason === 'timeout')
      shop.load.mockReturnValueOnce(new Promise(() => {}));
    if (reason === 'initialization')
      shop.initialize.mockRejectedValueOnce(Error(token.token));
    if (reason === 'conflict') {
      const existing = document.createElement('script');
      existing.type = 'application/x-test';
      existing.src = script.replace('v2.11.2', 'v2.0.0');
      document.head.append(existing);
    }
    const failure = shop.checkout().then(
      () => null,
      e => e
    );
    await tick(60000);
    const error = await failure;
    expect(error).toBeInstanceOf(Error);
    expect(shop.render.mock.calls.length).toBe(0);
    expect(shop.calls).toHaveLength(1);
    expect(shop.transactions).toHaveLength(0);
    shop.clean(error);
    if (reason === 'rejection') {
      const retry = await shop.checkout();
      expect(shop.load).toHaveBeenCalledTimes(2);
      await retry.destroy();
    } else {
      await expect(shop.checkout()).rejects.toThrow(
        'Card checkout unavailable'
      );
      expect(shop.load).toHaveBeenCalledTimes(reason === 'conflict' ? 0 : 1);
      expect(shop.initialize).toHaveBeenCalledTimes(
        reason === 'initialization' ? 1 : 0
      );
    }
  }
);

test('direct creation proves continuation but does not prove a charge', async () => {
  const { checkout, tx } = await begin();
  const read = deferred<Answer>();
  shop.routes.order_status = () => read.promise;
  const continued = tx.deliver();
  await tick();
  expect(tx.challenge).toHaveBeenCalledTimes(1);
  await expect(continued).resolves.toBe('continued');
  expect(shop.observe()).toEqual(start);
  expect(shop.button().disabled).toBe(true);
  for (const loader of document.querySelectorAll<HTMLElement>(
    '#checkout .loader-container'
  )) {
    expect(
      loader.style.display === 'none' ||
        loader.hidden ||
        loader.style.pointerEvents === 'none'
    ).toBe(true);
  }
  read.resolve(reply(status('succeeded')));
  await tick();
  expect(shop.observe()).toEqual([...start, success, ['loader', false]]);
  verifyWire();
  await checkout.destroy();
});

describe('host lifetime', () => {
  test.each(['succeeded', 'failed'])(
    'bound %s status survives a terminal create during the read',
    async terminal => {
      const create = deferred<Answer>();
      const read = deferred<Answer>();
      shop.routes.create_payment = () => create.promise;
      shop.routes.order_status = () => {
        if (shop.matching('order_status').length === 1) return read.promise;
        throw Error('Status unavailable');
      };
      const { checkout, tx } = await begin();
      const callback = tx.deliver();
      await tick();
      expect(shop.matching('order_status')).toHaveLength(1);
      const manual = checkout.checkOrderStatus();
      create.resolve(
        reply(status(terminal === 'failed' ? 'succeeded' : 'failed'))
      );
      await tick();
      expect(shop.observe()).toEqual(start);
      expect(shop.matching('order_status')).toHaveLength(1);
      read.resolve(reply(status(terminal)));
      await tick(12000);
      expect(await manual).toBe(terminal);
      expect(await callback).toBe('rejected');
      expect(shop.observe()).toEqual([
        ...start,
        terminal === 'succeeded' ? success : ['failure', expect.any(Error)],
        ['loader', false],
      ]);
      expect(checkout.getStatus().state).toBe(
        terminal === 'succeeded' ? 'completed' : 'error'
      );
      expect(tx.challenge).not.toHaveBeenCalled();
      expect(shop.matching('order_status')).toHaveLength(1);
      verifyWire();
      await checkout.destroy();
    }
  );

  test.each(['start', 'loader', 'digest'] as const)(
    'disable at %s prevents collection or dispatch',
    async phase => {
      const loader = jest.fn((active: boolean) => {
        if (phase === 'loader' && active) checkout.setDisabled(true);
      });
      const checkout = await shop.checkout({
        onPaymentStarted() {
          if (phase === 'start') checkout.setDisabled(true);
        },
        onLoaderChange: loader,
      });
      const tx = shop.current();
      await shop.press();
      if (phase === 'digest') {
        expect(tx.start).toHaveBeenCalledTimes(1);
        const gate = deferred();
        const digest = jest.mocked(window.crypto.subtle.digest);
        const calculate = digest.getMockImplementation();
        digest.mockImplementationOnce(async (algorithm, bytes) => {
          const value = await calculate(algorithm, bytes);
          await gate.promise;
          return value;
        });
        const callback = tx.deliver();
        await tick();
        expect(digest).toHaveBeenCalledTimes(1);
        expect(shop.matching('create_payment')).toHaveLength(0);
        checkout.setDisabled(true);
        gate.resolve();
        await tick();
        expect(await callback).toBe('rejected');
      } else {
        expect(tx.start).not.toHaveBeenCalled();
        await expect(tx.deliver()).resolves.toBe('rejected');
      }
      await tick();
      expect(shop.button().disabled).toBe(true);
      expect(tx.challenge).not.toHaveBeenCalled();
      expect(shop.matching('create_payment')).toHaveLength(0);
      expect(loader.mock.calls).toEqual(
        phase === 'start' ? [] : [[true], [false]]
      );
      await checkout.destroy();
      shop.clean();
    }
  );

  test.each(['start', 'loader'])(
    'removing the button at %s prevents collection',
    async phase => {
      const loader = jest.fn((active: boolean) => {
        if (phase === 'loader' && active) shop.button().remove();
      });
      const checkout = await shop.checkout({
        onPaymentStarted() {
          if (phase === 'start') shop.button().remove();
        },
        onLoaderChange: loader,
      });
      const tx = shop.current();
      await shop.press();
      expect(tx.start).not.toHaveBeenCalled();
      expect(loader.mock.calls).toEqual(
        phase === 'start' ? [] : [[true], [false]]
      );
      expect(shop.matching('create_payment')).toHaveLength(0);
      await checkout.destroy();
    }
  );

  test.each(['loader', 'succeeded', 'failed'])(
    'destroy from %s releases the loader exactly once',
    async phase => {
      let disposal: Promise<void>;
      const checkout = await shop.checkout({
        onSuccess(result) {
          shop.events.push(['success', result]);
          disposal = checkout.destroy();
        },
        onPaymentFail(error) {
          shop.events.push(['failure', error]);
          disposal = checkout.destroy();
        },
        onLoaderChange(active) {
          shop.events.push(['loader', active]);
          if (phase === 'loader' && active) disposal = checkout.destroy();
        },
      });
      const observer = jest.fn();
      checkout.on('loader-change', observer);
      const tx = shop.current();
      await shop.press();
      if (phase === 'loader') {
        expect(tx.start).not.toHaveBeenCalled();
        expect(shop.matching('create_payment')).toHaveLength(0);
      } else {
        expect(await tx.deliver()).toBe('continued');
        shop.routes.order_status = () => reply(status(phase));
        tx.signal('SUCCEEDED');
        await tick(6000);
        verifyWire();
      }
      expect(disposal).toBeDefined();
      await disposal;
      await tick();
      expect(observer.mock.calls).toEqual([[true], [false]]);
      const terminal =
        phase === 'succeeded' ? success : ['failure', expect.any(Error)];
      expect(shop.observe()).toEqual([
        ...start,
        ...(phase === 'loader' ? [] : [terminal]),
        ['loader', false],
      ]);
      expect(tx.unmount).toHaveBeenCalledTimes(1);
      expect(checkout.getStatus().state).toBe('destroyed');
      shop.clean();
    }
  );
});

test('Web v2 requires three dirty error-free hosted fields before collection', async () => {
  const checkout = await shop.checkout();
  const tx = shop.current();
  expect(tx.create.mock.calls).toEqual(
    ['pan', 'expiration', 'cvv'].map(name => [
      {
        name,
        options: expect.objectContaining({ onChange: expect.any(Function) }),
      },
    ])
  );
  const holder = document.querySelector<HTMLInputElement>(
    '#checkout input[type="text"]'
  );
  holder.value = 'Test Buyer';
  const press = () => shop.button().click();
  const change = (name: string, isDirty: boolean, error = false) => {
    const handler = tx.fields.get(name).options.onChange as (
      event: unknown
    ) => void;
    handler({
      isDirty,
      error,
      isFieldComplete: true,
      errorMessage: token.token,
    });
    press();
  };
  press();
  change('expiration', true);
  change('cvv', true);
  change('cvv', false);
  change('pan', true);
  change('cvv', true, true);
  expect(tx.start).not.toHaveBeenCalled();
  change('cvv', true);
  expect(tx.start).toHaveBeenCalledTimes(1);
  tx.controllers.onStatus({
    status: 'INTERNAL_ERROR',
    substatus: null,
    message: { code: 'COLLECT_FAILED' },
  });
  await tick();
  expect(shop.current()).not.toBe(tx);
  press();
  expect(shop.current().start).not.toHaveBeenCalled();
  expect(shop.matching('create_payment')).toHaveLength(0);
  shop.clean();
  await checkout.destroy();
});

test('removing a hosted slot during collection prevents dispatch', async () => {
  const { checkout, tx } = await begin();
  document.querySelector('#checkout iframe').parentElement.remove();
  expect(await tx.deliver()).toBe('rejected');
  await tick();
  expect(shop.matching('create_payment')).toHaveLength(0);
  expect(shop.observe()).toEqual([
    ...start,
    ['failure', expect.any(Error)],
    ['loader', false],
  ]);
  await checkout.destroy();
});

test('a terminal create permanently retires challenge permission even if the next status is stale', async () => {
  const { checkout, tx } = await begin();
  shop.routes.create_payment = () => reply(status('succeeded'));
  const early = deferred<Answer>();
  shop.routes.order_status = () =>
    shop.matching('order_status').length === 1
      ? early.promise
      : reply(status());
  const callback = tx.deliver();
  await tick();
  early.resolve(reply(status('processing', 'unconfirmed')));
  await tick(2100);
  expect(shop.matching('order_status').length).toBeGreaterThan(1);
  expect(shop.observe()).toEqual(start);
  expect(tx.challenge).not.toHaveBeenCalled();
  shop.routes.order_status = () => reply(status('succeeded'));
  await tick(2100);
  expect(await callback).toBe('rejected');
  expect(shop.observe()).toEqual([...start, success, ['loader', false]]);
  verifyWire();
  await checkout.destroy();
});
