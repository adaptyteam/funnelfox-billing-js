import { PaymentMethod } from '../src/enums';
import { methodsToRender, renderEachMethod } from '../src/utils/render-methods';

const { PAYMENT_CARD, APPLE_PAY, GOOGLE_PAY, PAYPAL } = PaymentMethod;

describe('methodsToRender', () => {
  test('keeps only the available methods named in the order', () => {
    expect(
      methodsToRender([PAYMENT_CARD, GOOGLE_PAY, PAYPAL], [PAYMENT_CARD])
    ).toEqual([PAYMENT_CARD]);
  });

  test('without an order every available method is mounted', () => {
    expect(methodsToRender([PAYMENT_CARD, GOOGLE_PAY])).toEqual([
      PAYMENT_CARD,
      GOOGLE_PAY,
    ]);
  });

  test('an order naming no available method mounts every available one', () => {
    expect(methodsToRender([PAYMENT_CARD, GOOGLE_PAY], [APPLE_PAY])).toEqual([
      PAYMENT_CARD,
      GOOGLE_PAY,
    ]);
  });
});

describe('renderEachMethod', () => {
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('one failed method leaves the others mounted and does not reject', async () => {
    const mounted: PaymentMethod[] = [];
    await expect(
      renderEachMethod([APPLE_PAY, PAYMENT_CARD, PAYPAL], async method => {
        if (method === APPLE_PAY) {
          throw new Error('Apple Pay is not available on this domain');
        }
        mounted.push(method);
      })
    ).resolves.toBeUndefined();
    expect(mounted).toEqual([PAYMENT_CARD, PAYPAL]);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  test('rejects with the first error when no method could be mounted', async () => {
    const first = new Error('card failed');
    await expect(
      renderEachMethod([PAYMENT_CARD, PAYPAL], async method => {
        throw method === PAYMENT_CARD ? first : new Error('paypal failed');
      })
    ).rejects.toBe(first);
  });

  test('a method without a node to mount into is not a failure', async () => {
    await expect(
      renderEachMethod([PAYMENT_CARD, GOOGLE_PAY], method =>
        method === PAYMENT_CARD ? Promise.resolve() : undefined
      )
    ).resolves.toBeUndefined();
  });
});
