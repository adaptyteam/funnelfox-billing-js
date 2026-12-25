import {
  card,
  cleanup,
  deferred,
  options,
  origin,
  primer,
  reply,
  selected,
  setup,
  Shop,
  tick,
} from './helpers/yuno';

jest.mock('../src/utils/primer-checkout-loader', () => ({
  loadPrimerCheckout: jest.fn(),
}));

let shop: Shop;
const root = () => document.querySelector<HTMLElement>('#checkout');
const methodOptions = {
  orgId: options.orgId,
  priceId: options.priceId,
  externalId: options.customer.externalId,
  email: options.customer.email,
  baseUrl: origin,
};

beforeEach(() => {
  shop = setup({ primerWrappers: true });
});
afterEach(() => {
  Reflect.deleteProperty(window, 'Primer');
  cleanup();
});

test.each(['initMethod', 'createCheckout'])(
  'a detached %s drops its headless callbacks before same-session retry',
  async entry => {
    shop.routes.create_client_session = () =>
      reply({ ...primer, show_email_field: true });
    shop.routes.create_payment = () =>
      reply({ order_id: primer.order_id, checkout_status: 'succeeded' });
    const starting = deferred();
    const render = jest.fn((target: HTMLElement) =>
      target.append(document.createElement('iframe'))
    );
    const field = {
      render,
      addEventListener: jest.fn(),
      setDisabled: jest.fn(),
    };
    const removeHostedInputs = jest.fn();
    const createHeadless = jest.fn(
      async (
        _token: string,
        hooks: {
          onAvailablePaymentMethodsLoad: (methods: { type: string }[]) => void;
          onTokenizeShouldStart: (data: {
            paymentMethodType: string;
          }) => boolean;
          onTokenizeSuccess: (
            data: { token: string },
            handler: unknown
          ) => Promise<void>;
        }
      ) => ({
        start: async () => {
          await starting.promise;
          hooks.onAvailablePaymentMethodsLoad([{ type: card }]);
        },
        createPaymentMethodManager: async () => ({
          createHostedInputs: () => ({
            cardNumberInput: field,
            expiryInput: field,
            cvvInput: field,
          }),
          removeHostedInputs,
          setCardholderName: jest.fn(),
          validate: async () => ({ valid: true, validationErrors: [] }),
          submit: async () => {
            if (hooks.onTokenizeShouldStart({ paymentMethodType: card }))
              await hooks.onTokenizeSuccess(
                { token: 'method' },
                { handleSuccess: jest.fn(), handleFailure: jest.fn() }
              );
          },
        }),
      })
    );
    Object.defineProperty(window, 'Primer', {
      configurable: true,
      value: { createHeadless },
    });
    const mount = (onPaymentStarted: jest.Mock, onSuccess: jest.Mock) =>
      entry === 'initMethod'
        ? shop.Billing.initMethod(card, root(), {
            ...methodOptions,
            onPaymentStarted,
            onPaymentSuccess: onSuccess,
          })
        : shop.checkout({
            paymentMethodOrder: undefined,
            onPaymentStarted,
            onSuccess,
          });
    const stale = jest.fn(),
      start = jest.fn(),
      success = jest.fn();
    const rejected = mount(stale, stale);
    await tick();
    expect(createHeadless).toHaveBeenCalledTimes(1);
    root().replaceWith(root().cloneNode(false));
    starting.resolve();
    await expect(rejected).rejects.toThrow();
    const retry = await mount(start, success);
    expect(root().querySelectorAll('iframe')).toHaveLength(3);
    const email = root().querySelector<HTMLInputElement>('#emailAddressInput');
    email.value = 'edited@example.invalid';
    email.dispatchEvent(new Event('input'));
    if ('submit' in retry) await retry.submit();
    else shop.button().click();
    await tick();
    expect(stale).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledTimes(1);
    expect(success).toHaveBeenCalledTimes(1);
    expect(
      shop.matching('create_payment').map(call => call.body.email_address)
    ).toEqual([email.value]);
    expect(createHeadless).toHaveBeenCalledTimes(2);
    await retry.destroy();
    expect(removeHostedInputs.mock.calls.length * 3).toBe(
      render.mock.calls.length
    );
  }
);

function ready() {
  const checkout = document.querySelector('primer-checkout');
  checkout.dispatchEvent(
    new CustomEvent('primer:ready', {
      detail: { setCardholderName: jest.fn() },
    })
  );
  checkout.dispatchEvent(
    new CustomEvent('primer:methods-update', { detail: [{ type: card }] })
  );
}

test.each(['standalone', 'grouped'])(
  'late %s Primer cleanup cannot restore old fields over a replacement',
  async mode => {
    shop.routes.create_client_session = ({ body }) =>
      reply(
        body.yuno_card_v2
          ? selected
          : { ...primer, show_email_field: true, primer_sdk: 'checkout' }
      );
    const pending =
      mode === 'standalone'
        ? shop.Billing.initMethod(card, root(), methodOptions)
        : shop.Billing.createMethodGroup(methodOptions).initMethod(
            card,
            root()
          );
    await tick();
    ready();
    const old = await pending;
    const name = root().querySelector<HTMLInputElement>('#cardHolderInput');
    const email = root().querySelector<HTMLInputElement>('#emailAddressInput');
    name.value = 'First Buyer';
    email.value = 'first@example.invalid';
    root().replaceChildren();
    const next = await shop.checkout();
    expect(shop.transactions).toHaveLength(1);
    const pay = shop.button();
    await old.destroy();
    expect(name.isConnected).toBe(false);
    expect(email.isConnected).toBe(false);
    expect(shop.button()).toBe(pay);
    await next.destroy();
    expect(root().querySelector('input')).toBeNull();
  }
);
