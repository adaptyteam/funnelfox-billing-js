/**
 * @jest-environment jsdom
 */

import CardSkin from '../src/skins/card';
import PrimerWrapper from '../src/primer-wrapper';
import type { CheckoutConfig } from '../src/types';

jest.mock('../src/skins/card/template.html', () => ({
  __esModule: true,
  default: jest
    .requireActual('fs')
    .readFileSync(
      jest
        .requireActual('path')
        .join(__dirname, '../src/skins/card/template.html'),
      'utf8'
    ),
}));

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function config(extra: Partial<CheckoutConfig> = {}): CheckoutConfig {
  return {
    priceId: 'price',
    customer: { externalId: 'user' },
    container: '',
    card: { cardholderName: { required: true } },
    ...extra,
  } as CheckoutConfig;
}

async function renderSkin(extra: Partial<CheckoutConfig> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const skin = new CardSkin(container, config(extra), {
    showCountrySelector: true,
    showPostalCode: true,
    validCountries: [
      { code: 'DE', name: 'Germany' },
      { code: 'US', name: 'United States' },
    ],
  } as never);
  await skin.init();
  return container;
}

const label = (container: HTMLElement, id: string) =>
  container.querySelector(`label[for="${id}"]`)?.textContent?.trim();

beforeEach(() => {
  document.body.innerHTML = '';
});

test('without texts the card form keeps its English labels and placeholders', async () => {
  const container = await renderSkin();
  expect(label(container, 'cardNumberInput')).toBe('Card number');
  expect(label(container, 'postalCodeInput')).toBe('Zip code');
  expect(
    container.querySelector('#cardHolderInput')?.getAttribute('placeholder')
  ).toBe('Full name on card');
  const options = [
    ...container.querySelectorAll<HTMLOptionElement>(
      '#countrySelectorInput option'
    ),
  ].map(o => o.textContent);
  expect(options).toEqual(['Select country', 'Germany', 'United States']);
});

test('texts replace the labels, placeholders and the country prompt', async () => {
  const container = await renderSkin({
    texts: {
      cardNumber: 'Kartennummer',
      postalCode: 'PLZ',
      cardholderNamePlaceholder: 'Name auf der Karte',
      selectCountry: 'Land wählen',
    },
  });
  expect(label(container, 'cardNumberInput')).toBe('Kartennummer');
  expect(label(container, 'postalCodeInput')).toBe('PLZ');
  expect(label(container, 'expiryInput')).toBe('Expiration date');
  expect(
    container.querySelector('#cardHolderInput')?.getAttribute('placeholder')
  ).toBe('Name auf der Karte');
  expect(
    container.querySelector('#countrySelectorInput option')?.textContent
  ).toBe('Land wählen');
});

test('locale names the countries in that language', async () => {
  const container = await renderSkin({ locale: 'de' });
  const names = [
    ...container.querySelectorAll<HTMLOptionElement>(
      '#countrySelectorInput option'
    ),
  ].map(o => o.textContent);
  expect(names).toEqual([
    'Select country',
    'Deutschland',
    'Vereinigte Staaten',
  ]);
});

test('a locale Intl rejects keeps the backend country names', async () => {
  const container = await renderSkin({ locale: 'xx-invalid-locale!' });
  const names = [
    ...container.querySelectorAll<HTMLOptionElement>(
      '#countrySelectorInput option'
    ),
  ].map(o => o.textContent);
  expect(names).toEqual(['Select country', 'Germany', 'United States']);
});

test('the card form validation messages and hosted input labels come from texts', async () => {
  const hostedInput = () => ({
    render: jest.fn().mockResolvedValue(undefined),
    addEventListener: jest.fn(),
  });
  const inputs = {
    cardNumberInput: hostedInput(),
    expiryInput: hostedInput(),
    cvvInput: hostedInput(),
  };
  const pmManager = {
    createHostedInputs: () => inputs,
    validate: jest
      .fn()
      .mockResolvedValue({ valid: true, validationErrors: [] }),
    submit: jest.fn(),
    setCardholderName: jest.fn(),
    removeHostedInputs: jest.fn(),
  };
  const wrapper = new PrimerWrapper();
  (wrapper as unknown as { currentHeadless: unknown }).currentHeadless =
    Promise.resolve({
      createPaymentMethodManager: jest.fn().mockResolvedValue(pmManager),
    });
  const element = () => document.createElement('div');
  const postalCode = document.createElement('input');
  const button = document.createElement('button');
  const onInputChange = jest.fn();
  const rendering = wrapper.initMethod('PAYMENT_CARD' as never, element(), {
    cardElements: {
      cardNumber: element(),
      expiryDate: element(),
      cvv: element(),
      postalCode,
      button,
    } as never,
    onSubmit: jest.fn(),
    onInputChange,
    onMethodRender: jest.fn(),
    onMethodRenderError: jest.fn(),
    isPostalCodeRequired: () => true,
    texts: {
      ...jest.requireActual('../src/texts').DEFAULT_TEXTS,
      cardNumber: 'Kartennummer',
      cardNumberPlaceholder: '0000 0000 0000 0000',
      postalCodeRequired: 'PLZ fehlt',
    },
  });
  await rendering.catch(error => {
    throw error.primerError ?? error;
  });

  expect(inputs.cardNumberInput.render).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      ariaLabel: 'Kartennummer',
      placeholder: '0000 0000 0000 0000',
    })
  );
  button.click();
  await flush();
  expect(onInputChange).toHaveBeenCalledWith('postalCode', 'PLZ fehlt');
  expect(pmManager.submit).not.toHaveBeenCalled();
});
