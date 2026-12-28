/**
 * @jest-environment jsdom
 */

import {
  DEFAULT_CARD_BRANDS,
  mountCardBrandIcons,
  resolveCardBrandIcons,
  toCardBrand,
} from '../src/card-brand-icons';
import PrimerWrapper from '../src/primer-wrapper';
import { methodCheckoutConfig } from '../src/method-config';
import { DEFAULT_TEXTS } from '../src/texts';

const shownBrands = (container: HTMLElement) =>
  [
    ...container.querySelectorAll<SVGElement>(
      '.ff-card-brands:not([hidden]) svg'
    ),
  ].map(icon => icon.getAttribute('aria-label'));

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('resolveCardBrandIcons', () => {
  test('is off when neither the option nor the session sets it', () => {
    expect(resolveCardBrandIcons(undefined, undefined)).toBe(false);
  });

  test('follows the session flag when the option is not set', () => {
    expect(resolveCardBrandIcons(undefined, true)).toBe(true);
    expect(resolveCardBrandIcons(undefined, false)).toBe(false);
  });

  test('the option wins over the session flag', () => {
    expect(resolveCardBrandIcons(false, true)).toBe(false);
    expect(resolveCardBrandIcons(true, false)).toBe(true);
    expect(resolveCardBrandIcons(true, undefined)).toBe(true);
  });
});

test('initMethod passes cardBrandIcons on to the checkout config', () => {
  const config = methodCheckoutConfig({
    orgId: 'org',
    priceId: 'price',
    externalId: 'user',
    cardBrandIcons: true,
  });
  expect(config.cardBrandIcons).toBe(true);
});

test('Primer network names map to the brands we draw', () => {
  expect(toCardBrand('VISA')).toBe('VISA');
  expect(toCardBrand('american-express')).toBe('AMEX');
  expect(toCardBrand('DINERS_CLUB')).toBe('DINERS_CLUB');
  expect(toCardBrand('ELO')).toBeNull();
  expect(toCardBrand(null)).toBeNull();
});

describe('mountCardBrandIcons', () => {
  test('shows the accepted brands while no network is known, then only the detected one', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const icons = mountCardBrandIcons(container);

    expect(icons.state).toBe('row');
    expect(shownBrands(container)).toEqual([
      'Visa',
      'Mastercard',
      'American Express',
      'Discover',
    ]);
    expect(DEFAULT_CARD_BRANDS).toHaveLength(4);

    icons.setNetwork('MASTERCARD');
    expect(icons.state).toBe('brand');
    expect(shownBrands(container)).toEqual(['Mastercard']);

    icons.setNetwork('ELO');
    expect(icons.state).toBe('none');
    expect(shownBrands(container)).toEqual([]);

    icons.setNetwork(null);
    expect(icons.state).toBe('row');
    expect(shownBrands(container)).toHaveLength(4);
  });

  test('with a native detected icon the overlay only covers the empty field', () => {
    const container = document.createElement('div');
    const icons = mountCardBrandIcons(container, { nativeDetectedIcon: true });
    expect(container.getAttribute('data-ff-card-brands')).toBe('row');

    icons.setNetwork('VISA');
    expect(icons.state).toBe('none');
    expect(container.getAttribute('data-ff-card-brands')).toBe('none');
    expect(shownBrands(container)).toEqual([]);
  });

  test('the overlay lets clicks through and is removed on destroy', () => {
    const container = document.createElement('div');
    const icons = mountCardBrandIcons(container);
    const css = document.getElementById('ff-card-brands-style')?.textContent;
    expect(css).toMatch(/\.ff-card-brands \{[^}]*pointer-events: none/);
    expect(
      container.querySelector('.ff-card-brands')?.getAttribute('aria-hidden')
    ).toBe('true');

    icons.destroy();
    expect(container.querySelector('.ff-card-brands')).toBeNull();
    expect(container.classList.contains('ff-card-brands-host')).toBe(false);
    expect(container.hasAttribute('data-ff-card-brands')).toBe(false);
  });
});

describe('checkout-web v2 card form', () => {
  async function renderCard(cardBrandIcons?: boolean) {
    const hostedInput = () => ({
      render: jest.fn().mockResolvedValue(undefined),
      addEventListener: jest.fn(),
      setDisabled: jest.fn(),
    });
    const pmManager = {
      createHostedInputs: () => ({
        cardNumberInput: hostedInput(),
        expiryInput: hostedInput(),
        cvvInput: hostedInput(),
      }),
      validate: jest.fn(),
      submit: jest.fn(),
      setCardholderName: jest.fn(),
      removeHostedInputs: jest.fn(),
    };
    const createPaymentMethodManager = jest.fn().mockResolvedValue(pmManager);
    const wrapper = new PrimerWrapper();
    (wrapper as unknown as { currentHeadless: unknown }).currentHeadless =
      Promise.resolve({ createPaymentMethodManager });
    const cardNumber = document.createElement('div');
    document.body.appendChild(cardNumber);
    const method = await wrapper.initMethod(
      'PAYMENT_CARD' as never,
      document.createElement('div'),
      {
        cardElements: {
          cardNumber,
          expiryDate: document.createElement('div'),
          cvv: document.createElement('div'),
          button: document.createElement('button'),
        } as never,
        onSubmit: jest.fn(),
        onInputChange: jest.fn(),
        onMethodRender: jest.fn(),
        onMethodRenderError: jest.fn(),
        texts: DEFAULT_TEXTS,
        cardBrandIcons,
      }
    );
    const { onCardNetworksChange } = createPaymentMethodManager.mock
      .calls[0][1] as {
      onCardNetworksChange: (event: unknown) => void;
    };
    const detect = (networks: string[]) =>
      onCardNetworksChange({
        detectedCardNetworks: {
          items: networks.map(network => ({
            network,
            displayName: network,
            allowed: true,
          })),
          preferred: networks.length
            ? { network: networks[0], displayName: networks[0], allowed: true }
            : undefined,
        },
        source: 'LOCAL',
      });
    return { cardNumber, method, detect };
  }

  test('the empty field shows the brand row, a detected network only its brand', async () => {
    const { cardNumber, detect } = await renderCard(true);
    expect(shownBrands(cardNumber)).toEqual([
      'Visa',
      'Mastercard',
      'American Express',
      'Discover',
    ]);

    detect(['VISA']);
    expect(shownBrands(cardNumber)).toEqual(['Visa']);

    detect(['AMEX']);
    expect(shownBrands(cardNumber)).toEqual(['American Express']);

    detect([]);
    expect(shownBrands(cardNumber)).toHaveLength(4);
  });

  test('without the flag no icons are added', async () => {
    const { cardNumber, detect } = await renderCard(false);
    detect(['VISA']);
    expect(cardNumber.querySelector('.ff-card-brands')).toBeNull();
  });

  test('destroying the card form removes the icons', async () => {
    const { cardNumber, method } = await renderCard(true);
    method.destroy();
    expect(cardNumber.querySelector('.ff-card-brands')).toBeNull();
  });
});
