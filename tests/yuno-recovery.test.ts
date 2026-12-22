import { createHash, randomUUID } from 'crypto';
import {
  setup,
  cleanup,
  checkPrivate,
  Shop,
  selected,
  descriptor,
  reply,
  tick,
  submission,
  Call,
  proof,
  options,
  origin,
  Answer,
  deferred,
} from './helpers/yuno';
let shop: Shop;
beforeEach(() => {
  shop = setup();
});
afterEach(cleanup);

function reserve(buyer: string, index: number) {
  const pair = {
    token: 'T9prW' + index + '-method-' + index + 'V3haQ',
    checkout_session: 'F4maX' + index + '-rotation-' + index + 'K3jhT',
  };
  const session = {
    ...selected,
    order_id: randomUUID(),
    yuno: {
      ...descriptor,
      checkout_session: 'J2meN' + index + '-initial-' + index + 'H6sxQ',
      attempt_id: randomUUID(),
      checkout_proof: createHash('sha256')
        .update('test-checkout-' + index)
        .digest('base64url'),
    },
  };
  return { buyer, pair, session, accepted: false, closed: false, paid: false };
}
type Reservation = ReturnType<typeof reserve>;

function billing(reservations: Reservation[]) {
  const holders = new Map<string, Reservation>();
  const charges = jest.fn();
  const subscribe = jest.fn();
  const byOrder = new Map<string, Reservation>(
    reservations.map(r => [r.session.order_id, r])
  );
  const sessions = [...reservations];
  const bodyFor = (r: Reservation) => ({
    order_id: r.session.order_id,
    yuno_attempt_id: r.session.yuno.attempt_id,
    yuno_submission_hash: submission(r.pair),
    yuno_checkout_proof: r.session.yuno.checkout_proof,
  });
  const result = (r: Reservation) => ({
    order_id: r.session.order_id,
    yuno_attempt_id: r.session.yuno.attempt_id,
    yuno_submission_hash: submission(r.pair),
    checkout_status: r.paid ? 'succeeded' : r.closed ? 'failed' : 'processing',
    yuno_creation: r.accepted ? 'created' : r.closed ? 'closed' : 'unconfirmed',
  });
  const handle = (path: string, body: Record<string, string>) => {
    const r = byOrder.get(body.order_id);
    if (
      !r ||
      Object.entries(bodyFor(r)).some(([key, value]) => body[key] !== value)
    )
      return reply({}, 403);
    if (path === 'create_payment') {
      if (
        r.closed ||
        body.yuno_payment_method_token !== r.pair.token ||
        body.yuno_checkout_session !== r.pair.checkout_session
      )
        return reply({}, 409);
      const owner = holders.get(r.buyer);
      if (owner && owner !== r) r.closed = true;
      else if (!owner) {
        holders.set(r.buyer, r);
        charges(body.order_id);
        r.accepted = true;
      }
    }
    return reply(result(r));
  };
  const settle = (r: Reservation) => {
    if (!r.accepted || r.paid) return;
    r.paid = true;
    subscribe(r.buyer, r.session.order_id);
  };
  const canIssue = (buyer: string) => !holders.has(buyer);
  shop.routes.create_client_session = ({ body }) => {
    const r = sessions.shift();
    return r && body.external_id === r.buyer
      ? reply(r.session)
      : reply({}, 409);
  };
  shop.routes.create_payment = shop.routes.order_status = ({ body, path }) =>
    handle(path, body);
  return { charges, subscribe, handle, bodyFor, settle, canIssue };
}

test.each([false, true])(
  'pre-issued checkouts cannot adopt an unanswered payment across teardown, reverse=%s',
  async reverse => {
    const a = reserve('buyer', 1),
      b = reserve('buyer', 2);
    const c = reserve('different', 3);
    const server = billing([a, b, c]);
    const [winner, loser] = reverse ? [b, a] : [a, b];
    const winnerRoot = reverse ? '#other' : '#checkout';
    const loserRoot = reverse ? '#checkout' : '#other';
    let other: Shop['Billing'];
    jest.isolateModules(() => {
      other = jest.requireActual<typeof import('../src')>('../src').Billing;
    });
    const issue = shop.routes.create_client_session;
    const pending = deferred();
    shop.routes.create_client_session = async call => {
      if (!call.body.yuno_card_v2)
        return server.canIssue(call.body.external_id)
          ? reply({ client_token: 'legacy' })
          : reply({}, 409);
      const response = await issue(call);
      if ((await response.json()).data === loser.session) await pending.promise;
      return response;
    };
    const delayed = deferred<Answer>();
    shop.routes.create_payment = ({ path, body }) => {
      const response = server.handle(path, body);
      return body.order_id === winner.session.order_id
        ? delayed.promise
        : response;
    };
    shop.routes.order_status = ({ path, body }) =>
      body.order_id === winner.session.order_id
        ? reply({}, 503)
        : server.handle(path, body);
    const requestA = shop.checkout();
    await tick();
    const requestB = shop.checkout({ container: '#other' }, other);
    await tick();
    const first = await (reverse ? requestB : requestA);
    expect(shop.matching('create_client_session')).toHaveLength(2);
    const tx = shop.current();
    await shop.press('Test Buyer', winnerRoot);
    const result = tx.deliver(winner.pair);
    await tick();
    expect(server.charges).toHaveBeenCalledWith(winner.session.order_id);
    expect(server.canIssue('buyer')).toBe(false);
    await first.destroy();
    await expect(result).resolves.toBe('rejected');
    pending.resolve();
    const second = await (reverse ? requestA : requestB);
    const competing = shop.current();
    await shop.press('Test Buyer', loserRoot);
    const next = competing.deliver(loser.pair);
    await tick(2100);
    expect(await next).toBe('rejected');
    expect(competing.challenge).not.toHaveBeenCalled();
    expect(second.getStatus().state).toBe('error');
    expect(shop.matching('create_payment').map(c => c.body.order_id)).toEqual([
      winner.session.order_id,
      loser.session.order_id,
    ]);
    const keys = shop
      .matching('create_payment')
      .map(c => c.body.idempotency_key);
    expect(keys.every(Boolean)).toBe(true);
    expect(new Set(keys).size).toBe(2);
    const rollback = shop
      .checkout(
        { container: winnerRoot, paymentMethodOrder: undefined },
        reverse ? other : shop.Billing
      )
      .then(
        () => false,
        () => true
      );
    await tick(4000);
    expect(await rollback).toBe(true);
    expect(
      shop.matching('create_client_session').some(c => !c.body.yuno_card_v2)
    ).toBe(true);
    server.settle(winner);
    server.settle(winner);
    delayed.resolve(
      reply({ order_id: winner.session.order_id, checkout_status: 'succeeded' })
    );
    tx.signal('SUCCEEDED');
    await tick(60000);
    second.setDisabled(false);
    shop.button(loserRoot)?.click();
    await expect(competing.deliver(loser.pair)).resolves.toBe('rejected');
    await tick(6000);
    expect(competing.start).toHaveBeenCalledTimes(1);
    expect(competing.challenge).not.toHaveBeenCalled();
    expect(shop.matching('create_payment')).toHaveLength(2);
    expect(server.charges).toHaveBeenCalledTimes(1);
    expect(server.subscribe.mock.calls).toEqual([
      ['buyer', winner.session.order_id],
    ]);
    expect(server.canIssue('buyer')).toBe(false);
    expect(shop.events.filter(([name]) => name === 'success')).toEqual([]);
    expect(shop.render).not.toHaveBeenCalled();
    await second.destroy();
    const third = await shop.checkout({
      customer: { ...options.customer, externalId: 'different' },
    });
    await shop.press();
    await shop.current().deliver(c.pair);
    expect(server.charges.mock.calls).toEqual([
      [winner.session.order_id],
      [c.session.order_id],
    ]);
    await third.destroy();
  }
);

test('scoped status and create keep the same proof across rotation and reject another checkout', async () => {
  const a = reserve('buyer', 4),
    b = reserve('other', 5);
  const server = billing([a, b]);
  const checkout = await shop.checkout();
  const expected = server.bodyFor(a);
  const inspect = () => {
    checkPrivate(
      [
        expected.yuno_checkout_proof,
        expected.yuno_submission_hash,
        a.pair.token,
        a.pair.checkout_session,
        a.session.yuno.checkout_session,
      ],
      checkout,
      checkout.getStatus(),
      shop.publicOutputs(expected, a.pair)
    );
    checkPrivate(
      [expected.yuno_checkout_proof, expected.yuno_submission_hash],
      shop.make.mock.calls,
      shop.initialize.mock.calls
    );
  };
  inspect();
  const tx = shop.current();
  await shop.press();
  expect(await tx.deliver(a.pair)).toBe('continued');
  await tick();
  inspect();
  server.settle(a);
  await tick(2100);
  expect(shop.events.filter(([label]) => label === 'success')).toEqual([
    ['success', { orderId: a.session.order_id, status: 'succeeded' }],
  ]);
  for (const path of ['create_payment', 'order_status']) {
    const sent = shop.matching(path)[0];
    expect(sent.body).toMatchObject(expected);
    if (path === 'order_status') expect(sent.body).toEqual(expected);
    for (const forged of [undefined, b.session.yuno.checkout_proof, proof]) {
      const denied = server.handle(path, {
        ...sent.body,
        yuno_checkout_proof: forged,
      });
      expect(denied.status).toBe(403);
      expect((await denied.json()).data).toEqual({});
    }
  }
  expect(server.charges).toHaveBeenCalledTimes(1);
  inspect();
  expect(shop.calls.every(c => c.url.startsWith(origin + '/fixture/'))).toBe(
    true
  );
  await checkout.destroy();
  inspect();
});

test('status overtakes a delayed create and irreversibly closed reservation refuses late dispatch', async () => {
  const a = reserve('buyer', 6),
    b = reserve('buyer', 7);
  const server = billing([a, b]);
  const wait = deferred();
  shop.routes.create_payment = async ({ path, body }: Call) => {
    await wait.promise;
    return server.handle(path, body);
  };
  const first = await shop.checkout();
  const tx = shop.current();
  await shop.press();
  const delivery = tx.deliver(a.pair);
  await tick(30100);
  expect(await delivery).toBe('rejected');
  expect(shop.matching('create_payment')).toHaveLength(1);
  expect(shop.events.filter(([label]) => label === 'pending')).toHaveLength(1);
  expect(tx.challenge).not.toHaveBeenCalled();
  a.closed = true;
  await first.checkOrderStatus();
  expect(first.getStatus().state).toBe('error');
  await first.destroy();
  wait.resolve();
  await tick();
  expect(server.charges).not.toHaveBeenCalled();
  const another = await shop.checkout();
  await shop.press();
  await shop.current().deliver(b.pair);
  expect(server.charges.mock.calls).toEqual([[b.session.order_id]]);
  await another.destroy();
});
