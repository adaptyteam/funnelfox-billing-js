const stripeScript = () =>
  document.querySelector('script[src^="https://js.stripe.com"]');

const flushMicrotasks = () => new Promise(resolve => setTimeout(resolve, 0));

describe('Stripe.js loading', () => {
  beforeEach(() => {
    jest.resetModules();
    stripeScript()?.remove();
  });

  it('is not requested when the SDK is imported', async () => {
    await import('../src/index');
    await flushMicrotasks();

    expect(stripeScript()).toBeNull();
  });

  it('is requested once a Stripe key is used', async () => {
    const { getStripe } = await import('../src/stripe/stripe-loader');

    void getStripe('pk_test_lazy');
    await flushMicrotasks();

    expect(stripeScript()).not.toBeNull();
  });
});
