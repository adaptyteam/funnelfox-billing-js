/**
 * @fileoverview Constants for Funnefox SDK
 */

import {
  type PaymentFlow,
  type CheckoutStyle,
  type HeadlessUniversalCheckoutOptions,
  type ApplePayOptions,
} from '@primer-io/checkout-web';
import { PaymentMethod } from './enums';
import type { BillingApplePayOptions } from './types';

export const SDK_VERSION = '0.9.0-beta.1';

export const DEFAULTS = {
  BASE_URL: 'https://billing.funnelfox.com',
  REGION: 'default',
  SANDBOX: false,
  REQUEST_TIMEOUT: 30000,
  RETRY_ATTEMPTS: 3,
  RETRY_BASE_DELAY: 1000,
  MAX_RETRY_AFTER: 10000,
} as const;

// Share of page loads that send the checkout load-time report.
export const LOAD_REPORT_SAMPLE_RATE = 0.1;

export const CHECKOUT_STATES = {
  INITIALIZING: 'initializing',
  READY: 'ready',
  PROCESSING: 'processing',
  ACTION_REQUIRED: 'action_required',
  UPDATING: 'updating',
  COMPLETED: 'completed',
  ERROR: 'error',
  DESTROYED: 'destroyed',
} as const;

export const EVENTS = {
  SUCCESS: 'success',
  ERROR: 'error',
  STATUS_CHANGE: 'status-change',
  DESTROY: 'destroy',
  INPUT_ERROR: 'input-error',
  LOADER_CHANGE: 'loader-change',
  METHOD_RENDER: 'method-render',
  METHOD_RENDER_ERROR: 'method-render-error',
  START_PURCHASE: 'start-purchase',
  PURCHASE_FAILURE: 'purchase-failure',
  PURCHASE_COMPLETED: 'purchase-completed',
  PURCHASE_CANCELLED: 'purchase-cancelled',
  PURCHASE_PENDING: 'purchase-pending',
  METHODS_AVAILABLE: 'methods-available',
  TAX_CHANGE: 'tax-change',
  TAX_PENDING: 'tax-pending',
} as const;

export const API_ENDPOINTS = {
  CREATE_CLIENT_SESSION: '/v1/checkout/create_client_session',
  UPDATE_CLIENT_SESSION: '/v1/checkout/update_client_session',
  CREATE_PAYMENT: '/v1/checkout/create_payment',
  RESUME_PAYMENT: '/v1/checkout/resume_payment',
  ONE_CLICK: '/v1/checkout/one_click',
  ONE_CLICK_WALLET_SESSION: '/v1/checkout/one_click_wallet_session',
  CREATE_SIMPLE_CLIENT_SESSION: '/v1/checkout/create_simple_client_session',
  RECALCULATE_TAX: '/v1/checkout/recalculate_tax',
  APPROVE_PAYMENT: '/v1/checkout/approve_payment',
  ORDER_STATUS: '/v1/checkout/order_status',
} as const;

export const ORDER_STATUS_POLL_INTERVAL_MS = 2000;
export const ORDER_STATUS_POLL_ATTEMPTS = 15;
export const PENDING_ORDER_POLL_INTERVAL_MS = 10000;
export const PENDING_ORDER_POLL_ATTEMPTS = 90;
// After the buyer closes a bank's page (iDEAL): long enough for a payment finished just before the close to reach
// Billing, short enough that the buyer is not kept waiting to try again.
export const REDIRECT_CLOSED_POLL_ATTEMPTS = 5;
export const REDIRECT_CLOSED_POLL_INTERVAL_MS = 2000;

export const APPROVE_PAYMENT_TIMEOUT_MS = 60000;

// Long enough for the module on a slow connection; past it the buyer gets checkout-web v2.
export const PRIMER_CHECKOUT_LOAD_TIMEOUT_MS = 20000;
// Nothing stands in for checkout-web v2, so a slow connection gets longer before the load is given up and can be retried.
export const PRIMER_LEGACY_LOAD_TIMEOUT_MS = 30000;

export const PRIMER_CHECKOUT_DIR = 'primer-js';
export const PRIMER_CHECKOUT_VERSION = '1.13.2';
// On the CDN every SDK release under a major shares one folder; a folder per Primer version is never overwritten,
// so a page still running the previous index.js keeps loading the Primer Checkout it was built with.
export const PRIMER_CHECKOUT_CDN_DIR = `${PRIMER_CHECKOUT_DIR}-${PRIMER_CHECKOUT_VERSION}`;

export const ERROR_CODES = {
  SDK_ERROR: 'SDK_ERROR',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  API_ERROR: 'API_ERROR',
  PRIMER_ERROR: 'PRIMER_ERROR',
  CHECKOUT_ERROR: 'CHECKOUT_ERROR',
  CONFIGURATION_ERROR: 'CONFIGURATION_ERROR',
  NETWORK_ERROR: 'NETWORK_ERROR',
} as const;

export const PRIMER_DEFAULTS = {
  PAYMENT_HANDLING: 'MANUAL',
  API_VERSION: '2.4',
  PAYPAL_BUTTON_COLOR: 'blue',
  PAYPAL_PAYMENT_FLOW: 'PREFER_VAULT',
} as const;

export const ALLOWED_BUTTON_PAYMENT_METHODS = [
  PaymentMethod.GOOGLE_PAY,
  PaymentMethod.APPLE_PAY,
  PaymentMethod.PAYPAL,
] as const;
export const ALLOWED_CARD_PAYMENT_METHODS = [
  PaymentMethod.PAYMENT_CARD,
] as const;
/** Methods Primer completes on the bank's page (popup, or a redirect where popups are blocked). */
export const ALLOWED_REDIRECT_PAYMENT_METHODS = [
  PaymentMethod.ADYEN_IDEAL,
] as const;
export const ALLOWED_PAYMENT_METHODS = [
  ...ALLOWED_BUTTON_PAYMENT_METHODS,
  ...ALLOWED_REDIRECT_PAYMENT_METHODS,
  ...ALLOWED_CARD_PAYMENT_METHODS,
] as const;

export const inputStyle: CheckoutStyle = {
  input: {
    error: {
      borderColor: 'rgb(227, 47, 65)',
    },
    base: {
      borderWidth: '1px',
      borderStyle: 'solid',
      borderColor: 'rgb(0 0 0 / 10%)',
      height: '36px',
      paddingHorizontal: 10,
      borderRadius: '6px',
    },
  },
};
export const labelStyles = {
  display: 'block',
  fontSize: '16px',
  marginBottom: '5px',
};

export const errorStyles = {
  color: 'red',
  fontSize: '14px',
  marginBottom: '4px',
};

export const cardHolderInputStyles = {
  paddingLeft: inputStyle.input.base.paddingHorizontal + 'px',
  paddingRight: inputStyle.input.base.paddingHorizontal + 'px',
  boxSizing: 'border-box',
  height: '36px',
  width: '100%',
  fontSize: '1rem',
  backgroundColor: 'transparent',
  border: 'none',
  borderRadius: '6px',
  borderColor: 'rgb(0 0 0 / 10%)',
  borderWidth: '1px',
  borderStyle: 'solid',
  boxShadow: 'none',
  transition: 'all 0.3s ease',
};
export const buttonStyles = {
  backgroundColor: 'black',
  color: 'white',
  width: '100%',
  padding: '12px 0',
  border: 'none',
  borderRadius: '16px',
  textAlign: 'center',
  fontSize: '18px',
  boxSizing: 'border-box',
  marginTop: '16px',
};

export const loaderStyles = {
  display: 'inline-block',
  width: '32px',
  height: '32px',
  verticalAlign: 'text-bottom',
  border: ' 4px solid #cecfd3',
  borderRightColor: 'transparent',
  borderRadius: '50%',
};

export const DEFAULT_PAYMENT_METHOD_ORDER = [
  PaymentMethod.APPLE_PAY,
  PaymentMethod.GOOGLE_PAY,
  PaymentMethod.PAYPAL,
  PaymentMethod.ADYEN_IDEAL,
  PaymentMethod.PAYMENT_CARD,
];

export const DEFAULT_BUTTONS_OPTIONS: {
  [PaymentMethod.APPLE_PAY]: BillingApplePayOptions;
  [PaymentMethod.PAYPAL]: HeadlessUniversalCheckoutOptions['paypal'];
  [PaymentMethod.GOOGLE_PAY]: HeadlessUniversalCheckoutOptions['googlePay'];
} = {
  [PaymentMethod.APPLE_PAY]: {
    buttonStyle: 'black',
    buttonType: 'continue',
  },
  [PaymentMethod.PAYPAL]: {
    buttonColor: 'gold',
    buttonShape: 'pill',
    buttonLabel: 'pay',
    buttonSize: 'large',
    buttonHeight: 54,
    paymentFlow: 'PREFER_VAULT' as PaymentFlow,
  },
  [PaymentMethod.GOOGLE_PAY]: {
    buttonColor: 'black',
    buttonSizeMode: 'fill',
    buttonType: 'pay',
  },
};

export const APPLE_PAY_COLLECTING_EMAIL_OPTIONS: Pick<
  ApplePayOptions,
  'billingOptions' | 'shippingOptions'
> = {
  billingOptions: {
    requiredBillingContactFields: ['emailAddress'],
  },
  shippingOptions: {
    requiredShippingContactFields: ['emailAddress'],
  },
};

/**
 * Backend decline codes that mean "the 3DS check failed" (as opposed to "3DS passed, then the
 * issuer declined"). `null`: the codes cannot tell the two apart, so any decline after a
 * challenge is `3ds_failed` (FFB-704 spike: in production both cases share REFER_TO_CARD_ISSUER,
 * DO_NOT_HONOR and AUTHENTICATION_REQUIRED; human decision 10).
 */
export const THREE_DS_AUTH_DECLINE_CODES: string[] | null = null;
