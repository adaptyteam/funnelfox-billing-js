import type { CheckoutTexts } from './types';

export const DEFAULT_TEXTS: CheckoutTexts = {
  submit: 'Continue',
  payAmount: 'Pay {amount}',
  orPayWithCard: 'or pay with card',
  or: 'or',
  payWithCard: 'Pay with card',
  secure: 'Secure, encrypted payment',
  paymentMethod: 'Payment method',
  methodCard: 'Card',
  success: 'Payment completed successfully',
  cardNumber: 'Card number',
  cardNumberPlaceholder: '1234 1234 1234 1234',
  expiry: 'Expiration date',
  expiryPlaceholder: 'MM/YY',
  expiryAria: 'Expiry date',
  cvv: 'Security code',
  cvvPlaceholder: '123',
  cvvAria: 'CVV',
  cardholderName: 'Cardholder name',
  cardholderNamePlaceholder: 'Full name on card',
  email: 'Email',
  emailPlaceholder: 'Email',
  country: 'Country',
  selectCountry: 'Select country',
  detectedCountry: 'Detected country: {country}',
  countryUnavailable: 'Country unavailable',
  postalCode: 'Zip code',
  postalCodePlaceholder: '12345',
  emailInvalid: 'Please enter a valid email address',
  postalCodeRequired: 'Please enter a postal code',
  cardholderNameRequired: 'Name on card is required',
  bankConfirmation:
    'Your bank has not confirmed the payment yet. Press the button to continue.',
};

export function resolveTexts(texts?: Partial<CheckoutTexts>): CheckoutTexts {
  const resolved = { ...DEFAULT_TEXTS };
  if (!texts) {
    return resolved;
  }
  for (const key of Object.keys(DEFAULT_TEXTS) as (keyof CheckoutTexts)[]) {
    const value = texts[key];
    if (typeof value === 'string' && value.trim() !== '') {
      resolved[key] = value;
    }
  }
  return resolved;
}

export function fillText(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in values ? values[name] : match
  );
}
