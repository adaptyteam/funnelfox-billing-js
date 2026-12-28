import {
  cleanup,
  deferred,
  order,
  reply,
  setup,
  status,
  tick,
  type Shop,
} from './helpers/yuno';

const notice =
  'Your bank has not confirmed the payment yet. Press the button to continue.';
const success = ['success', { orderId: order, status: 'succeeded' }];
let shop: Shop;

beforeEach(() => {
  shop = setup();
});
afterEach(cleanup);

const message = () =>
  document.querySelector('#checkout .payment-errors-container').textContent;
const holder = () =>
  document.querySelector<HTMLInputElement>('#checkout input[type="text"]');

async function challenge(options: Parameters<Shop['checkout']>[0] = {}) {
  const checkout = await shop.checkout(options);
  const tx = shop.current();
  await shop.press();
  expect(await tx.deliver()).toBe('continued');
  await tick();
  expect(checkout.getStatus().state).toBe('processing');
  shop.events.length = 0;
  return { checkout, tx };
}

test('a closed challenge returns control without ending the payment', async () => {
  const { checkout, tx } = await challenge();
  tx.closeChallenge();
  await tick();
  expect(checkout.getStatus().state).toBe('action_required');
  expect(checkout.isProcessing()).toBe(true);
  expect(checkout.isPriceLocked()).toBe(true);
  expect(shop.observe()).toEqual([['loader', false]]);
  expect(shop.events.filter(([label]) => label === 'error')).toEqual([]);
  expect(message()).toBe(notice);
  expect(shop.button().disabled).toBe(false);
  expect(holder().disabled).toBe(true);
  document
    .querySelectorAll('#checkout iframe')
    .forEach(frame =>
      expect(frame.parentElement.hasAttribute('inert')).toBe(true)
    );
  expect(tx.unmount).not.toHaveBeenCalled();
  expect(tx.continuePayment).not.toHaveBeenCalled();
  await checkout.destroy();
});

test.each(['succeeded', 'failed'])(
  'the button reopens the challenge of the same payment: %s',
  async outcome => {
    const { checkout, tx } = await challenge();
    for (let round = 1; round <= 2; round++) {
      tx.closeChallenge();
      await tick();
      shop.button().click();
      shop.button().click();
      await tick();
      expect(tx.continuePayment).toHaveBeenCalledTimes(round);
      expect(checkout.getStatus().state).toBe('processing');
      expect(shop.button().disabled).toBe(true);
      expect(message()).toBe('');
      await tick(1000);
    }
    shop.routes.order_status = () => reply(status(outcome));
    tx.signal(outcome.toUpperCase());
    await tick();
    const reopened = [
      ['loader', false],
      ['loader', true],
    ];
    expect(shop.observe()).toEqual([
      ...reopened,
      ...reopened,
      outcome === 'succeeded' ? success : ['failure', expect.any(Error)],
      ['loader', false],
    ]);
    expect(tx.start).toHaveBeenCalledTimes(1);
    expect(shop.matching('create_payment')).toHaveLength(1);
    expect(shop.transactions).toHaveLength(1);
    shop.clean();
    await checkout.destroy();
  }
);

test('a challenge that cannot be reopened gives the button back', async () => {
  const { checkout, tx } = await challenge();
  tx.closeChallenge();
  await tick();
  tx.continuePayment.mockRejectedValueOnce(Error('PAYMENT_NOT_CONTINUABLE'));
  shop.button().click();
  await tick();
  expect(checkout.getStatus().state).toBe('action_required');
  expect(shop.button().disabled).toBe(false);
  expect(message()).toBe(notice);
  shop.button().click();
  await tick();
  expect(tx.continuePayment).toHaveBeenCalledTimes(2);
  await checkout.destroy();
});

test('a payment is not continued after the checkout is destroyed in the same turn', async () => {
  const { checkout, tx } = await challenge();
  tx.closeChallenge();
  await tick();
  shop.button().click();
  void checkout.destroy();
  await tick();
  expect(checkout.isDestroyed).toBe(true);
  expect(tx.continuePayment).not.toHaveBeenCalled();
  expect(tx.unmount).toHaveBeenCalledTimes(1);
});

test('a repeated cancellation of the previous window leaves the reopened one alone', async () => {
  const { checkout, tx } = await challenge();
  const opening = deferred();
  tx.continuePayment.mockReturnValueOnce(opening.promise);
  tx.closeChallenge();
  shop.button().click();
  await tick();
  tx.closeChallenge();
  shop.button().click();
  await tick();
  expect(tx.continuePayment).toHaveBeenCalledTimes(1);
  expect(checkout.getStatus().state).toBe('processing');
  expect(shop.button().disabled).toBe(true);
  opening.resolve();
  await tick();
  tx.closeChallenge();
  await tick();
  expect(checkout.getStatus().state).toBe('processing');
  expect(shop.button().disabled).toBe(true);
  await tick(1000);
  tx.closeChallenge();
  await tick();
  expect(checkout.getStatus().state).toBe('action_required');
  expect(shop.button().disabled).toBe(false);
  shop.button().click();
  await tick();
  expect(tx.continuePayment).toHaveBeenCalledTimes(2);
  expect(checkout.getStatus().state).toBe('processing');
  await checkout.destroy();
});

test('a cancellation repeated before the continuation begins is ignored', async () => {
  const { checkout, tx } = await challenge();
  tx.closeChallenge();
  shop.button().click();
  tx.closeChallenge();
  await tick();
  expect(tx.continuePayment).toHaveBeenCalledTimes(1);
  expect(checkout.getStatus().state).toBe('processing');
  expect(shop.button().disabled).toBe(true);
  await checkout.destroy();
});

test('a window that opens after the wait ran out takes the button back', async () => {
  const { checkout, tx } = await challenge();
  const opening = deferred();
  tx.continuePayment.mockReturnValueOnce(opening.promise);
  tx.closeChallenge();
  shop.button().click();
  await tick(30000);
  expect(shop.button().disabled).toBe(false);
  shop.events.length = 0;
  opening.resolve();
  await tick();
  expect(checkout.getStatus().state).toBe('processing');
  expect(shop.button().disabled).toBe(true);
  expect(message()).toBe('');
  expect(shop.observe()).toEqual([['loader', true]]);
  shop.button().click();
  await tick(1000);
  expect(tx.continuePayment).toHaveBeenCalledTimes(1);
  tx.closeChallenge();
  await tick();
  expect(shop.button().disabled).toBe(false);
  await checkout.destroy();
});

test('every loader listener hears the events in order when one of them reopens the challenge', async () => {
  const { checkout, tx } = await challenge();
  const heard: boolean[] = [];
  let reopened = false;
  checkout.on('loader-change', (value: boolean) => {
    if (reopened || value) return;
    reopened = true;
    shop.button().click();
  });
  checkout.on('loader-change', (value: boolean) => heard.push(value));
  tx.closeChallenge();
  await tick();
  expect(heard).toEqual([false, true]);
  expect(tx.continuePayment).toHaveBeenCalledTimes(1);
  await checkout.destroy();
});

test('a continuation that hangs returns the button and is never doubled', async () => {
  const { checkout, tx } = await challenge();
  const opening = deferred();
  tx.continuePayment.mockReturnValueOnce(opening.promise);
  tx.closeChallenge();
  shop.button().click();
  await tick(30000);
  expect(checkout.getStatus().state).toBe('action_required');
  expect(shop.button().disabled).toBe(false);
  shop.button().click();
  await tick();
  expect(tx.continuePayment).toHaveBeenCalledTimes(1);
  expect(checkout.getStatus().state).toBe('processing');
  opening.reject(Error('closed'));
  await tick();
  expect(checkout.getStatus().state).toBe('action_required');
  shop.button().click();
  await tick();
  expect(tx.continuePayment).toHaveBeenCalledTimes(2);
  expect(checkout.getStatus().state).toBe('processing');
  await checkout.destroy();
});

test.each(['status-change', 'loader-change'] as const)(
  'a challenge reopened from a %s listener keeps its loader',
  async event => {
    const { checkout, tx } = await challenge();
    let reopened = false;
    checkout.on(event, (value: unknown) => {
      if (reopened || (value !== 'action_required' && value !== false)) return;
      reopened = true;
      shop.button().click();
    });
    tx.closeChallenge();
    await tick();
    expect(reopened).toBe(true);
    expect(tx.continuePayment).toHaveBeenCalledTimes(1);
    expect(shop.observe()).toEqual([
      ['loader', false],
      ['loader', true],
    ]);
    expect(checkout.getStatus().state).toBe('processing');
    expect(message()).toBe('');
    expect(shop.button().disabled).toBe(true);
    await checkout.destroy();
  }
);

test.each(['succeeded', 'failed', 'cancelled'])(
  'Billing settles a payment left at a closed challenge: %s',
  async outcome => {
    const { checkout, tx } = await challenge();
    tx.closeChallenge();
    await tick();
    const button = shop.button();
    shop.routes.order_status = () => reply(status(outcome));
    await expect(checkout.checkOrderStatus()).resolves.toBe(
      outcome === 'succeeded' ? 'succeeded' : 'failed'
    );
    await tick();
    expect(checkout.getStatus().state).toBe(
      outcome === 'succeeded' ? 'completed' : 'error'
    );
    expect(document.body.textContent).not.toContain(notice);
    expect(button.disabled).toBe(true);
    button.click();
    await tick();
    expect(tx.continuePayment).not.toHaveBeenCalled();
    expect(shop.observe().filter(([label]) => label === 'loader')).toHaveLength(
      1
    );
    await checkout.destroy();
  }
);

test('the host can block the button while the challenge is closed', async () => {
  const { checkout, tx } = await challenge();
  tx.closeChallenge();
  await tick();
  checkout.setDisabled(true);
  expect(shop.button().disabled).toBe(true);
  shop.button().click();
  checkout.setDisabled(false);
  expect(shop.button().disabled).toBe(false);
  expect(holder().disabled).toBe(true);
  expect(tx.continuePayment).not.toHaveBeenCalled();
  await checkout.destroy();
});

test('status checks continue after a challenge reopened past the polling limit', async () => {
  const { checkout, tx } = await challenge();
  tx.closeChallenge();
  await tick(20 * 60 * 1000);
  const spent = shop.matching('order_status').length;
  await tick(60 * 1000);
  expect(shop.matching('order_status')).toHaveLength(spent);
  shop.button().click();
  await tick(60 * 1000);
  expect(shop.matching('order_status').length).toBeGreaterThan(spent + 3);
  expect(shop.events.filter(([label]) => label === 'pending')).toHaveLength(1);
  await checkout.destroy();
});

test('destroying the checkout from the state callback stops the payment form', async () => {
  const { checkout, tx } = await challenge();
  checkout.on('status-change', state => {
    if (state === 'action_required') void checkout.destroy();
  });
  tx.closeChallenge();
  await tick();
  expect(checkout.isDestroyed).toBe(true);
  expect(shop.observe().filter(([label]) => label === 'loader')).toEqual([
    ['loader', false],
  ]);
  expect(tx.unmount).toHaveBeenCalledTimes(1);
});

test('the buyer sees the text given by the host', async () => {
  const { checkout, tx } = await challenge({
    texts: { bankConfirmation: 'Finish with your bank' },
  });
  tx.closeChallenge();
  await tick();
  expect(message()).toBe('Finish with your bank');
  await checkout.destroy();
});
