/**
 * @jest-environment jsdom
 */

import { configure, createCheckout } from '../src';
import { CheckoutConfig } from '../src/types';
import PrimerWrapper from '../src/primer-wrapper';

jest.mock('../src/primer-wrapper', () => {
  return jest.fn().mockImplementation(() => ({
    ensurePrimerAvailable: jest.fn(),
    ensurePrimerLoaded: jest.fn().mockResolvedValue(undefined),
    renderCheckout: jest.fn().mockResolvedValue(undefined),
    destroy: jest.fn().mockResolvedValue(undefined),
    disableButtons: jest.fn(),
    validateContainer: jest.fn().mockReturnValue(document.createElement('div')),
  }));
});

jest.mock('../src/skins/default', () => ({
  __esModule: true,
  default: jest.fn(async (checkoutConfig: CheckoutConfig) => {
    const container = document.querySelector(
      checkoutConfig.container
    ) as HTMLElement;
    const element = () => {
      const node = document.createElement('div');
      container.appendChild(node);
      return node;
    };
    return {
      onLoaderChange: jest.fn(),
      onError: jest.fn(),
      onStatusChange: jest.fn(),
      onSuccess: jest.fn(),
      onDestroy: jest.fn(),
      onInputError: jest.fn(),
      onStartPurchase: jest.fn(),
      onPurchaseFailure: jest.fn(),
      onPurchaseCompleted: jest.fn(),
      onMethodsAvailable: jest.fn(),
      getCheckoutOptions: jest.fn().mockReturnValue({
        cardElements: {
          cardNumber: element(),
          expiryDate: element(),
          cvv: element(),
          cardholderName: element(),
          button: document.createElement('button'),
        },
        paymentButtonElements: {
          paypal: element(),
          googlePay: element(),
          applePay: element(),
          ideal: element(),
        },
      }),
    };
  }),
}));

async function setUpCheckout() {
  configure({ baseUrl: 'https://api.example.com', orgId: 'test-org' });
  (global.fetch as jest.Mock).mockResolvedValue({
    ok: true,
    json: () =>
      Promise.resolve({
        status: 'success',
        data: { client_token: 'test-token', order_id: 'order-123' },
      }),
  } as Response);

  const checkout = await createCheckout({
    priceId: 'price-123',
    customer: { externalId: 'user-1', email: 'test@example.com' },
    container: '#test-container',
  });
  const failures = jest.fn();
  const successes = jest.fn();
  checkout.on('purchase-failure', failures);
  checkout.on('success', successes);

  const renderCheckout = (PrimerWrapper as unknown as jest.Mock).mock.results
    .map(result => result.value)
    .find(
      instance => (instance.renderCheckout as jest.Mock).mock.calls.length > 0
    ).renderCheckout as jest.Mock;
  const primerOptions = renderCheckout.mock.calls[0][1];

  return { checkout, failures, successes, primerOptions };
}

function answer(data: Record<string, unknown>) {
  return {
    ok: true,
    json: () => Promise.resolve({ status: 'success', data }),
  } as Response;
}

const idealTap = { paymentMethodType: 'ADYEN_IDEAL' };
const pending = { order_id: 'order-123', checkout_status: 'processing' };

/** The buyer is sent to the bank's page: Billing answers create_payment with the redirect. */
async function sendToBank(
  primerOptions: Awaited<ReturnType<typeof setUpCheckout>>['primerOptions']
) {
  (global.fetch as jest.Mock).mockResolvedValueOnce(
    answer({ order_id: 'order-123', action_required_token: 'redirect-token' })
  );
  primerOptions.onTokenizeShouldStart(idealTap);
  primerOptions.onTokenizeStart();
  const primerHandler = {
    handleFailure: jest.fn(),
    handleSuccess: jest.fn(),
    continueWithNewClientToken: jest.fn(),
  };
  await primerOptions.onTokenizeSuccess({ token: 'pm-token' }, primerHandler);
  expect(primerHandler.continueWithNewClientToken).toHaveBeenCalledWith(
    'redirect-token'
  );
}

const settle = () => new Promise(resolve => setTimeout(resolve, 5000));

describe('iDEAL bank page closed', () => {
  beforeEach(() => {
    (PrimerWrapper as unknown as jest.Mock).mockClear();
  });

  test('an unpaid attempt ends as not completed and the buyer can pay again', async () => {
    const { checkout, failures, successes, primerOptions } =
      await setUpCheckout();
    await sendToBank(primerOptions);
    (global.fetch as jest.Mock).mockResolvedValue(answer(pending));

    primerOptions.onPaymentMethodAction('PAYMENT_METHOD_UNSELECTED');
    expect(checkout.isInState('processing')).toBe(true);
    await settle();

    expect(successes).not.toHaveBeenCalled();
    expect(failures).toHaveBeenCalledTimes(1);
    expect(failures.mock.calls[0][0].message).toBe(
      'The payment was not completed. Please try again.'
    );
    expect(failures.mock.calls[0][0].orderId).toBe('order-123');
    expect(checkout.isInState('ready')).toBe(true);
  }, 10000);

  test('a payment finished just before the close is reported as success', async () => {
    const { checkout, failures, successes, primerOptions } =
      await setUpCheckout();
    await sendToBank(primerOptions);
    (global.fetch as jest.Mock).mockResolvedValue(
      answer({ order_id: 'order-123', checkout_status: 'succeeded' })
    );

    primerOptions.onPaymentMethodAction('PAYMENT_METHOD_UNSELECTED');
    await settle();

    expect(failures).not.toHaveBeenCalled();
    expect(successes).toHaveBeenCalledWith({
      orderId: 'order-123',
      status: 'succeeded',
    });
    expect(checkout.isInState('completed')).toBe(true);
  }, 10000);

  test('coming back through the bank page is not a closed page', async () => {
    const { failures, primerOptions } = await setUpCheckout();
    await sendToBank(primerOptions);
    (global.fetch as jest.Mock).mockResolvedValue(
      answer({ order_id: 'order-123', checkout_status: 'succeeded' })
    );
    await primerOptions.onResumeSuccess(
      { resumeToken: 'resume-token' },
      { handleFailure: jest.fn(), handleSuccess: jest.fn() }
    );
    const calls = (global.fetch as jest.Mock).mock.calls.length;

    primerOptions.onPaymentMethodAction('PAYMENT_METHOD_UNSELECTED');
    await settle();

    expect((global.fetch as jest.Mock).mock.calls.length).toBe(calls);
    expect(failures).not.toHaveBeenCalled();
  }, 10000);
});
