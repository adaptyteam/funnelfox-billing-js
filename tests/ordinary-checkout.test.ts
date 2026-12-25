import {
  Answer,
  Shop,
  card,
  cleanup,
  deferred,
  primer,
  reply,
  selected,
  setup,
  tick,
} from './helpers/yuno';

let shop: Shop;
const root = () => document.querySelector<HTMLElement>('#checkout');
const session = 'create_client_session';
const allMethods = { paymentMethodOrder: undefined };
const cardOnly = { paymentMethodOrder: [card] };

beforeEach(() => {
  shop = setup();
  shop.routes[session] = () => reply(primer);
});
afterEach(cleanup);

function rerenderContainer() {
  const next = document.createElement('section');
  next.id = 'checkout';
  root().replaceWith(next);
  return next;
}

describe('a card-only checkout without a grant', () => {
  test('sends the usual session request', async () => {
    const checkout = await shop.checkout(cardOnly);
    expect(shop.calls[0].body).not.toHaveProperty('yuno_card_v2');
    expect(shop.render).toHaveBeenCalledTimes(1);
    await checkout.destroy();
  });

  test('works against an http Billing origin', async () => {
    const checkout = await shop.checkout({
      ...cardOnly,
      apiConfig: { baseUrl: 'http://billing.test' },
    });
    expect(checkout.isReady()).toBe(true);
    await checkout.destroy();
  });

  test('keeps the Billing error and its request id', async () => {
    shop.routes[session] = () => ({
      ...reply(null, 400),
      json: async () => ({
        status: 'error',
        req_id: 'req-42',
        error: [{ msg: 'Price point not found', type: 'api_exception' }],
      }),
    });
    const pending = shop.checkout(cardOnly).then(
      () => null,
      error => error
    );
    await tick(20000);
    const failure = await pending;
    expect(failure.message).toBe('Price point not found');
    expect(failure.response.req_id).toBe('req-42');
    expect(root().textContent).toContain('req-42');
  });

  test.each(['plan', 'other'])(
    'a second one with price %s starts in the same container while the first loads',
    async priceId => {
      const delayed = deferred<Answer>();
      let isFirst = true;
      shop.routes[session] = () => {
        if (!isFirst) return reply({ ...primer, order_id: 'second' });
        isFirst = false;
        return delayed.promise;
      };
      const first = shop.checkout(cardOnly);
      await tick();
      const second = shop.checkout({ ...cardOnly, priceId });
      await tick();
      delayed.resolve(reply(primer));
      const checkouts = await Promise.all([first, second]);
      expect(checkouts.map(checkout => checkout.isReady())).toContain(true);
      expect(root().querySelector('.ff-skin-default')).not.toBeNull();
      for (const checkout of checkouts) await checkout.destroy();
    }
  );
});

describe.each([
  ['every method', allMethods],
  ['only the card', cardOnly],
])('a checkout with %s', (_name, methods) => {
  test('renders into the container the page re-created while the session loaded', async () => {
    const delayed = deferred<Answer>();
    shop.routes[session] = () => delayed.promise;
    const pending = shop.checkout(methods);
    await tick();
    const container = rerenderContainer();
    delayed.resolve(reply(primer));
    const checkout = await pending;
    expect(checkout.isReady()).toBe(true);
    expect(container.querySelector('.ff-skin-default')).not.toBeNull();
    const view = shop.render.mock.calls[0][2] as unknown as {
      container: Element;
    };
    expect(view.container).toBe(container);
    await checkout.destroy();
  });

  test('renders into a container the page added while the session loaded', async () => {
    const delayed = deferred<Answer>();
    shop.routes[session] = () => delayed.promise;
    root().remove();
    const pending = shop.checkout(methods);
    await tick();
    const container = document.createElement('section');
    container.id = 'checkout';
    document.querySelector('main').append(container);
    delayed.resolve(reply(primer));
    const checkout = await pending;
    expect(container.querySelector('.ff-skin-default')).not.toBeNull();
    await checkout.destroy();
  });

  test('shows a session error in the re-created container', async () => {
    const delayed = deferred<Answer>();
    shop.routes[session] = () => delayed.promise;
    const pending = shop.checkout(methods).then(
      () => null,
      error => error
    );
    await tick();
    const container = rerenderContainer();
    delayed.resolve(reply(null, 400));
    await tick(20000);
    expect(await pending).toBeInstanceOf(Error);
    expect(container.querySelector('.ff-sdk-error-container')).not.toBeNull();
  });
});

test('a re-created container taken by a granted checkout is left alone', async () => {
  const delayed = deferred<Answer>();
  shop.routes[session] = ({ body }) =>
    body.yuno_card_v2 ? reply(selected) : delayed.promise;
  const pending = shop.checkout(allMethods).then(
    () => null,
    error => error
  );
  await tick();
  const container = rerenderContainer();
  const owner = await shop.checkout();
  const form = container.innerHTML;
  delayed.resolve(reply(primer));
  expect(await pending).toBeInstanceOf(Error);
  expect(container.innerHTML).toBe(form);
  expect(owner.isReady()).toBe(true);
  await owner.destroy();
});
