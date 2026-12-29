/**
 * TypeScript definitions for @funnelfox/billing
 * These types are importable by users and used internally via JSDoc
 */

import type {
  HeadlessUniversalCheckoutOptions,
  OnResumeSuccess,
  OnResumeSuccessHandler,
  OnTokenizeSuccess,
  OnTokenizeSuccessHandler,
  CheckoutStyle,
  CheckoutCardOptions,
  PayPalOptions,
  GooglePayOptions,
  ApplePayOptions,
} from '@primer-io/checkout-web';

export type {
  HeadlessUniversalCheckoutOptions,
  OnResumeSuccess,
  OnResumeSuccessHandler,
  OnTokenizeSuccess,
  OnTokenizeSuccessHandler,
  CheckoutStyle,
  CheckoutCardOptions,
  PayPalOptions,
  GooglePayOptions,
  ApplePayOptions,
};

export enum PaymentMethod {
  GOOGLE_PAY = 'GOOGLE_PAY',
  APPLE_PAY = 'APPLE_PAY',
  PAYPAL = 'PAYPAL',
  PAYMENT_CARD = 'PAYMENT_CARD',
  ADYEN_IDEAL = 'ADYEN_IDEAL',
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MetadataType = Record<string, any>;
export interface SDKConfig {
  orgId: string;
  baseUrl?: string;
  region?: string;
  sandbox?: boolean;
}

export interface APIConfig {
  baseUrl?: string;
  region?: string;
}

export interface DisplayLocaleOptions {
  /**
   * ISO 4217 currency the page showed the price in. Billing charges it when the price point
   * offers it, else the price point's own currency.
   */
  displayCurrency?: string;
  /** ISO 3166-1 alpha-2 country the page resolved that currency for. */
  displayCountry?: string;
}

export interface Customer {
  email: string;
  externalId: string;
  countryCode?: string;
}

export interface BillingCardEmailAddressOptions {
  visible?: boolean;
  template?: string;
}

export interface CountryOption {
  code: string;
  name: string;
}

export interface CountryFieldOverride {
  show_postal_code?: boolean | null;
}

export interface BillingCardOptions extends CheckoutCardOptions {
  emailAddress?: BillingCardEmailAddressOptions;
}

/**
 * Apple Pay button types (https://developer.apple.com/documentation/applepayontheweb/applepaybuttontype).
 *
 * The legacy 7 values (Primer's union) render through Primer's CSS approach.
 * The newer values (e.g. 'continue') cannot be rendered by WebKit via CSS, so
 * the SDK overlays Apple's official <apple-pay-button> element on top of the
 * Primer button and forwards clicks (see utils/apple-pay-native-button.ts,
 * PRD-1426). Payment flow stays fully Primer-driven either way.
 */
export type ApplePayButtonType =
  | NonNullable<ApplePayOptions['buttonType']>
  | 'add-money'
  | 'continue'
  | 'contribute'
  | 'order'
  | 'pay'
  | 'reload'
  | 'rent'
  | 'support'
  | 'tip'
  | 'top-up';

export type BillingApplePayOptions = Omit<
  ApplePayOptions,
  'container' | 'buttonType'
> & {
  buttonType?: ApplePayButtonType;
};

export interface PrimerCheckoutConfig extends Pick<
  Partial<HeadlessUniversalCheckoutOptions>,
  'paypal' | 'googlePay' | 'style'
> {
  applePay?: BillingApplePayOptions;
  card?: BillingCardOptions;
  cardSelectors?: CardInputSelectors;
  paymentButtonSelectors?: PaymentButtonSelectors;
}
/**
 * Layout of the built-in checkout UI (used when no cardSelectors/paymentButtonSelectors are given).
 * - 'classic' (default): the original accordion of radio cards, unchanged.
 * - 'express': wallet buttons on top, "or pay with card", card form always open.
 * - 'wallet-first': like 'express', but the card form is collapsed behind a "Pay with card" toggle.
 * - 'tiles': payment methods as a row of tiles; the selected method's form or button shows below.
 */
export type CheckoutTemplate = 'classic' | 'express' | 'wallet-first' | 'tiles';

/** Texts of the built-in checkout and the card form. `{amount}` and `{country}` are filled in by the SDK. */
export interface CheckoutTexts {
  submit: string;
  payAmount: string;
  orPayWithCard: string;
  or: string;
  payWithCard: string;
  secure: string;
  paymentMethod: string;
  methodCard: string;
  payWithIdeal: string;
  success: string;
  /** Shown when the buyer closed the bank's page (iDEAL) without paying. */
  paymentNotCompleted: string;
  cardNumber: string;
  cardNumberPlaceholder: string;
  expiry: string;
  expiryPlaceholder: string;
  expiryAria: string;
  cvv: string;
  cvvPlaceholder: string;
  cvvAria: string;
  cardholderName: string;
  cardholderNamePlaceholder: string;
  email: string;
  emailPlaceholder: string;
  country: string;
  selectCountry: string;
  detectedCountry: string;
  countryUnavailable: string;
  postalCode: string;
  postalCodePlaceholder: string;
  emailInvalid: string;
  postalCodeRequired: string;
  /** Primer Checkout sessions only; on checkout-web v2 this message comes from Primer. */
  cardholderNameRequired: string;
}

/** Visual tokens for the 'express', 'wallet-first' and 'tiles' templates. Ignored by 'classic'. */
export interface CheckoutTheme {
  /** Primary color: pay button, selected tile, focus ring. Hex (#rgb or #rrggbb); anything else falls back to the default accent with a warning. */
  accentColor?: string;
  /** Light or dark surfaces. Default 'light'. */
  mode?: 'light' | 'dark';
  /** Corner radius in px for fields, tiles and buttons. Default 12. */
  borderRadius?: number;
  /** Show the amount due today on the pay button ("Pay $9.99") instead of "Continue". Default false. */
  showAmount?: boolean;
}

export interface CheckoutConfig
  extends PrimerCheckoutConfig, DisplayLocaleOptions {
  customer: Customer;
  priceId: string;
  container: string;
  clientMetadata?: MetadataType;
  sessionScope?: string;
  paymentMethodOrder?: PaymentMethod[];
  /** Built-in checkout layout. Omit (or 'classic') to keep the original default skin. */
  template?: CheckoutTemplate;
  /** Theme tokens for non-classic templates. */
  theme?: CheckoutTheme;
  /** Texts shown by the built-in checkout and the card form; each one left out keeps its English default. */
  texts?: Partial<CheckoutTexts>;
  /** BCP 47 language (e.g. 'de', 'pt-BR') for amounts, country names and Primer's own texts. */
  locale?: string;
  /**
   * Where Primer Checkout brings the buyer back from a redirect method's page (iDEAL on mobile and in in-app
   * browsers). Defaults to the current page without its hash. That page must create the checkout again: the SDK
   * then finishes the payment and reports its outcome.
   */
  returnUrl?: string;
  // When true, recalculates tax live as the buyer edits the country/postal code in the card form,
  // updating the provider client session amount and reporting the new total via onTaxChange.
  enableTax?: boolean;
  onTaxChange?: (info: TaxInfo) => void;
  onTaxError?: (error: Error) => void;
  onTaxPending?: () => void;
}

export interface TaxInfo {
  /** Minor units; the total the customer pays. */
  amountTotal: number;
  /** Minor units; the tax to show the buyer — added on top when exclusive, already inside the price when inclusive, 0 when unknown. */
  taxAmount: number;
  currency: string;
  taxBehavior?: TaxBehavior;
  taxRate?: number;
  taxBreakdown?: TaxBreakdownEntry[];
  updateTotalInFunnel?: boolean;
  /** Minor units; the regular charge after any trial or intro, with tax added on top. */
  recurringAmountTotal?: number;
  /** Minor units; the tax added on top of the regular charge. */
  recurringTaxAmount?: number;
}

export type TaxBehavior = 'inclusive' | 'exclusive';

export interface TaxBreakdownEntry {
  amount: string;
  percentage: string;
  inclusive: boolean;
  taxType?: string | null;
  country?: string | null;
  subdivision?: string | null;
  taxabilityReason?: string | null;
}

export interface TaxBreakdownEntryResponse {
  amount: string;
  percentage: string;
  inclusive: boolean;
  tax_type?: string | null;
  country?: string | null;
  subdivision?: string | null;
  taxability_reason?: string | null;
}

export interface PaymentButtonSelectors {
  paypal: string;
  googlePay: string;
  applePay: string;
  /** Container for the iDEAL button; without it iDEAL is not offered even when Primer has it. */
  ideal?: string;
}

export interface CheckoutOptions extends Omit<
  Partial<HeadlessUniversalCheckoutOptions>,
  'applePay'
> {
  applePay?: BillingApplePayOptions;
  returnUrl?: string;
  onTokenizeSuccess: OnTokenizeSuccess;
  onResumeSuccess: OnResumeSuccess;
  onAvailablePaymentMethodsLoad?: (items: PaymentMethod[]) => void;
}

export interface CheckoutRenderOptions {
  container?: HTMLElement;
  cardElements?: CardInputElements | CardInputElementsWithButton;
  paymentButtonElements?: PaymentButtonElements;
  onSubmit?: (isSubmitting: boolean) => void;
  onInputChange?: (
    inputName: keyof CardInputSelectors,
    error: string | null
  ) => void;
  onCardInputValueChange?: (
    inputName: 'emailAddress' | 'countryCode' | 'postalCode',
    value: string
  ) => void;
  isCardholderNameRequired?: () => boolean;
  isPostalCodeRequired?: () => boolean;
  onMethodRender?: (method: PaymentMethod) => void;
  onMethodRenderError?: (method: PaymentMethod) => void;
  /** A redirect method (iDEAL) could not start its flow after the buyer clicked it. */
  onPaymentStartError?: (method: PaymentMethod, error: unknown) => void;
  onMethodsAvailable?: (methods: PaymentMethod[]) => void;
  /** Style for Primer hosted card inputs. Defaults to the classic input style. */
  cardInputStyle?: CheckoutStyle;
  /** Card form texts (placeholders, aria labels, validation messages); English when omitted. */
  texts?: CheckoutTexts;
  /**
   * Primer Checkout CSS tokens a template sets on the session's checkout element: the secure card inputs read the
   * text colours from there, not from the card form around them.
   */
  primerCheckoutTokens?: Record<string, string>;
  /** Mount only these of the available methods (built-in skins); all available ones when none of them is offered. */
  paymentMethodOrder?: PaymentMethod[];
}

export interface CheckoutConfigWithCallbacks extends CheckoutConfig {
  onInitialized?: () => void;
  onSuccess?: (result: PaymentResult) => void;
  /**
   * Billing has not confirmed the outcome. Do not repay: use `checkOrderStatus`.
   * Legacy v2 stops loading but keeps payment and group locks after up to 30 seconds of checks
   * (following a 30-second wait for silent 3DS). A late challenge can still resume.
   * Primer Checkout keeps loading and watches for 15 minutes after this notification.
   */
  onPending?: (info: PaymentPendingInfo) => void;
  onError?: (error: Error) => void;
  onStatusChange?: (newState: CheckoutState, oldState?: CheckoutState) => void;
  onDestroy?: () => void;
  /** Same as in `initMethod`: the shopper started a payment with this method. */
  onPaymentStarted?: (method: PaymentMethod, info: PaymentStartedInfo) => void;
  /** A payment failed or was declined. */
  onPaymentFail?: (error: PaymentFailure) => void;
  /** The shopper closed a wallet sheet without paying. */
  onPaymentCancel?: () => void;
  /** The checkout started or finished work the shopper waits for. */
  onLoaderChange?: (isLoading: boolean) => void;
  /** The payment methods Primer offers for this session. */
  onMethodsAvailable?: (methods: PaymentMethod[]) => void;
  /** A payment method failed to render. */
  onRenderError?: (method: PaymentMethod) => void;
}

export interface CreateCheckoutOptions extends CheckoutConfigWithCallbacks {
  orgId: string;
  apiConfig?: APIConfig;
}

export type OrderCheckResult = 'succeeded' | 'failed' | 'processing';

export interface PaymentPendingInfo {
  orderId: string;
}

export interface PaymentResult {
  orderId: string;
  status: 'succeeded' | 'failed' | 'cancelled' | 'processing';
  transactionId?: string;
  failureReason?: string;
  metadata?: MetadataType;
}

export type CheckoutState =
  | 'initializing'
  | 'ready'
  | 'processing'
  | 'action_required'
  | 'updating'
  | 'completed'
  | 'error'
  | 'destroyed';

export type CheckoutEventName =
  | 'success'
  | 'error'
  | 'status-change'
  | 'destroy'
  | 'start-purchase'
  | 'purchase-failure'
  | 'purchase-cancelled'
  | 'loader-change'
  | 'methods-available'
  | 'method-render-error';

export interface CheckoutStatus {
  id: string;
  state: CheckoutState;
  orderId: string | null;
  priceId: string;
  isDestroyed: boolean;
}

export interface CheckoutInstance {
  readonly id: string;
  readonly state: CheckoutState;
  readonly orderId: string | null;
  readonly isDestroyed: boolean;
  initMethod(
    method: PaymentMethod,
    element: HTMLElement,
    options?: {
      cardElements?: CardInputElements;
      onSubmit?: (isSubmitting: boolean) => void;
      onInputChange?: (
        inputName: keyof CardInputSelectors,
        error: string | null
      ) => void;
    }
  ): Promise<void | PaymentMethodInterface>;

  /**
   * Moves the checkout to another price. Pass `displayLocale` when the page shows the new price in
   * another currency than the checkout was opened with; omitted, the current one is kept.
   */
  updatePrice(
    newPriceId: string,
    clientMetadata?: MetadataType,
    displayLocale?: DisplayLocaleOptions
  ): Promise<void>;
  getStatus(): CheckoutStatus;
  destroy(): Promise<void>;
  getContainer(): Element | null;
  isInState(state: CheckoutState): boolean;
  isReady(): boolean;
  isProcessing(): boolean;
  /**
   * Replaces texts of a template checkout while it is shown, e.g. a pay button text with a price that changed.
   * Keys left out keep their value; the classic checkout keeps the texts it was created with.
   */
  setTexts(texts: Partial<CheckoutTexts>): void;
  /** Blocks or unblocks every payment method, e.g. while the host moves the checkout to another price. */
  setDisabled(disabled: boolean): void;
  /**
   * Asks Billing once more about a payment reported through `onPending`. A settled order goes to `onSuccess` or
   * the failure callback as usual (Billing cancellation counts as failed). Legacy v2 shares a single
   * 5-second status read across callers; uncertainty returns `processing`. Rejects outside pending.
   */
  checkOrderStatus(): Promise<OrderCheckResult>;

  on(eventName: 'success', handler: (result: PaymentResult) => void): this;
  on(eventName: 'error', handler: (error: Error) => void): this;
  on(
    eventName: 'status-change',
    handler: (newState: CheckoutState, oldState?: CheckoutState) => void
  ): this;
  on(eventName: 'destroy', handler: () => void): this;
  on(
    eventName: 'start-purchase',
    handler: (method: PaymentMethod, info: PaymentStartedInfo) => void
  ): this;
  on(
    eventName: 'purchase-failure',
    handler: (error: PaymentFailure) => void
  ): this;
  on(eventName: 'purchase-cancelled', handler: () => void): this;
  on(eventName: 'loader-change', handler: (isLoading: boolean) => void): this;
  on(
    eventName: 'methods-available',
    handler: (methods: PaymentMethod[]) => void
  ): this;
  on(
    eventName: 'method-render-error',
    handler: (method: PaymentMethod) => void
  ): this;
  on(eventName: CheckoutEventName, handler: (...args: unknown[]) => void): this;

  off(eventName: CheckoutEventName, handler?: Function): this;
  once(eventName: CheckoutEventName, handler: Function): this;
}

// API Response types
export interface ClientSessionResponse {
  status: 'success' | 'error';
  data: {
    client_token: string;
    order_id: string;
    action_required_token?: string;
    checkout_status?: 'succeeded' | 'failed' | 'cancelled' | 'processing';
    failed_message_for_user?: string;
  };
}

export interface PaymentMethodTokenData {
  token: string;
  metadata?: MetadataType;
}

export interface ResumeTokenData {
  resumeToken: string;
  metadata?: MetadataType;
}

export interface PrimerHandler {
  handleSuccess(): void;
  handleFailure(message: string): void;
  continueWithNewClientToken(token: string): void;
}

// Error types
export declare class FunnefoxSDKError extends Error {
  code: string;
  details: unknown;
  constructor(message: string, code?: string, details?: unknown);
}

export declare class ValidationError extends FunnefoxSDKError {
  field: string;
  value: unknown;
  constructor(field: string, message: string, value?: unknown);
}

export declare class APIError extends FunnefoxSDKError {
  statusCode: number | null;
  errorCode: string | null;
  errorType: string | null;
  requestId: string | null;
  response: unknown;
  declineCode: string | null;
  declineCodeSource: DeclineCodeSource | null;
  orderId: string | null;
  retryAfterMs: number | null;
  constructor(
    message: string,
    statusCode?: number | null,
    options?: {
      errorCode?: string | null;
      errorType?: string | null;
      requestId?: string | null;
      response?: unknown;
      declineCode?: string | null;
      declineCodeSource?: DeclineCodeSource | null;
      orderId?: string | null;
      retryAfterMs?: number | null;
    }
  );
}

export declare class PrimerError extends FunnefoxSDKError {
  primerError: unknown;
  constructor(message: string, primerError?: unknown);
}

/** The session does not offer this payment method, e.g. iDEAL outside EUR. */
export declare class PaymentMethodUnavailableError extends PrimerError {
  method: string;
  constructor(method: string);
}

export declare class CheckoutError extends FunnefoxSDKError {
  phase: string | null;
  constructor(message: string, phase?: string | null);
}

export declare class ConfigurationError extends FunnefoxSDKError {
  constructor(message: string);
}

export declare class NetworkError extends FunnefoxSDKError {
  originalError: unknown;
  constructor(message: string, originalError?: unknown);
}

// Function signatures
export declare function configure(config: SDKConfig): void;

export declare function createCheckout(
  options: CreateCheckoutOptions
): Promise<CheckoutInstance>;

export interface CreateClientSessionOptions extends DisplayLocaleOptions {
  region?: string;
  priceId: string;
  externalId: string;
  email?: string;
  orgId?: string;
  apiConfig?: APIConfig;
  clientMetadata?: MetadataType;
  countryCode?: string;
  integration?: 'primer' | 'stripe';
}

export type StripeClientSessionResponse = Omit<
  CreateClientSessionResponse,
  'data'
> & {
  data: CreateClientSessionResponse['data'] & {
    stripe_public_key: string;
    amount: number;
    currency: string;
    country: string;
    is_link_enabled?: boolean;
    apple_pay_recurring_payment_request?: {
      paymentDescription: string;
      managementURL: string;
      billingAgreement?: string;
      regularBilling: {
        label: string;
        amount: number;
        recurringPaymentIntervalUnit: string;
        recurringPaymentIntervalCount: number;
        recurringPaymentStartDate?: string;
        recurringPaymentEndDate?: string;
      };
      trialBilling?: {
        label: string;
        amount: number;
        recurringPaymentIntervalUnit: string;
        recurringPaymentIntervalCount: number;
        recurringPaymentStartDate?: string;
        recurringPaymentEndDate?: string;
      };
    } | null;
  };
};

export interface ClientSessionData {
  clientToken: string;
  orderId: string;
  type: string;
}

export declare function createClientSession(
  params: CreateClientSessionOptions
): Promise<ClientSessionData>;

export interface InitMethodOptions
  extends
    Omit<
      Partial<
        Pick<
          HeadlessUniversalCheckoutOptions,
          'style' | 'card' | 'paypal' | 'googlePay'
        >
      >,
      'card'
    >,
    InitMethodCallbacks,
    DisplayLocaleOptions {
  applePay?: BillingApplePayOptions;
  card?: BillingCardOptions;
  orgId: string;
  baseUrl?: string;
  priceId: string;
  externalId: string;
  email?: string;
  meta?: MetadataType;
  sessionScope?: string;
  /** See `texts` in `CheckoutConfig`; the card form uses its labels, placeholders and errors, the iDEAL button `payWithIdeal`. */
  texts?: Partial<CheckoutTexts>;
  /** See `locale` in `CheckoutConfig`. */
  locale?: string;
  /** See `returnUrl` in `CheckoutConfig`. */
  returnUrl?: string;
}

export type DeclineCodeSource = ('primer' | 'stripe' | 'adyen') | (string & {});

export type PaymentFailure = Error & {
  declineCode?: string | null;
  declineCodeSource?: DeclineCodeSource | null;
  orderId?: string | null;
};

export interface PaymentStartedInfo {
  orderId: string | null;
}

export interface InitMethodCallbacks {
  onRenderSuccess?: () => void;
  onRenderError?: (err: PaymentMethod) => void;
  onPaymentSuccess?: () => void;
  /** See `onPending` in `CheckoutConfigWithCallbacks`. */
  onPaymentPending?: (info: PaymentPendingInfo) => void;
  onPaymentFail?: (err: PaymentFailure) => void;
  onPaymentCancel?: () => void;
  onErrorMessageChange?: (msg: string) => void;
  onLoaderChange?: (state: boolean) => void;
  onPaymentStarted?: (method: PaymentMethod, info: PaymentStartedInfo) => void;
  onMethodsAvailable?: (methods: PaymentMethod[]) => void;
  onTaxChange?: (info: TaxInfo) => void;
  onTaxError?: (error: Error) => void;
  onTaxPending?: () => void;
}

export declare function initMethod(
  method: PaymentMethod,
  htmlNode: HTMLElement,
  options: InitMethodOptions
): Promise<InitializedPaymentMethod>;

export type MethodGroupOptions = Omit<
  InitMethodOptions,
  keyof InitMethodCallbacks
> &
  Pick<InitMethodCallbacks, 'onTaxChange' | 'onTaxError' | 'onTaxPending'>;

export type MethodGroupMethodOptions = Omit<
  InitMethodCallbacks,
  'onTaxChange' | 'onTaxError' | 'onTaxPending'
> &
  Partial<
    Pick<
      InitMethodOptions,
      'style' | 'card' | 'applePay' | 'googlePay' | 'paypal'
    >
  >;

export interface MethodGroup {
  initMethod(
    method: PaymentMethod,
    htmlNode: HTMLElement,
    options?: MethodGroupMethodOptions
  ): Promise<InitializedPaymentMethod>;
  updatePrice(
    newPriceId: string,
    clientMetadata?: MetadataType,
    displayLocale?: DisplayLocaleOptions
  ): Promise<void>;
  destroy(): Promise<void>;
}

export declare function createMethodGroup(
  options: MethodGroupOptions
): MethodGroup;

export interface SilentPurchaseOptions {
  priceId: string;
  externalId: string;
  clientMetadata: Record<string, string | number | boolean>;
  orgId: string;
  baseUrl: string;
  /** CIT pass-through (sent only when set). Omitted = funnel/org setting. */
  initiationType?: 'cit' | 'mit';
  /** CIT card networks (sent only when set). `[]` = all networks. */
  citCardNetworks?: string[];
  /** The currency the upsell page showed; omitted = the customer's purchase currency, else the default. */
  displayCurrency?: string;
  /**
   * @deprecated Not sent any more: a saved Google Pay token is never charged as CIT, and the
   * backend ignores the field. Wallet buyers confirm the upsell again with `mountWalletUpsell`.
   */
  citGooglePayPanOnly?: boolean;
}

/** Result of the 3DS step of a one-click purchase, passed to `onThreeDSEnd`. */
export type ThreeDSResult = 'passed' | 'failed' | 'abandoned' | 'error';

export interface SilentPurchaseDetailedOptions extends SilentPurchaseOptions {
  /** Opt-in: run 3DS when the bank asks for it and resolve with a detailed result. */
  handle3DS: true;
  /**
   * Fired once when the 3DS window becomes visible to the customer (keep the upsell button
   * disabled until the promise resolves). A bank challenge run by Primer itself fires when its
   * window opens; a frictionless check never opens it and fires no hooks. With processor 3DS
   * Primer cannot tell a frictionless check from a challenge, so its window stays hidden for the
   * first 6 s of the 3DS step, and a check that finishes within that time fires no hooks.
   */
  onThreeDSStart?: (info: { orderId: string }) => void;
  /** Fired exactly once per `onThreeDSStart`, after the 3DS step and before the promise resolves. */
  onThreeDSEnd?: (info: { result: ThreeDSResult }) => void;
  /**
   * Give up on the 3DS step after this many ms. Default 600000. The count restarts when the 3DS
   * window is shown and then ends in `3ds_abandoned`. Runs out before that as `error` (with
   * `failedRequest: 'create_client_session'` while that request was pending); with processor
   * 3DS not before the 6 s the window stays hidden. Never aborts a request that is already sent.
   */
  threeDSTimeoutMs?: number;
}

export type OneClickOutcome =
  | 'succeeded'
  | 'declined'
  | '3ds_failed'
  | '3ds_abandoned'
  | 'error'
  | 'processing'
  | 'already_purchased';

/** The request that failed, set only on request failures. */
export type OneClickFailedRequest =
  | 'one_click'
  | 'create_client_session'
  | 'resume_payment';

export interface OneClickResult {
  outcome: OneClickOutcome;
  /**
   * `null` when no order is known: an error before or at one_click, or `processing` after
   * `one_click` retries ran out (`error` and `failedRequest` are set then).
   */
  orderId: string | null;
  /** The 3DS window was shown to the customer (`onThreeDSStart` fired). */
  threeDSChallenged: boolean;
  failedMessageForUser?: string | null;
  declineCode?: string | null;
  declineCodeSource?: DeclineCodeSource | null;
  /**
   * Request failures: the original `APIError` (`statusCode`, `errorCode`, `response`) or
   * `NetworkError` instance, unwrapped. `PrimerError` for Primer-side failures;
   * `FunnefoxSDKError` for the in-flight guard and unsupported responses.
   */
  error?: Error;
  failedRequest?: OneClickFailedRequest;
}

export type WalletKind = 'APPLE_PAY' | 'GOOGLE_PAY';

export interface MountWalletUpsellOptions {
  orgId: string;
  priceId: string;
  externalId: string;
  /** As in `silentPurchase`. */
  displayCurrency?: string;
  citCardNetworks?: string[];
  clientMetadata?: Record<string, unknown>;
  /** Default: the `configure()` value, else https://billing.funnelfox.com. */
  baseUrl?: string;
  style?: {
    /** Default `plain`. A type the wallet does not have falls back to `plain`. */
    buttonType?: 'plain' | 'buy' | 'pay' | 'continue';
    /** Default `black`. Google Pay shows `white-outline` as `white`. */
    buttonColor?: 'black' | 'white' | 'white-outline';
    /** px, default 54. */
    height?: number;
    /** px, default 28. */
    borderRadius?: number;
  };
  /** The customer tapped the button and the wallet sheet opens. */
  onStart?: () => void;
  /** Fired once when the 3DS window becomes visible, as in `silentPurchase({ handle3DS: true })`. */
  onThreeDSStart?: (info: { orderId: string }) => void;
  /** Fired exactly once per `onThreeDSStart`, before `onResult`. */
  onThreeDSEnd?: (info: { result: ThreeDSResult }) => void;
  /**
   * Called exactly once per attempt. After `cancelled` the button stays active and can be
   * tapped again; after any other outcome it is disabled for good.
   */
  onResult: (result: WalletUpsellResult) => void;
}

export type WalletUpsellMount =
  | {
      mounted: true;
      wallet: WalletKind;
      setDisabled(disabled: boolean): void;
      destroy(): void;
    }
  /**
   * The customer's saved method is not a Primer wallet, or its card network is not in
   * `citCardNetworks`: use `silentPurchase`.
   */
  | { mounted: false; reason: 'not_wallet' }
  /** This device cannot show the customer's wallet. */
  | { mounted: false; reason: 'wallet_unavailable'; wallet: WalletKind }
  | { mounted: false; reason: 'error'; error: Error };

/**
 * `cancelled`: the customer closed the wallet sheet and nothing was charged. The other outcomes
 * mean what they mean for `silentPurchase({ handle3DS: true })`.
 */
export type WalletUpsellResult = Omit<OneClickResult, 'outcome'> & {
  outcome: OneClickOutcome | 'cancelled';
};

export interface CheckoutTemplatePreviewOptions {
  template: Exclude<CheckoutTemplate, 'classic'>;
  /** The methods to show, in this order. */
  methods: PaymentMethod[];
  theme?: CheckoutTheme;
  texts?: Partial<CheckoutTexts>;
  locale?: string;
  card?: BillingCardOptions;
  /** The Apple Pay button type the checkout gets, so the stand-in shows the same text. */
  applePay?: Pick<BillingApplePayOptions, 'buttonType'>;
  /** The Google Pay button type the checkout gets, so the stand-in shows the same text. */
  googlePay?: { buttonType?: string };
}

/**
 * Draws a template as the checkout shows it, without a session, Primer or any request, for builders that
 * preview a layout. Card fields and wallet buttons are drawn stand-ins and nothing can be clicked.
 * Resolves to a function that removes the preview.
 */
export declare function renderCheckoutTemplatePreview(
  container: HTMLElement,
  options: CheckoutTemplatePreviewOptions
): Promise<() => void>;

/**
 * One-click upsell confirmed in the Apple Pay / Google Pay sheet (wallet re-authentication):
 * call when the upsell screen loads, not on tap. Mounts Primer's native wallet button into
 * `container` for a customer whose saved method is a Primer wallet; the upsell is then charged
 * with the fresh wallet token as a customer-initiated payment. Rejects only with
 * `ValidationError`; with `mounted: false` nothing is left in `container`.
 */
export declare function mountWalletUpsell(
  container: HTMLElement,
  options: MountWalletUpsellOptions
): Promise<WalletUpsellMount>;

/**
 * One-click purchase with the customer's saved payment method.
 * Legacy mode (no `handle3DS`): resolves `true` for any 2xx `status: 'success'` response
 * (including declines), `false` otherwise; rejects on HTTP errors. Does not run 3DS.
 */
export declare function silentPurchase(
  options: SilentPurchaseOptions & { handle3DS?: false }
): Promise<boolean>;
/**
 * Detailed mode (`handle3DS: true`): runs the Primer 3DS challenge when the bank asks for it
 * and resolves with a `OneClickResult`. Rejects only with `ValidationError` on invalid options.
 */
export declare function silentPurchase(
  options: SilentPurchaseDetailedOptions
): Promise<OneClickResult>;

export declare function getAvailablePaymentMethods(params: {
  countryCode?: string;
  orgId: string;
  baseUrl: string;
}): Promise<PaymentMethod[]>;

export interface StripeCardFormOptions
  extends
    CreateClientSessionOptions,
    Omit<InitMethodCallbacks, 'onPaymentSuccess' | 'onTaxPending'> {
  onPaymentSuccess?: (
    paymentMethod: import('@stripe/stripe-js').PaymentMethod,
    orderId: string
  ) => void;
  appearance?: import('@stripe/stripe-js').Appearance;
  showWallets?: boolean;
  // When true, mounts a Stripe Address Element and recalculates tax (Stripe Tax) live as the
  // address changes, updating the displayed total and the PaymentIntent it is attached to.
  enableTax?: boolean;
  onTaxChange?: (info: TaxInfo) => void;
  onTaxError?: (error: Error) => void;
}

export interface StripeWalletOptions
  extends
    CreateClientSessionOptions,
    Omit<
      InitMethodCallbacks,
      'onPaymentSuccess' | 'onTaxPending' | 'onTaxError'
    > {
  onPaymentSuccess?: (
    paymentMethod: import('@stripe/stripe-js').PaymentMethod,
    orderId: string
  ) => void;
  totalLabel?: string;
  onTaxChange?: (info: TaxInfo) => void;
}

export interface StripeCardForm {
  submit: () => Promise<void>;
}

export declare function createStripeCardForm(
  element: HTMLElement,
  params: StripeCardFormOptions
): Promise<StripeCardForm>;

export declare function purchaseStripeWallet(
  params: StripeWalletOptions
): Promise<void>;

export declare function getAvailableStripeWallet(
  params: CreateClientSessionOptions
): Promise<PaymentMethod.APPLE_PAY | PaymentMethod.GOOGLE_PAY | null>;

export declare function getAvailableStripePaymentMethods(
  params: CreateClientSessionOptions
): Promise<PaymentMethod[]>;

// Billing namespace
export declare const Billing: {
  configure: typeof configure;
  createCheckout: typeof createCheckout;
  createClientSession: typeof createClientSession;
  initMethod: typeof initMethod;
  createMethodGroup: typeof createMethodGroup;
  silentPurchase: typeof silentPurchase;
  mountWalletUpsell: typeof mountWalletUpsell;
  getAvailablePaymentMethods: typeof getAvailablePaymentMethods;
  stripe: {
    createCardForm: typeof createStripeCardForm;
    purchaseWallet: typeof purchaseStripeWallet;
    getAvailableWallet: typeof getAvailableStripeWallet;
    getAvailablePaymentMethods: typeof getAvailableStripePaymentMethods;
  };
};

// Constants
export declare const SDK_VERSION: string;
export declare const CHECKOUT_STATES: Record<string, CheckoutState>;
export declare const EVENTS: Record<string, CheckoutEventName>;
export declare const ERROR_CODES: Record<string, string>;

export interface CardInputSelectors {
  cardNumber: string;
  expiryDate: string;
  cvv: string;
  cardholderName?: string;
  emailAddress?: string;
  postalCode?: string;
  button: string;
}

export interface CardInputElements {
  cardNumber: HTMLElement;
  expiryDate: HTMLElement;
  cvv: HTMLElement;
  cardholderName?: HTMLInputElement;
  emailAddress?: HTMLInputElement;
  countrySelector?: HTMLSelectElement;
  postalCode?: HTMLInputElement;
}

export interface CardInputElementsWithButton extends CardInputElements {
  button: HTMLButtonElement;
}
export interface PaymentButtonElements {
  paypal: HTMLElement;
  googlePay: HTMLElement;
  applePay: HTMLElement;
  ideal?: HTMLElement | null;
}

export interface CreateClientSessionRequest {
  region: string;
  integration_type: string;
  pp_ident: string;
  external_id: string;
  email_address?: string;
  country_code?: string;
  display_currency_code?: string;
  display_country_code?: string;
  client_metadata?: MetadataType;
}

export interface CreateClientSessionResponse {
  status: 'success' | 'error';
  data: {
    is_livemode: boolean;
    client_token: string;
    order_id: string;
    stripe_public_key?: string;
    stripe_intent?: {
      intent_client_secret: string;
      customer_session_client_secret: string;
      amount?: number;
      currency?: string;
      country?: string;
    };
    collect_apple_pay_email?: boolean;
    show_email_field?: boolean;
    show_cardholder_name_field?: boolean; //true
    show_country_selector_field?: boolean;
    show_postal_code_field?: boolean;
    detected_country_code?: string; //US
    valid_countries?: CountryOption[];
    country_field_overrides?: Record<string, CountryFieldOverride>;
    airwallex_risk_enabled?: boolean;
    sdk_telemetry_enabled?: boolean;
    // Which Primer web SDK pays this session; `checkout` sessions are in manual approval mode.
    primer_sdk?: 'legacy' | 'checkout';
    // The tenant's tax setting is on (provider != none); the SDK renders the tax flow off this.
    tax_enabled?: boolean;
    // Session tax estimate (detected-country) in minor units — for showing tax on mount and in the
    // wallet sheet, and (Stripe-direct) collecting it via the wallet.
    tax_amount?: number;
    tax_inclusive_amount?: number;
    tax_behavior?: TaxBehavior;
    tax_breakdown?: TaxBreakdownEntryResponse[];
    /** Minor units; price charged today before any tax recalculation. */
    amount?: number;
    amount_total?: number;
    currency?: string;
    tax_calculation_id?: string;
    update_total_in_funnel?: boolean;
    recurring_amount_total?: number | null;
    recurring_tax_amount?: number | null;
  };
  error?: {
    code: string;
    msg: string;
    type: string;
  }[];
  req_id: string;
}

export interface CreatePaymentRequest {
  order_id: string;
  payment_method_token: string;
  email_address?: string;
  country_code?: string;
  postal_code?: string;
  subdivision?: string;
  tax_calculation_id?: string;
  client_metadata?: MetadataType;
  idempotency_key?: string;
}

export interface TaxRecalculationData {
  tax_calculation_id: string;
  amount_total: number;
  tax_amount: number;
  tax_inclusive_amount?: number;
  tax_behavior?: TaxBehavior;
  tax_breakdown?: TaxBreakdownEntryResponse[];
  currency: string;
  update_total_in_funnel?: boolean;
  recurring_amount_total?: number | null;
  recurring_tax_amount?: number | null;
}

export interface TaxRecalculationResponse {
  status: 'success' | 'error';
  data?: TaxRecalculationData;
  error?: {
    code: string;
    msg: string;
    type: string;
  }[];
  req_id?: string;
}

export interface PaymentResponseData {
  action_required_token: string;
  checkout_status: 'processing' | 'succeeded' | 'failed' | 'cancelled';
  failed_message_for_user: string;
  decline_code?: string | null;
  decline_code_source?: DeclineCodeSource | null;
  order_id: string;
  /** `one_click` only: the idempotency key was seen before, nothing new was charged. */
  idempotent_replay?: boolean;
}

export interface CreatePaymentResponse {
  status: 'success' | 'error';
  data: PaymentResponseData;
  error?: {
    code: string;
    msg: string;
    type: string;
  }[];
}

export interface PaymentProcessResult {
  type: string;
  orderId: string;
  clientToken?: string;
  status?: string;
}

export interface PaymentMethodInterface {
  setDisabled: (disabled: boolean) => void;
  submit?: () => Promise<void>;
  destroy?: () => void;
}

export interface InitializedPaymentMethod extends PaymentMethodInterface {
  updatePrice: (
    newPriceId: string,
    clientMetadata?: MetadataType,
    displayLocale?: DisplayLocaleOptions
  ) => Promise<void>;
  /** See `checkOrderStatus` on `CheckoutInstance`. */
  checkOrderStatus: () => Promise<OrderCheckResult>;
}

export interface PrimerWrapperInterface {
  isInitialized: boolean;
  isPrimerAvailable(): boolean;
  ensurePrimerAvailable(): void;
  initMethod(
    method: PaymentMethod,
    htmlNode: HTMLElement,
    options: CheckoutRenderOptions
  ): Promise<PaymentMethodInterface>;
  renderButton(
    allowedPaymentMethod:
      | PaymentMethod.GOOGLE_PAY
      | PaymentMethod.APPLE_PAY
      | PaymentMethod.PAYPAL,
    options: {
      htmlNode: HTMLElement;
      onMethodRenderError: (method: PaymentMethod) => void;
      onMethodRender: (method: PaymentMethod) => void;
    }
  ): Promise<PaymentMethodInterface>;
  renderCheckout(
    clientToken: string,
    checkoutOptions: CheckoutOptions,
    checkoutRenderOptions: CheckoutRenderOptions
  ): Promise<void>;
  destroy(): Promise<void>;
  createHandlers(handlers: {
    onSuccess?: () => void;
    onError?: (e: Error) => void;
    onActionRequired?: (token: string) => void;
  }): PrimerHandler;
  getCurrentCheckout(): (() => void)[];
  isActive(): boolean;
  validateContainer(selector: string): Element;
  disableButtons(disabled: boolean): void;
}
export interface OneClickRequest {
  pp_ident: string;
  external_id: string;
  client_metadata: Record<string, string | number | boolean>;
  initiation_type?: 'cit' | 'mit';
  cit_card_networks?: string[];
  display_currency_code?: string;
  idempotency_key?: string;
  /** Wallet re-auth: the single-use token of the confirmed wallet sheet, with `session_id`. */
  payment_method_token?: string;
  session_id?: string;
}

export interface OneClickWalletSessionData {
  wallet: WalletKind | null;
  reason?: string | null;
  client_token?: string | null;
  session_id?: string | null;
  order_id?: string | null;
  /** Minor units, tax included when collected. */
  amount?: number | null;
  currency?: string | null;
  /** UTC ISO. */
  expires_at?: string | null;
}
