import type { CreateClientSessionResponse, CheckoutConfig } from '../types';
import { PaymentMethod } from '../enums';
import { loadScript } from '../utils/script-loader';
import { withTimeout } from '../utils/helpers';
import { opaque, type Pair } from './payment';

const script = 'https://sdk-web.y.uno/v2.13.0/main.js';
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
export type Descriptor = {
  public_key: string;
  checkout_session: string;
  country_code: string;
  attempt_id: string;
  checkout_proof: string;
};

export function eligible(config: CheckoutConfig, region: string) {
  return (
    config.paymentMethodOrder?.length === 1 &&
    config.paymentMethodOrder[0] === PaymentMethod.PAYMENT_CARD &&
    (!region || region === 'default') &&
    (!config.locale || config.locale === 'en') &&
    (!config.template || config.template === 'classic') &&
    !config.cardSelectors &&
    !config.paymentButtonSelectors &&
    !config.enableTax &&
    !config.sessionScope &&
    !Object.keys(config.clientMetadata || {}).some(key =>
      key.startsWith('ff_one_click_fallback_')
    ) &&
    typeof AbortController === 'function' &&
    typeof TextEncoder === 'function' &&
    typeof globalThis !== 'undefined' &&
    typeof globalThis.crypto?.subtle?.digest === 'function'
  );
}

export class InvalidOrigin extends Error {
  constructor() {
    super('Invalid Billing origin');
  }
}

export class InvalidGrant extends Error {
  constructor() {
    super('Card checkout unavailable');
  }
}

export function validCheckoutSecret(value: unknown): value is string {
  return (
    typeof value === 'string' && /^[\w-]{42}[AEIMQUYcgkosw048]$/.test(value)
  );
}

export function supportsNegotiation(baseUrl: string, orgId: string) {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new InvalidOrigin();
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    baseUrl.includes('#') ||
    baseUrl.includes('?') ||
    !/^[-_a-zA-Z0-9]+$/.test(orgId)
  )
    throw new InvalidOrigin();
  return url.pathname === '/';
}

// This card flow prices tax once, before mounting. Editing an address or
// changing the amount would require an entirely new hosted session.
function validFixedTax(data: CreateClientSessionResponse['data']): boolean {
  const {
    tax_behavior: behavior,
    tax_amount: added,
    tax_inclusive_amount: included,
    amount_total: total,
  } = data;
  if (behavior == null) return added == null && included == null;
  if (total == null || total !== data.amount) return false;
  if (behavior === 'exclusive')
    return (
      included == null &&
      Number.isSafeInteger(added) &&
      added >= 0 &&
      added < total
    );
  return (
    behavior === 'inclusive' &&
    added === 0 &&
    Number.isSafeInteger(included) &&
    included >= 0 &&
    included <= total
  );
}

export function descriptor(
  response: CreateClientSessionResponse,
  config: CheckoutConfig
): Descriptor {
  const data = response.data as CreateClientSessionResponse['data'] & {
    yuno: Descriptor;
    apple_pay_recurring_payment_request?: unknown;
    adyen_client_key?: unknown;
    adyen_payment_methods?: unknown;
    adyen_google_pay_merchant_id?: unknown;
    is_link_enabled?: boolean;
    stripe_link_enabled?: boolean;
  };
  const y = data.yuno;
  if (
    response.status !== 'success' ||
    !y ||
    Object.keys(y).some(
      key =>
        ![
          'checkout_session',
          'attempt_id',
          'country_code',
          'public_key',
          'checkout_proof',
        ].includes(key)
    ) ||
    !opaque(y.checkout_session) ||
    !opaque(y.public_key) ||
    !/^sandbox_\S+$/.test(y.public_key) ||
    !opaque(y.country_code) ||
    !/^[A-Z]{2}$/.test(y.country_code) ||
    !opaque(y.attempt_id) ||
    !uuid.test(y.attempt_id) ||
    !validCheckoutSecret(y.checkout_proof) ||
    !opaque(data.order_id) ||
    !uuid.test(data.order_id) ||
    data.client_token !== '' ||
    data.is_livemode !== false ||
    data.tax_enabled !== false ||
    !validFixedTax(data) ||
    !Number.isSafeInteger(data.amount) ||
    data.amount <= 0 ||
    !opaque(data.currency) ||
    !/^[A-Z]{3}$/.test(data.currency) ||
    (data.amount_total != null && data.amount_total !== data.amount) ||
    data.primer_sdk ||
    data.stripe_public_key ||
    data.stripe_intent ||
    data.is_link_enabled ||
    data.stripe_link_enabled ||
    data.adyen_client_key != null ||
    data.adyen_payment_methods != null ||
    data.adyen_google_pay_merchant_id != null ||
    data.airwallex_risk_enabled ||
    data.collect_apple_pay_email ||
    data.apple_pay_recurring_payment_request != null ||
    data.show_country_selector_field ||
    data.show_postal_code_field ||
    Object.values(data.country_field_overrides ?? {}).some(
      value => value?.show_postal_code
    ) ||
    config.card?.cardholderName?.required === false ||
    (data.show_email_field && config.card?.emailAddress?.visible === false)
  )
    throw new Error('Invalid card session');
  return y;
}

export type Field = 'pan' | 'expiration' | 'cvv';
type Fields = {
  create(config: {
    name: Field;
    options: {
      label: string;
      placeholder: string;
      onChange: (event: { isDirty: boolean; error: boolean }) => void;
    };
  }): { mount(selector: string): void | Promise<void> };
};
export type Transaction = {
  secureFields(): Promise<Fields>;
  start(options: {
    paymentMethod: { type: 'CARD'; data: { card: { holderName: string } } };
  }): Promise<void>;
  continuePayment(): Promise<void>;
  unmount(): Promise<void>;
};
type Client = {
  transaction(options: {
    checkoutSession: string;
    countryCode: string;
    language: string;
    showStatusScreen: false;
    onStatus(event: {
      status: string;
      substatus?: string | null;
      message?: { code: string } | null;
    }): void;
    createPayment(token: Pair): Promise<void>;
  }): Transaction;
};
type SDK = { initialize(key: string): Promise<Client> };
const sdk = () => (window as Window & { SdkPayments?: SDK }).SdkPayments;
let page: { key: string; client: Promise<Client> };
let occupied = false;

async function initialize(key: string): Promise<Client> {
  const ready = 'sdk-payments-ready';
  let notify: () => void;
  const available = new Promise<void>(resolve => {
    notify = resolve;
  });
  window.addEventListener(ready, notify);
  let expired = false;
  const load = async () => {
    if (!sdk()) {
      try {
        await loadScript({
          src: script,
          appendTo: 'head',
          removeOnError: true,
        });
      } catch (error) {
        if (!expired && !sdk() && page?.key === key) page = undefined;
        throw error;
      }
      if (!sdk()) await available;
    }
    if (expired) throw new Error('Card SDK unavailable');
    const client = await sdk().initialize(key);
    if (typeof client?.transaction !== 'function')
      throw new Error('Unsupported card SDK');
    return client;
  };
  try {
    return await withTimeout(load(), 30000, 'Card SDK unavailable');
  } finally {
    expired = true;
    window.removeEventListener(ready, notify);
  }
}

export function acquire(key: string) {
  const existing = Array.from(document.scripts).filter(el =>
    el.src.startsWith('https://sdk-web.y.uno/')
  );
  if (
    occupied ||
    existing.some(node => node.src !== script) ||
    existing.length > 1 ||
    (sdk() && !existing.length) ||
    (page && page.key !== key)
  )
    throw new Error('Card SDK conflict');
  occupied = true;
  let released = false;
  page ??= { key, client: initialize(key) };
  return {
    client: page.client,
    release: () => {
      if (!released) occupied = false;
      released = true;
    },
  };
}
