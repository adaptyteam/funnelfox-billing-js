import { createHash, randomUUID, webcrypto } from 'crypto';
import { TextEncoder } from 'util';
import type { CreateCheckoutOptions } from '../../src/types';
import { PaymentMethod } from '../../src/enums';

export const card = PaymentMethod.PAYMENT_CARD;
export const origin = 'https://billing.test';
export const script = 'https://sdk-web.y.uno/v2.13.0/main.js';
export const order = '996d47a2-06c8-4613-b78d-5e0e019492a9';
export const attempt = '98ce0801-cdbd-462b-b141-d74c3914feb5';
export const proof = createHash('sha256')
  .update('synthetic-checkout')
  .digest()
  .toString('base64url');
export const defaultGrant = createHash('sha256')
  .update('synthetic-grant')
  .digest()
  .toString('base64url');
export const token = {
  token: 'Q9mTvF-card-W7kP4h',
  checkout_session: 'R8xKdN-rotated-E5dQ8g',
};
export const descriptor = {
  public_key: 'sandbox_fixture_public',
  checkout_session: 'P7kRjB-initial-F6mW3v',
  country_code: 'DE',
  attempt_id: attempt,
  checkout_proof: proof,
};
export const primer = { order_id: order, client_token: 'fixture-primer' };
export const selected = {
  order_id: order,
  client_token: '',
  is_livemode: false,
  tax_enabled: false,
  amount: 1250,
  currency: 'EUR',
  yuno: descriptor,
};
export const options: CreateCheckoutOptions = {
  orgId: 'fixture',
  apiConfig: { baseUrl: origin },
  container: '#checkout',
  customer: {
    externalId: 'buyer',
    email: 'buyer@example.invalid',
    countryCode: 'DE',
  },
  priceId: 'plan',
  paymentMethodOrder: [card],
  locale: 'en',
  template: 'classic',
};
export const stripeOptions = {
  orgId: options.orgId,
  apiConfig: options.apiConfig,
  priceId: options.priceId,
  externalId: options.customer.externalId,
  email: options.customer.email,
};
const nativeDigests = new Set<Promise<ArrayBuffer>>();
function digest(...args: Parameters<typeof webcrypto.subtle.digest>) {
  const operation = webcrypto.subtle.digest(...args);
  nativeDigests.add(operation);
  const done = () => nativeDigests.delete(operation);
  operation.then(done, done);
  return operation;
}
export async function tick(ms = 0) {
  await jest.advanceTimersByTimeAsync(0);
  await Promise.allSettled(nativeDigests);
  await jest.advanceTimersByTimeAsync(ms);
}
export function deferred<T = void>() {
  let resolve: (value: T) => void;
  let reject: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
export function reply(data: unknown, status = 200, after?: number) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) =>
        name === 'Retry-After' && after ? String(after) : null,
    },
    json: async () => ({ status: status >= 400 ? 'error' : 'success', data }),
  };
}
export type Answer = ReturnType<typeof reply>;
export function submission(pair = token) {
  return createHash('sha256')
    .update(pair.checkout_session)
    .update('\0')
    .update(pair.token)
    .digest('hex');
}
export const binding = {
  order_id: order,
  yuno_attempt_id: attempt,
  yuno_checkout_proof: proof,
  yuno_submission_hash: submission(),
};
export function status(
  checkout_status = 'processing',
  yuno_creation = 'created'
) {
  return {
    order_id: order,
    yuno_attempt_id: attempt,
    yuno_submission_hash: submission(),
    checkout_status,
    yuno_creation,
  };
}

type Controllers = {
  createPayment(pair: typeof token): Promise<void>;
  onStatus(event: {
    status: string;
    substatus?: string | null;
    message?: { code: string } | null;
    errorMessage?: string;
  }): void;
};
function transaction(controllers: Controllers) {
  const fields = new Map<
    string,
    { mount: jest.Mock; options: Record<string, unknown> }
  >();
  const create = jest.fn(
    ({
      name,
      options: config,
    }: {
      name: string;
      options: Record<string, unknown>;
    }) => {
      const field = {
        options: config,
        mount: jest.fn((selector: string) => {
          const targets = document.querySelectorAll(selector);
          if (targets.length !== 1)
            throw Error('Non-unique secure field target');
          const frame = document.createElement('iframe');
          frame.title = name;
          targets[0].append(frame);
        }),
      };
      fields.set(name, field);
      return field;
    }
  );
  const challenge = jest.fn();
  const rejections: unknown[] = [];
  const deliver = (pair = token) =>
    controllers.createPayment(pair).then(
      () => {
        challenge();
        return 'continued';
      },
      reason => {
        rejections.push(reason);
        return 'rejected';
      }
    );
  return {
    controllers,
    rejections,
    fields,
    create,
    deliver,
    challenge,
    signal: (value: string) =>
      controllers.onStatus(
        ['FORM_INVALID', 'COLLECT_FAILED'].includes(value)
          ? {
              status: 'INTERNAL_ERROR',
              substatus: null,
              message: { code: value },
            }
          : { status: value, errorMessage: token.token }
      ),
    closeChallenge: () =>
      controllers.onStatus({
        status: 'PENDING',
        substatus: 'USER_CANCEL',
        message: null,
      }),
    secureFields: jest.fn(async () => ({ create })),
    start: jest.fn(async () => {}),
    continuePayment: jest.fn(async () => {}),
    unmount: jest.fn(async () => {}),
  };
}
export type Transaction = ReturnType<typeof transaction>;
export type Call = {
  path: string;
  body: Record<string, string>;
  url: string;
  init: RequestInit;
};
export type Route = (call: Call) => Answer | Promise<Answer>;

export function checkPrivate(secrets: string[], ...values: unknown[]) {
  const seen = new WeakSet<object>();
  const markers = secrets.flatMap(secret => [
    secret.slice(0, 6),
    secret.slice(-6),
    ...['***', '...'].map(mask => secret.slice(0, 2) + mask + secret.slice(-2)),
  ]);
  function inspect(value: unknown) {
    if (typeof value === 'string') {
      if (markers.some(marker => value.includes(marker)))
        throw Error('Private checkout data disclosed');
      return;
    }
    if (
      !value ||
      typeof value !== 'object' ||
      value instanceof Node ||
      seen.has(value)
    )
      return;
    seen.add(value);
    if (value instanceof Map || value instanceof Set) inspect([...value]);
    for (
      let owner = value;
      owner && owner !== Object.prototype;
      owner = Object.getPrototypeOf(owner)
    ) {
      for (const key of Reflect.ownKeys(owner)) {
        const property = Object.getOwnPropertyDescriptor(owner, key);
        if (owner !== value && !property.get) continue;
        inspect(String(key));
        inspect(Reflect.get(value, key));
      }
    }
  }
  inspect(values);
}

type Destination = {
  url: string;
  method: string;
  headers: [string, string][];
  body: string;
};

function snapshotBody(body: BodyInit | undefined) {
  if (body == null) return '';
  if (typeof body === 'string' || body instanceof URLSearchParams)
    return String(body);
  if (ArrayBuffer.isView(body))
    return Buffer.from(
      body.buffer,
      body.byteOffset,
      body.byteLength
    ).toString();
  if (body instanceof ArrayBuffer) return Buffer.from(body).toString();
  if (
    body instanceof FormData &&
    [...body.values()].every(value => typeof value === 'string')
  )
    return JSON.stringify([...body.entries()]);
  return null;
}

function publicBody(
  { url, method, body }: Destination,
  expected: typeof binding,
  pair: typeof token,
  grants: string[]
) {
  if (body === null) throw Error('Uninspected checkout body');
  const root = origin + '/fixture/v1/checkout/';
  if (
    grants.length &&
    method === 'POST' &&
    url === root + 'create_client_session'
  ) {
    const fields = JSON.parse(body);
    if (
      fields?.yuno_card_v2 === true &&
      grants.includes(fields.yuno_checkout_grant) &&
      JSON.stringify(fields) === body
    ) {
      delete fields.yuno_checkout_grant;
      return fields;
    }
  }
  const payment = url === root + 'create_payment';
  if (method !== 'POST' || (!payment && url !== root + 'order_status'))
    return body;
  let fields: Record<string, unknown>;
  try {
    fields = JSON.parse(body);
  } catch {
    return body;
  }
  if (!fields || typeof fields !== 'object') return body;
  const permitted = payment
    ? {
        ...expected,
        yuno_checkout_session: pair.checkout_session,
        yuno_payment_method_token: pair.token,
      }
    : expected;
  if (Object.entries(permitted).some(([name, value]) => fields[name] !== value))
    return body;
  for (const name of Object.keys(permitted)) delete fields[name];
  if (payment) {
    const { email_address, idempotency_key, ...extra } = fields;
    if (!Object.keys(extra).length) return [email_address, idempotency_key];
  }
  return Object.keys(fields).length ? body : '';
}

export function setup({ primerWrappers = false } = {}) {
  jest.resetModules();
  jest
    .requireActual<
      typeof import('../../src/utils/load-report')
    >('../../src/utils/load-report')
    .resetLoadReportSampling(true);
  jest.useFakeTimers();
  document.body.innerHTML =
    '<main><section id="checkout"></section></main><aside id="other"></aside>';
  Object.defineProperty(window, 'crypto', {
    configurable: true,
    value: {
      randomUUID,
      subtle: {
        digest: jest.fn(digest),
      },
    },
  });
  Object.defineProperty(window, 'TextEncoder', {
    configurable: true,
    value: TextEncoder,
  });
  const events: unknown[][] = [];
  const log =
    (label: string) =>
    (...args: unknown[]) => {
      events.push([label, ...args]);
    };
  const calls: Call[] = [];
  const matching = (path: string) => calls.filter(call => call.path === path);
  const routes: Record<string, Route> = {
    create_client_session: () => reply(selected),
    create_payment: () => reply(status()),
    order_status: () => reply(status()),
  };
  const destinations: Destination[] = [];
  global.fetch = jest.fn(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const request =
        typeof input === 'object' && 'url' in input ? input : undefined;
      const url = request?.url ?? String(input);
      const headers = init.headers ?? request?.headers;
      const destination: Destination = {
        url,
        method: init.method ?? request?.method ?? 'GET',
        body: snapshotBody(init.body ?? request?.body),
        headers: [],
      };
      destinations.push(destination);
      destination.headers = Array.from(new Headers(headers).entries());
      const call = {
        url,
        init,
        body: JSON.parse(String(init.body)),
        path: url.split('/').pop(),
      };
      calls.push(call);
      if (!routes[call.path]) throw Error('Unexpected request');
      return routes[call.path](call);
    }
  ) as unknown as typeof fetch;
  const transactions: Transaction[] = [];
  const prepare = jest.fn<void, [Transaction]>();
  const make = jest.fn((controllers: Controllers) => {
    const tx = transaction(controllers);
    transactions.push(tx);
    prepare(tx);
    return tx;
  });
  const initialize = jest.fn(async () => ({ transaction: make }));
  const load = jest.fn(async ({ src }: { src: string }) => {
    const node = document.createElement('script');
    node.src = src;
    node.type = 'application/x-test';
    document.head.append(node);
    Object.assign(window, { SdkPayments: { initialize } });
    window.dispatchEvent(new Event('sdk-payments-ready'));
    return node;
  });
  const render = jest.fn(
    async (
      _value: string,
      _config: unknown,
      view: {
        onMethodsAvailable: (methods: PaymentMethod[]) => void;
        onMethodRender: (method: PaymentMethod) => void;
      }
    ) => {
      view.onMethodsAvailable([card]);
      view.onMethodRender(card);
    }
  );
  const headless = jest.fn(
    async (
      _value: string,
      config: {
        onAvailablePaymentMethodsLoad?: (methods: PaymentMethod[]) => void;
      }
    ) => {
      config.onAvailablePaymentMethodsLoad?.([card]);
    }
  );
  class Legacy {
    renderCheckout = render;
    disableButtons = jest.fn();
    destroy = jest.fn();
    refreshClientSession = jest.fn();
    initializeHeadlessCheckout = headless;
    initMethod = jest.fn(async () => ({ destroy: jest.fn() }));
  }
  const manual: import('../../src/primer-checkout-wrapper').PrimerCheckoutHooks[] =
    [];
  class Manual extends Legacy {
    constructor(hooks: (typeof manual)[number]) {
      super();
      manual.push(hooks);
    }
  }
  const stripe = jest.fn();
  const radar = jest.fn();
  const airwallex = jest.fn();
  if (!primerWrappers) {
    jest.doMock('../../src/primer-wrapper', () => ({
      __esModule: true,
      default: Legacy,
    }));
    jest.doMock('../../src/primer-checkout-wrapper', () => ({
      __esModule: true,
      default: Manual,
    }));
  }
  jest.doMock('../../src/utils/script-loader', () => ({ loadScript: load }));
  jest.doMock('../../src/stripe/stripe-loader', () => ({ getStripe: stripe }));
  jest.doMock('@stripe/stripe-js/pure', () => ({ loadStripe: radar }));
  jest.doMock('../../src/utils/airwallex-loader', () => ({
    loadAirwallexDeviceFingerprint: airwallex,
  }));
  const { Billing } =
    jest.requireActual<typeof import('../../src')>('../../src');
  const reports: string[] = [];
  const setSrc = Object.getOwnPropertyDescriptor(
    HTMLImageElement.prototype,
    'src'
  ).set;
  jest
    .spyOn(HTMLImageElement.prototype, 'src', 'set')
    .mockImplementation(function (value) {
      reports.push(value);
      setSrc.call(this, value);
    });
  const output: unknown[][] = [];
  for (const name of ['log', 'warn', 'error', 'debug', 'info'] as const) {
    jest.spyOn(console, name).mockImplementation((...args) => {
      output.push(args);
    });
  }
  const checkout = (
    overrides: Partial<CreateCheckoutOptions> = {},
    client = Billing
  ) =>
    client.createCheckout({
      ...options,
      onInitialized: log('initialized'),
      onMethodsAvailable: log('methods'),
      onPaymentStarted: log('start'),
      onPending: log('pending'),
      onSuccess: log('success'),
      onPaymentFail: log('failure'),
      onPaymentCancel: log('cancel'),
      onError: log('error'),
      onLoaderChange: log('loader'),
      onStatusChange: log('state'),
      ...('paymentMethodOrder' in overrides
        ? {}
        : { checkoutGrant: defaultGrant }),
      ...overrides,
    });
  const current = () => {
    expect(transactions.length).toBeGreaterThan(0);
    return transactions[transactions.length - 1];
  };
  const button = (container = '#checkout') =>
    document.querySelector<HTMLButtonElement>(
      container + ' .ff-card-form-submit-button'
    );
  const press = async (name = 'Test Buyer', container = '#checkout') => {
    const holder = document.querySelector<HTMLInputElement>(
      container + ' input[type="text"]'
    );
    holder.value = name;
    holder.dispatchEvent(new Event('input', { bubbles: true }));
    holder.dispatchEvent(new Event('change', { bubbles: true }));
    for (const { options } of current().fields.values()) {
      const change = options.onChange as (event: unknown) => void;
      change({ isDirty: true, error: false });
    }
    button(container).click();
    await tick();
  };
  const observe = () =>
    events.filter(([label]) =>
      [
        'start',
        'loader',
        'failure',
        'success',
        'pending',
        'cancel',
        'completed',
      ].includes(String(label))
    );
  const publicOutputs = (
    expected = binding,
    pair = token,
    grants: string[] = []
  ) => [
    reports,
    output,
    events,
    transactions.map(tx => tx.rejections),
    destinations.map(item => [
      item.url,
      item.method,
      item.headers,
      publicBody(item, expected, pair, grants),
    ]),
    document.body.innerHTML,
    Array.from(
      document.querySelectorAll<
        HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
      >('input, textarea, select'),
      control => control.value
    ),
    JSON.stringify(localStorage),
    JSON.stringify(sessionStorage),
  ];
  const clean = (...extra: unknown[]) =>
    checkPrivate(
      [
        proof,
        descriptor.checkout_session,
        token.checkout_session,
        token.token,
        submission(),
      ],
      publicOutputs(),
      ...extra
    );
  return {
    Billing,
    checkout,
    events,
    observe,
    calls,
    matching,
    routes,
    transactions,
    prepare,
    current,
    make,
    initialize,
    load,
    press,
    button,
    render,
    headless,
    manual,
    stripe,
    radar,
    airwallex,
    reports,
    publicOutputs,
    output,
    clean,
  };
}
export type Shop = ReturnType<typeof setup>;
export function cleanup() {
  jest.restoreAllMocks();
  jest.useRealTimers();
  document.head
    .querySelectorAll('script[type="application/x-test"]')
    .forEach(node => node.remove());
  Reflect.deleteProperty(window, 'SdkPayments');
}
