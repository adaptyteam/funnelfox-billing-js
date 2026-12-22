import { getStripe } from '../src/stripe/stripe-loader';
import { mountStripeCardForm } from '../src/stripe/stripe-card-form';

jest.mock('../src/stripe/stripe-loader');

function mockStripe() {
  const elements = jest.fn(() => ({
    create: () => ({
      mount: jest.fn(),
      on: jest.fn(),
      once: (event: string, done: () => void) => {
        if (event === 'ready') done();
      },
    }),
    update: jest.fn(),
  }));
  (getStripe as jest.Mock).mockResolvedValue({ elements });
  return elements;
}

// The part of Billing's create_client_session answer the card form reads, under Billing's own field names.
const session = (link?: boolean) => ({
  status: 'success',
  data: {
    order_id: 'order-1',
    stripe_public_key: 'pk_test_1',
    amount: 100,
    currency: 'usd',
    country: 'US',
    ...(link === undefined ? {} : { stripe_link_enabled: link }),
  },
});

describe('Stripe card form: Link', () => {
  it.each([
    [true, ['card', 'link']],
    [false, ['card']],
    [undefined, ['card']],
  ])(
    'stripe_link_enabled=%s from Billing asks Stripe for %j',
    async (link, methods) => {
      const elements = mockStripe();

      await mountStripeCardForm(
        document.createElement('div'),
        session(link) as never,
        { priceId: 'price', externalId: 'user', apiClient: {} } as never
      );

      expect(elements).toHaveBeenCalledWith(
        expect.objectContaining({ paymentMethodTypes: methods })
      );
    }
  );
});
