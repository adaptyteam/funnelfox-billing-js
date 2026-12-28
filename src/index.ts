/**
 * @fileoverview Main entry point for @funnelfox/billing
 */
import * as api from './api';
import { mountWalletUpsell } from './wallet-upsell';

export {
  FunnefoxSDKError,
  ValidationError,
  APIError,
  PrimerError,
  PaymentMethodUnavailableError,
  CheckoutError,
  ConfigurationError,
  NetworkError,
} from './errors';

export {
  SDK_VERSION,
  DEFAULTS,
  CHECKOUT_STATES,
  EVENTS,
  ERROR_CODES,
} from './constants';

export {
  configure,
  createCheckout,
  createClientSession,
  getAvailablePaymentMethods,
} from './api';

export { mountWalletUpsell } from './wallet-upsell';

/** See `renderCheckoutTemplatePreview` in `skins/templates/preview`; loaded on demand, like the templates. */
export async function renderCheckoutTemplatePreview(
  ...args: Parameters<
    typeof import('./skins/templates/preview').renderCheckoutTemplatePreview
  >
) {
  const preview = await import('./skins/templates/preview');
  return preview.renderCheckoutTemplatePreview(...args);
}

export const Billing = {
  configure: api.configure,
  createCheckout: api.createCheckout,
  createClientSession: api.createClientSession,
  initMethod: api.initMethod,
  createMethodGroup: api.createMethodGroup,
  silentPurchase: api.silentPurchase,
  mountWalletUpsell,
  getAvailablePaymentMethods: api.getAvailablePaymentMethods,
  renderCheckoutTemplatePreview,
  stripe: {
    createCardForm: api.createStripeCardForm,
    purchaseWallet: api.purchaseStripeWallet,
    getAvailableWallet: api.getAvailableStripeWallet,
    getAvailablePaymentMethods: api.getAvailableStripePaymentMethods,
  },
};

export default Billing;

export { PaymentMethod } from './enums';

declare global {
  interface Window {
    Billing?: typeof Billing;
  }
}

if (typeof window !== 'undefined') {
  window.Billing = Billing;
}

console.debug('Billing SDK inited');
