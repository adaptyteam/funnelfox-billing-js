import { DEFAULT_TEXTS, fillText, resolveTexts } from '../src/texts';
import { methodCheckoutConfig } from '../src/method-config';

describe('resolveTexts', () => {
  test('without texts every string is the English default', () => {
    expect(resolveTexts()).toEqual(DEFAULT_TEXTS);
    expect(DEFAULT_TEXTS.submit).toBe('Continue');
    expect(DEFAULT_TEXTS.payAmount).toBe('Pay {amount}');
    expect(DEFAULT_TEXTS.cardNumber).toBe('Card number');
    expect(DEFAULT_TEXTS.postalCodeRequired).toBe('Please enter a postal code');
  });

  test('a partial set keeps the defaults for the rest', () => {
    const texts = resolveTexts({ submit: 'Weiter' });
    expect(texts.submit).toBe('Weiter');
    expect(texts.cardNumber).toBe('Card number');
  });

  test('an empty or non-string value falls back to the default', () => {
    const texts = resolveTexts({
      submit: '',
      secure: 42 as unknown as string,
    });
    expect(texts.submit).toBe('Continue');
    expect(texts.secure).toBe('Secure, encrypted payment');
  });
});

test('fillText puts values into their placeholders', () => {
  expect(fillText('Pay {amount}', { amount: '9,99 €' })).toBe('Pay 9,99 €');
  expect(fillText('Detected country: {country}', { country: 'DE' })).toBe(
    'Detected country: DE'
  );
});

test('initMethod options carry texts and locale into the checkout config', () => {
  const texts = { cardNumber: 'Kartennummer' };
  const config = methodCheckoutConfig({
    orgId: 'org',
    priceId: 'price',
    externalId: 'user',
    texts,
    locale: 'de',
  });
  expect(config.texts).toEqual(texts);
  expect(config.locale).toBe('de');
});

describe('checkout.setTexts', () => {
  test('merges the new texts over the current ones and hands them to the skin', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const CheckoutInstance = require('../src/checkout').default;
    const checkout = new CheckoutInstance({
      orgId: 'org',
      checkoutConfig: { customer: {}, texts: { orPayWithCard: 'oder' } },
    });
    const onTextsChange = jest.fn();
    checkout.onTextsChange = onTextsChange;
    checkout.setTexts({ submit: 'Pay €9.99' });
    expect(onTextsChange).toHaveBeenCalledWith(
      expect.objectContaining({
        submit: 'Pay €9.99',
        orPayWithCard: 'oder',
        payAmount: 'Pay {amount}',
      })
    );
  });
});
