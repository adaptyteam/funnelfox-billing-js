/**
 * @fileoverview Checkout instance manager for Funnefox SDK
 */

import {
  reportCheckoutLoad,
  reportPrimerFallback,
  type LoadReportEntry,
  type LoadReportTarget,
} from './utils/load-report';
import {
  choosePrimerSdk,
  type PrimerSdkChoice,
} from './utils/primer-sdk-choice';
import EventEmitter from './utils/event-emitter';
import PrimerWrapper from './primer-wrapper';
import PrimerCheckoutWrapper, {
  type PrimerCheckoutHooks,
} from './primer-checkout-wrapper';
import { isValidEmail, requireString } from './utils/validation';
import {
  generateId,
  generateUUID,
  merge,
  resolveTaxDisplay,
} from './utils/helpers';
import { toPaymentFailure } from './utils/payment-failure';
import APIClient from './api-client';
import sessionService, {
  type SessionParams,
} from './shared/services/session-service';
import { enqueueForOrder } from './shared/services/order-queue';
import {
  APPLE_PAY_COLLECTING_EMAIL_OPTIONS,
  DEFAULT_BUTTONS_OPTIONS,
  DEFAULT_PAYMENT_METHOD_ORDER,
  DEFAULTS,
  EVENTS,
  ORDER_STATUS_POLL_ATTEMPTS,
  ORDER_STATUS_POLL_INTERVAL_MS,
  PENDING_ORDER_POLL_ATTEMPTS,
  PENDING_ORDER_POLL_INTERVAL_MS,
  REDIRECT_CLOSED_POLL_ATTEMPTS,
  REDIRECT_CLOSED_POLL_INTERVAL_MS,
} from './constants';
import {
  APIError,
  CheckoutError,
  ConfigurationError,
  PaymentMethodUnavailableError,
} from './errors';
import {
  type CheckoutConfigWithCallbacks,
  type PaymentPendingInfo,
  type PaymentResult,
  type CheckoutState,
  type BillingCardOptions,
  CardInputSelectors,
  CardInputElementsWithButton,
  PaymentButtonSelectors,
  PaymentButtonElements,
  CheckoutOptions,
  PaymentProcessResult,
} from './types';
import type {
  OnResumeSuccess,
  OnResumeSuccessHandler,
  OnTokenizeSuccess,
  OnTokenizeSuccessHandler,
} from '@primer-io/checkout-web';
import { PaymentMethod } from './enums';
import type { CardSessionFieldConfig, Skin, SkinFactory } from './skins/types';
import { isTemplateSkin } from './skins/template-names';
import { renderLoader, hideLoader } from './assets/loader/loader';
import type {
  CheckoutRenderOptions,
  CreateClientSessionResponse,
  DisplayLocaleOptions,
  InitMethodCallbacks,
  MetadataType,
  PaymentStartedInfo,
  TaxInfo,
  TaxRecalculationResponse,
  CheckoutTexts,
} from './types';
import { loadStripe } from '@stripe/stripe-js/pure';
import { renderError } from './assets/error/error';
import { loadAirwallexDeviceFingerprint } from './utils/airwallex-loader';
import { startUnhandledErrorTelemetry } from './utils/unhandled-error-telemetry';
import { resolveTexts } from './texts';
import {
  claimRedirectReturn,
  clearRedirectOrder,
  releaseRedirectReturn,
  saveRedirectOrder,
} from './redirect-return';

type CachedClientSessionResponse = CreateClientSessionResponse & {
  radarSessionId?: Promise<string>;
  airwallexDeviceId?: Promise<string>;
};

interface CheckoutEventMap {
  [EVENTS.SUCCESS]: PaymentResult;
  [EVENTS.ERROR]:
    | [Error | unknown | undefined]
    | [Error | unknown | undefined, PaymentMethod];
  [EVENTS.STATUS_CHANGE]: [CheckoutState, CheckoutState];
  [EVENTS.DESTROY]: void;
  [EVENTS.INPUT_ERROR]: { name: keyof CardInputSelectors; error: string };
  [EVENTS.METHOD_RENDER]: PaymentMethod;
  [EVENTS.METHOD_RENDER_ERROR]: PaymentMethod;
  [EVENTS.LOADER_CHANGE]: boolean;
  [EVENTS.START_PURCHASE]: [PaymentMethod, PaymentStartedInfo];
  [EVENTS.PURCHASE_FAILURE]: Error | unknown | undefined;
  [EVENTS.PURCHASE_COMPLETED]: void;
  [EVENTS.PURCHASE_CANCELLED]: void;
  [EVENTS.PURCHASE_PENDING]: PaymentPendingInfo;
  [EVENTS.METHODS_AVAILABLE]: [PaymentMethod[]];
  [EVENTS.TAX_CHANGE]: TaxInfo;
  [EVENTS.TAX_PENDING]: void;
}

export const TAX_RECALC_DEBOUNCE_MS = 600;

export interface CheckoutGroup {
  session(params: SessionParams): Promise<CreateClientSessionResponse>;
  renewSession(params: SessionParams): Promise<CreateClientSessionResponse>;
  updatePrice(
    newPriceId: string,
    clientMetadata?: MetadataType,
    displayLocale?: DisplayLocaleOptions
  ): Promise<void>;
  scheduleTaxRecalc(): void;
  flushTaxRecalc(): Promise<void>;
  release(checkout: CheckoutInstance): void;
  endRedirectAttempts(starter: CheckoutInstance): void;
}

const PAYMENT_CALLBACK_EVENTS = {
  onPaymentStarted: EVENTS.START_PURCHASE,
  onPaymentFail: EVENTS.PURCHASE_FAILURE,
  onPaymentCancel: EVENTS.PURCHASE_CANCELLED,
  onLoaderChange: EVENTS.LOADER_CHANGE,
  onMethodsAvailable: EVENTS.METHODS_AVAILABLE,
  onRenderError: EVENTS.METHOD_RENDER_ERROR,
} as const;

type PaymentCallback = keyof typeof PAYMENT_CALLBACK_EVENTS;

type OrderSettlement = 'succeeded' | 'processing';
type OrderOutcome = OrderSettlement | 'failed';
// 'unanswered': the last request got no answer, so an order reported processing earlier may be paid by now.
type OrderPollResult = OrderSettlement | 'unanswered';
type OrderSettlementHandlers = {
  /** The order has its final outcome; runs before the host hears it, as the host may destroy the checkout then. */
  onOutcome?: () => void;
  onPaid?: () => void;
  finish: () => void;
  releaseLoader: () => void;
};

/**
 * One payment being settled. Every request about it holds this object, not the checkout's current order: an answer
 * that arrives after the payment has ended must not touch the next one, even on the same order id.
 */
interface OrderSettling {
  readonly orderId: string;
  readonly handlers: OrderSettlementHandlers;
  isPending: boolean;
  isSettled: boolean;
  check?: Promise<OrderOutcome>;
}

/** The order the closed-page check polls was cancelled: for the buyer that is a payment not completed. */
function isCancelledOrder(error: unknown): boolean {
  const response = (error as APIError | undefined)?.response as
    | { data?: { checkout_status?: string } }
    | undefined;
  return (
    error instanceof APIError && response?.data?.checkout_status === 'cancelled'
  );
}

/**
 * Card and iDEAL charge the amount of our client session, so a pending tax recalc must land first; wallets
 * authorize the amount their sheet showed.
 */
function chargesSessionAmount(method: PaymentMethod | undefined): boolean {
  return (
    method === PaymentMethod.PAYMENT_CARD ||
    method === PaymentMethod.ADYEN_IDEAL
  );
}

class CheckoutInstance extends EventEmitter<CheckoutEventMap> {
  id: string;
  orgId: string;
  baseUrl?: string;
  region?: string;
  checkoutConfig: CheckoutConfigWithCallbacks;
  private isDisabledByHost = false;
  private paymentCallbacks: Pick<CheckoutConfigWithCallbacks, PaymentCallback>;
  callbacks: {
    onSuccess?: (result: PaymentResult) => void;
    onPending?: (info: PaymentPendingInfo) => void;
    onError?: (error: Error) => void;
    onStatusChange?: (
      newState: CheckoutState,
      oldState?: CheckoutState
    ) => void;
    onDestroy?: () => void;
  };
  state: CheckoutState;
  orderId: string | null;
  clientToken: string | null;
  primerWrapper: PrimerWrapper | PrimerCheckoutWrapper;
  private primerSdkChoice?: Promise<PrimerSdkChoice>;
  private isPrimerSdkPicked = false;
  isDestroyed: boolean;
  private settling?: OrderSettling;
  apiClient: APIClient;
  private counter: number = 0;
  private cachedSessionResponse: CachedClientSessionResponse | null = null;
  isCollectingApplePayEmail: boolean;
  cardEmailAddress?: string;
  cardCountryCode?: string;
  cardPostalCode?: string;
  private taxRecalcDebounce?: ReturnType<typeof setTimeout>;
  // A wallet sheet shows the amount from the moment it opens, while the checkout is in processing only once the
  // shopper approves it.
  private isPaymentAttemptOpen = false;
  private taxRecalcSeq = 0;
  private deferredReturnMethod?: { method?: PaymentMethod };
  private isSwitchingPrice = false;
  private lastTaxInfo?: TaxInfo;
  private onAmountChange?: (
    amount: { value: number; currency: string } | null
  ) => void;
  private onTextsChange?: (texts: CheckoutTexts) => void;
  private activePaymentMethodType?: PaymentMethod;
  // The buyer was sent to a bank's page (iDEAL) and has not come back through it yet.
  private isAwaitingRedirect = false;
  // Bumped whenever the redirect attempt ends another way (return through the bank's page, a new attempt, a
  // failure, destroy): a closed-page check started before then must not report on it.
  private redirectAttempt = 0;
  // The order a closed-page check found paid: a return through the bank's page arriving later must not pay it again.
  private redirectPaidOrderId?: string;
  // WebKit allows one ApplePaySession per page: a second tap while the sheet is
  // still opening throws InvalidAccessError, but Primer asks to start first.
  private isApplePaySheetOpen = false;
  private shouldApplySessionCardholderNameConfig: boolean;
  private cardSessionFieldConfig: CardSessionFieldConfig = {};
  private isTelemetryEnabled = false;
  private loadReportTarget?: LoadReportTarget;
  private loadReportedMethods = new Set<string>();
  private loadPendingMethod?: PaymentMethod;
  private telemetryCleanup: (() => void) | null = null;
  private telemetryPaymentMethod?: PaymentMethod;
  private readonly group?: CheckoutGroup;
  private hasEnteredAddress = false;

  constructor(config: {
    orgId: string;
    baseUrl?: string;
    region?: string;
    checkoutConfig: CheckoutConfigWithCallbacks;
    group?: CheckoutGroup;
    loadReport?: { entry: LoadReportEntry; startedAt: number };
  }) {
    super();
    this.group = config.group;
    this.id = generateId('checkout_');
    this.orgId = config.orgId;
    this.baseUrl = config.baseUrl;
    this.region = config.region;
    this.checkoutConfig = { ...config.checkoutConfig };
    if (config.loadReport) {
      this.loadReportTarget = {
        orgId: this.orgId,
        baseUrl: this.baseUrl,
        clientMetadata: this.checkoutConfig.clientMetadata,
        ...config.loadReport,
      };
    }

    this.callbacks = {
      onSuccess: this.checkoutConfig.onSuccess,
      onPending: this.checkoutConfig.onPending,
      onError: this.checkoutConfig.onError,
      onStatusChange: this.checkoutConfig.onStatusChange,
      onDestroy: this.checkoutConfig.onDestroy,
    };

    delete this.checkoutConfig?.onSuccess;
    delete this.checkoutConfig?.onPending;
    delete this.checkoutConfig?.onError;
    delete this.checkoutConfig?.onStatusChange;
    delete this.checkoutConfig?.onDestroy;
    this.paymentCallbacks = {};
    for (const key of Object.keys(
      PAYMENT_CALLBACK_EVENTS
    ) as PaymentCallback[]) {
      if (this.checkoutConfig[key]) {
        (this.paymentCallbacks as Record<string, unknown>)[key] =
          this.checkoutConfig[key];
      }
      delete this.checkoutConfig[key];
    }

    this.state = 'initializing';
    this.orderId = null;
    this.clientToken = null;
    this.primerWrapper = new PrimerWrapper();
    this.isDestroyed = false;
    this.cardEmailAddress = this.checkoutConfig.customer.email;
    this.shouldApplySessionCardholderNameConfig =
      this.checkoutConfig.card?.cardholderName?.required === undefined;
    this.apiClient = new APIClient({
      baseUrl: this.baseUrl || DEFAULTS.BASE_URL,
      orgId: this.orgId,
      timeout: DEFAULTS.REQUEST_TIMEOUT,
      retryAttempts: DEFAULTS.RETRY_ATTEMPTS,
    });

    this._setupCallbackBridges();
  }

  _setupCallbackBridges() {
    if (this.callbacks.onSuccess) {
      this.on(EVENTS.SUCCESS, this.callbacks.onSuccess);
    }
    if (this.callbacks.onPending) {
      this.on(EVENTS.PURCHASE_PENDING, this.callbacks.onPending);
    }
    if (this.callbacks.onError) {
      this.on(EVENTS.ERROR, this.callbacks.onError);
    }
    if (this.callbacks.onStatusChange) {
      this.on(EVENTS.STATUS_CHANGE, this.callbacks.onStatusChange);
    }
    if (this.callbacks.onDestroy) {
      this.on(EVENTS.DESTROY, this.callbacks.onDestroy);
    }
    for (const [key, handler] of Object.entries(this.paymentCallbacks)) {
      this.on(
        PAYMENT_CALLBACK_EVENTS[key as PaymentCallback],
        handler as (...args: unknown[]) => void
      );
    }
  }

  removeAllListeners(): this {
    return super.removeAllListeners();
  }

  async initialize(): Promise<this> {
    try {
      // The loader is prepended to the integrator's container, so structural selectors must resolve before it.
      const customElements = this.resolveCustomSelectorElements();
      this.showInitializingLoader();
      this._setState('initializing');

      await this.createSession();
      await this._initializePrimerCheckout(customElements);
      this._setState('ready');
      if (this.isTaxEnabled()) {
        this.emitSessionTaxEstimate();
      }
      this.startUnhandledTelemetry();
      this.checkoutConfig?.onInitialized?.();
      void this.resumeRedirectReturn();
      return this;
    } catch (error) {
      this._setState('error');
      renderError(this.checkoutConfig.container, error?.response?.req_id);
      this.emit(EVENTS.ERROR, error as Error);
      throw error;
    } finally {
      this.hideInitializingLoader();
    }
  }

  private handleInputChange = (
    inputName: keyof CardInputSelectors,
    error: string | null
  ) => {
    this.emit(EVENTS.INPUT_ERROR, { name: inputName, error });
  };

  private sessionParams() {
    return {
      orgId: this.orgId,
      baseUrl: this.baseUrl,
      priceId: this.checkoutConfig.priceId,
      externalId: this.checkoutConfig.customer.externalId,
      email: this.checkoutConfig.customer.email,
      region: this.region,
      clientMetadata: this.checkoutConfig.clientMetadata,
      countryCode: this.checkoutConfig.customer.countryCode,
      displayCurrency: this.checkoutConfig.displayCurrency,
      displayCountry: this.checkoutConfig.displayCountry,
      sessionScope: this.checkoutConfig.sessionScope,
      integration: 'primer' as const,
    };
  }

  private async createSession() {
    const response = this.group
      ? await this.group.session(this.sessionParams())
      : await sessionService.createSession(this.sessionParams());
    this.useSession(response);

    if (
      this.cachedSessionResponse?.data?.primer_sdk === 'checkout' &&
      !this.isPrimerSdkPicked
    ) {
      // Primer Checkout loads while the skin is drawn; a failure is handled where the wrapper is picked.
      this.primerSdkChoice = choosePrimerSdk(this.orgId);
      this.primerSdkChoice.catch(() => undefined);
    }
  }

  private async pickPrimerWrapper() {
    const choice = await this.primerSdkChoice;
    if (!choice || this.isPrimerSdkPicked) {
      return;
    }
    if (this.isDestroyed) {
      throw new CheckoutError('Checkout was destroyed while it was loading');
    }
    this.isPrimerSdkPicked = true;
    if (choice.fallbackCode && this.loadReportTarget) {
      reportPrimerFallback(this.loadReportTarget, choice.fallbackCode);
    }
    // Primer Checkout is what brings the buyer back from the bank in the whole tab, so its stand-in has no iDEAL.
    this.primerWrapper =
      choice.sdk === 'checkout'
        ? new PrimerCheckoutWrapper(this.primerCheckoutHooks())
        : new PrimerWrapper([PaymentMethod.ADYEN_IDEAL]);
  }

  private useSession(response: CreateClientSessionResponse) {
    const sessionResponse = response as CachedClientSessionResponse;
    if (response.data?.stripe_public_key && !sessionResponse.radarSessionId) {
      const stripePublicKey = response.data.stripe_public_key;
      sessionResponse.radarSessionId = loadStripe(stripePublicKey)
        .then(stripe =>
          stripe
            ? stripe
                .createRadarSession()
                .then(session => session?.radarSession?.id || '')
                .catch(() => '')
            : ''
        )
        .catch(() => '');
    }
    if (
      response.data?.airwallex_risk_enabled &&
      !sessionResponse.airwallexDeviceId
    ) {
      const isLivemode = response.data?.is_livemode;
      const deviceId = generateUUID();
      sessionResponse.airwallexDeviceId = loadAirwallexDeviceFingerprint(
        deviceId,
        isLivemode
      )
        .then(() => deviceId)
        .catch(() => deviceId);
    }

    this.cachedSessionResponse = sessionResponse;
    this.isTelemetryEnabled = !!sessionResponse.data?.sdk_telemetry_enabled;
    this.isCollectingApplePayEmail =
      !!sessionResponse.data?.collect_apple_pay_email;
    this.applySessionCardFieldConfig(sessionResponse);

    const sessionData = this.apiClient.processSessionResponse(sessionResponse);
    this.orderId = sessionData.orderId;
    this.clientToken = sessionData.clientToken;
  }

  /**
   * Primer locks a client session once a payment of it waits at the bank: any later payment in it is refused. The
   * checkout gets a new session, with its own order, and Primer Checkout moves to it in place, so the buyer can pay
   * again on the same page. After a failed renewal the session still counts as locked, and the next payment is stopped
   * to repeat it (`onSessionLocked`).
   */
  private async renewPrimerSession() {
    const primerWrapper = this.primerWrapper as PrimerCheckoutWrapper;
    try {
      await primerWrapper.renewSession(async () => {
        let session: CreateClientSessionResponse;
        if (this.group) {
          session = await this.group.renewSession(this.sessionParams());
        } else {
          sessionService.invalidate(this.sessionParams());
          session = await sessionService.createSession(this.sessionParams());
        }
        const { clientToken } = this.apiClient.processSessionResponse(session);
        return { session, clientToken };
      });
      if (!this.isDestroyed && this.isTaxEnabled()) {
        this.scheduleTaxRecalc();
      }
    } catch (error) {
      console.warn(
        '[funnelfox-billing] Primer client session renewal failed',
        error
      );
    }
  }

  private primerCheckoutHooks(): PrimerCheckoutHooks {
    // The loader is taken when the payment is really processed, as in the legacy flow: on the card submit, and for
    // a wallet only after the shopper approves the sheet. A cancelled sheet never takes it.
    let paymentInFlight = false;
    const takeLoader = () => {
      if (!paymentInFlight) {
        paymentInFlight = true;
        this.onLoaderChangeWithRace(true);
        this._setState('processing');
      }
    };
    const releaseLoader = () => {
      if (paymentInFlight) {
        paymentInFlight = false;
        this.onLoaderChangeWithRace(false);
      }
    };
    const finish = () => {
      this.isPaymentAttemptOpen = false;
      if (this.isDestroyed) {
        return;
      }
      releaseLoader();
      this._setState('ready');
      this.resumeDeferredReturn();
    };
    // Destroying this instance clears its order, while Primer still asks it to approve the payment it started.
    let attemptOrder: { orderId: string; clientToken: string } | undefined;
    let attemptMethod: PaymentMethod | undefined;
    // Only the attempt that saved the order for the bank return may drop it: a refused attempt next to it must not.
    let redirectOrderId: string | undefined;
    const dropRedirectOrder = () => {
      if (redirectOrderId) {
        clearRedirectOrder(redirectOrderId);
        redirectOrderId = undefined;
      }
    };
    return {
      beforePayment: async method => {
        if (this.settling) {
          throw new CheckoutError(
            'The previous payment is still processing. Please check back later.'
          );
        }
        attemptOrder = {
          orderId: this.orderId as string,
          clientToken: this.clientToken as string,
        };
        attemptMethod = method;
        this.isPaymentAttemptOpen = true;
        this.activePaymentMethodType = method;
        this.emit(EVENTS.ERROR, undefined);
        this.emit(EVENTS.START_PURCHASE, method, { orderId: this.orderId });
        // The amount is final once Primer opens the attempt: an approve after a change gets a conflict.
        if (chargesSessionAmount(method)) {
          takeLoader();
          await this.flushTaxRecalc();
        }
      },
      approve: async (paymentAttemptId, isCurrent) => {
        takeLoader();
        const [radarSessionId, airwallexDeviceId] = await Promise.all([
          this.cachedSessionResponse?.radarSessionId,
          this.cachedSessionResponse?.airwallexDeviceId,
        ]);
        const response = await this.apiClient.approvePayment({
          orderId: attemptOrder?.orderId ?? (this.orderId as string),
          paymentAttemptId,
          clientToken:
            attemptOrder?.clientToken ?? (this.clientToken as string),
          email: this.getPaymentEmailAddress(),
          countryCode: this.getPaymentCountryCode(),
          postalCode: this.getPaymentPostalCode(),
          clientMetadata: { radarSessionId, airwallexDeviceId },
        });
        // A retry after a decline pays a new order.
        if (response.data?.order_id && isCurrent()) {
          this.orderId = response.data.order_id;
        }
        this.apiClient.processPaymentResponse(response);
        // On mobile Primer leaves the page for the bank's one; the page the buyer comes back to finishes this order.
        if (attemptMethod === PaymentMethod.ADYEN_IDEAL && isCurrent()) {
          redirectOrderId = this.orderId as string;
          saveRedirectOrder(this.orgId, redirectOrderId);
        }
        return redirectOrderId;
      },
      onSuccess: () => {
        dropRedirectOrder();
        void this.settleOrder({ finish, releaseLoader });
      },
      onFailure: async (approvalError, paymentCreated) => {
        dropRedirectOrder();
        if (this.isDestroyed) {
          return;
        }
        // A payment refused while an order is unsettled must not unlock the checkout for another attempt.
        if (this.settling) {
          if (approvalError) {
            this.emit(EVENTS.PURCHASE_FAILURE, toPaymentFailure(approvalError));
          }
          return;
        }
        // Primer tells the browser only a generic failure. A payment it created is settled by Billing, which may
        // still report it as processing, so its outcome comes from our order, as after a success. Without a payment
        // nothing can settle, and our order only adds the decline reason when it has one.
        if (!approvalError && paymentCreated) {
          await this.settleOrder({ finish, releaseLoader });
          return;
        }
        const endedAttempt = attemptOrder;
        let failure = approvalError;
        if (!failure) {
          try {
            this.apiClient.processPaymentResponse(await this.syncOrderStatus());
          } catch (error) {
            failure = error;
          }
        }
        this.emit(EVENTS.PURCHASE_FAILURE, toPaymentFailure(failure));
        // The integration has to change its markup, so it hears about this like any other setup error.
        if (failure instanceof ConfigurationError) {
          this.emit(EVENTS.ERROR, failure);
        }
        // The buyer may have started the next payment meanwhile: the loader and the state are its own now.
        if (attemptOrder === endedAttempt) {
          finish();
        }
      },
      onSessionRenewed: session => {
        this.useSession(session as CreateClientSessionResponse);
      },
      onCancel: bankOrderId => {
        dropRedirectOrder();
        if (bankOrderId) {
          // Another instance may have started the payment and be gone by now.
          clearRedirectOrder(bankOrderId);
          this.orderId = bankOrderId;
          this.isPaymentAttemptOpen = true;
          takeLoader();
          void this.settleClosedBankPage(finish, releaseLoader);
          return;
        }
        this.emit(EVENTS.PURCHASE_CANCELLED);
        finish();
      },
      onRefused: error => {
        this.emit(EVENTS.PURCHASE_FAILURE, toPaymentFailure(error));
      },
      onSessionLocked: () => {
        const lockedOrderId = this.orderId;
        this.isPaymentAttemptOpen = true;
        takeLoader();
        void this.renewPrimerSession().then(() => {
          if (!this.isDestroyed) {
            this.emitPaymentNotCompleted(lockedOrderId);
          }
          finish();
        });
      },
      isActive: () => !this.isDestroyed,
    };
  }

  /**
   * The buyer is back from the bank's page with the payment Primer took them there for. The checkout of this page
   * keeps its own session for another attempt; that payment is finished on Primer's side and settled as our order.
   * In a method group only the iDEAL method resumes it, and the group's other methods wait for its outcome.
   */
  private async resumeRedirectReturn(method?: PaymentMethod) {
    const primerWrapper = this.primerWrapper;
    if (
      this.isDestroyed ||
      !(primerWrapper instanceof PrimerCheckoutWrapper) ||
      (method && method !== PaymentMethod.ADYEN_IDEAL)
    ) {
      return;
    }
    // Its own payment keeps `orderId` until the outcome; a paid one leaves the return to the next checkout.
    if (this.isPaymentAttemptOpen || this.settling) {
      this.deferredReturnMethod = { method };
      return;
    }
    const redirectReturn = claimRedirectReturn(this.orgId, this, () => {
      void this.resumeRedirectReturn(method);
    });
    if (!redirectReturn) {
      return;
    }
    const sessionOrderId = this.orderId;
    this.orderId = redirectReturn.orderId;
    this.isPaymentAttemptOpen = true;
    primerWrapper.holdPayments(true);
    this.onLoaderChangeWithRace(true);
    this._setState('processing');
    let loaderShown = true;
    const releaseLoader = () => {
      if (loaderShown) {
        loaderShown = false;
        this.onLoaderChangeWithRace(false);
      }
    };
    const finish = () => {
      this.isPaymentAttemptOpen = false;
      if (this.isDestroyed) {
        return;
      }
      // The next attempt pays the order of this page's session, not the one the bank declined.
      this.orderId = sessionOrderId;
      primerWrapper.holdPayments(false);
      releaseLoader();
      this._setState('ready');
    };
    try {
      await primerWrapper.resumeRedirectPayment(
        redirectReturn.clientToken,
        this.getCheckoutOptions({})
      );
    } catch {
      // Billing settles the order from the webhook even when Primer Checkout could not resume it here.
    }
    if (this.isDestroyed) {
      this.isPaymentAttemptOpen = false;
      releaseRedirectReturn(this, false);
      return;
    }
    await this.settleOrder({
      // A pending order keeps the return, so a reload resumes it again.
      onOutcome: () => releaseRedirectReturn(this, true),
      onPaid: () => primerWrapper.blockPayments(),
      finish,
      releaseLoader,
    });
    if (this.isDestroyed) {
      releaseRedirectReturn(this, false);
    }
  }

  private resumeDeferredReturn() {
    const deferred = this.deferredReturnMethod;
    if (deferred) {
      this.deferredReturnMethod = undefined;
      // The host may be destroying this checkout in the callback of the payment that ended.
      setTimeout(() => void this.resumeRedirectReturn(deferred.method), 0);
    }
  }

  /**
   * Primer Checkout reports the bank's popup closed as a cancel, while the payment it created waits at the bank. The
   * buyer may have paid just before closing it, so Billing is asked briefly, and the session's other methods wait
   * for the answer; an unpaid attempt ends as not completed and the buyer can pay again.
   */
  private async settleClosedBankPage(
    finish: () => void,
    releaseLoader: () => void
  ) {
    const primerWrapper = this.primerWrapper as PrimerCheckoutWrapper;
    const closedOrderId = this.orderId as string;
    const outcome = await this.checkClosedBankPage(closedOrderId);
    if (this.isDestroyed) {
      this.isPaymentAttemptOpen = false;
      return;
    }
    if (outcome === 'unanswered') {
      await this.watchPendingOrder(
        this.startSettling(closedOrderId, {
          onPaid: () => primerWrapper.unlockSession(),
          finish: () => {
            void this.renewPrimerSession().then(finish);
          },
          releaseLoader,
        })
      );
      return;
    }
    if (outcome === 'succeeded') {
      primerWrapper.unlockSession();
      this.completeOrder(closedOrderId);
      releaseLoader();
      return;
    }
    if (outcome === 'not_completed') {
      await this.renewPrimerSession();
      if (this.isDestroyed) {
        this.isPaymentAttemptOpen = false;
        return;
      }
      this.emitPaymentNotCompleted(closedOrderId);
    } else {
      const failure = toPaymentFailure(outcome.error, closedOrderId);
      if (primerWrapper.needsNewSession) {
        await this.renewPrimerSession();
        if (this.isDestroyed) {
          this.isPaymentAttemptOpen = false;
          return;
        }
      } else {
        primerWrapper.unlockSession();
      }
      this.emit(EVENTS.PURCHASE_FAILURE, failure);
    }
    finish();
  }

  private async checkClosedBankPage(
    orderId: string
  ): Promise<
    'succeeded' | 'not_completed' | 'unanswered' | { error: unknown }
  > {
    try {
      const status = await this.waitForOrder(
        orderId,
        REDIRECT_CLOSED_POLL_ATTEMPTS,
        REDIRECT_CLOSED_POLL_INTERVAL_MS
      );
      return status === 'processing' ? 'not_completed' : status;
    } catch (error: unknown) {
      if (isCancelledOrder(error)) {
        return 'not_completed';
      }
      return { error };
    }
  }

  /** Syncs the order from Primer, so the purchase exists before the host reacts and does not wait for the webhook. */
  private syncOrderStatus(orderId = this.orderId as string) {
    return this.apiClient.orderStatus({ orderId });
  }

  private startSettling(
    orderId: string,
    handlers: OrderSettlementHandlers
  ): OrderSettling {
    const settling = { orderId, handlers, isPending: false, isSettled: false };
    this.settling = settling;
    return settling;
  }

  /**
   * Primer reports success once the processor accepts the payment, but the purchase is ours only when Billing
   * confirms it. An order Billing has not settled in time is reported as pending, never as success: it can still go
   * through, so the checkout stays locked behind the loader and keeps watching the order. Running out of polls is
   * not an outcome: the order stays pending until `checkOrderStatus` finds it settled.
   */
  private async settleOrder(
    handlers: OrderSettlementHandlers
  ): Promise<OrderOutcome> {
    const settling = this.startSettling(this.orderId as string, handlers);
    const status = await this.watchOrder(
      settling,
      ORDER_STATUS_POLL_ATTEMPTS,
      ORDER_STATUS_POLL_INTERVAL_MS
    );
    if (this.isDestroyed) {
      this.isPaymentAttemptOpen = false;
      return status;
    }
    if (status !== 'processing') {
      return status;
    }
    return this.watchPendingOrder(settling);
  }

  private watchPendingOrder(settling: OrderSettling): Promise<OrderOutcome> {
    settling.isPending = true;
    this.emit(EVENTS.PURCHASE_PENDING, { orderId: settling.orderId });
    return this.watchOrder(
      settling,
      PENDING_ORDER_POLL_ATTEMPTS,
      PENDING_ORDER_POLL_INTERVAL_MS
    );
  }

  private async watchOrder(
    settling: OrderSettling,
    attempts: number,
    intervalMs: number
  ): Promise<OrderOutcome> {
    let status: OrderSettlement;
    try {
      const result = await this.waitForOrder(
        settling.orderId,
        attempts,
        intervalMs,
        () => settling.isSettled
      );
      status = result === 'unanswered' ? 'processing' : result;
    } catch (error) {
      // The background watch and checkOrderStatus can both see the order settle; only the first one reports it.
      if (!settling.isSettled) {
        this.reportOrderFailure(error, settling);
      }
      return 'failed';
    }
    if (settling.isSettled) {
      return status;
    }
    if (this.isDestroyed || status === 'processing') {
      return 'processing';
    }
    this.endSettling(settling);
    settling.handlers.onOutcome?.();
    settling.handlers.onPaid?.();
    this.completeOrder(settling.orderId);
    settling.handlers.releaseLoader();
    return 'succeeded';
  }

  /**
   * Asks Billing once more about an order reported as pending. A settled order is reported through the usual
   * success or failure callbacks; an order still processing stays pending.
   */
  async checkOrderStatus(): Promise<OrderOutcome> {
    const settling = this.settling;
    if (!settling?.isPending) {
      throw new CheckoutError('No payment is waiting for confirmation');
    }
    if (!settling.check) {
      settling.check = this.watchOrder(settling, 1, 0).finally(() => {
        settling.check = undefined;
      });
    }
    return settling.check;
  }

  /**
   * The buyer closed the bank's page without coming back through it. They may have paid just before closing it,
   * so Billing is asked briefly; an unpaid attempt ends as not completed and the buyer can pay again.
   */
  private async handleRedirectClosed() {
    const attempt = this.redirectAttempt;
    const isSuperseded = () =>
      this.isDestroyed || attempt !== this.redirectAttempt;
    this.onLoaderChangeWithRace(true);
    this._setState('processing');
    try {
      const status = await this.waitForOrder(
        this.orderId as string,
        REDIRECT_CLOSED_POLL_ATTEMPTS,
        REDIRECT_CLOSED_POLL_INTERVAL_MS,
        isSuperseded
      );
      if (isSuperseded()) {
        return;
      }
      if (status === 'succeeded') {
        this.redirectPaidOrderId = this.orderId ?? undefined;
        this.completeOrder(this.orderId as string);
        return;
      }
      this.emitPaymentNotCompleted();
    } catch (error: unknown) {
      if (isSuperseded()) {
        return;
      }
      if (isCancelledOrder(error)) {
        this.emitPaymentNotCompleted();
      } else {
        this.emit(
          EVENTS.PURCHASE_FAILURE,
          toPaymentFailure(error, this.orderId)
        );
      }
    } finally {
      this.onLoaderChangeWithRace(false);
      // Also when superseded by a failure callback, which leaves the state alone; a resume that took over holds the
      // loader and sets the state itself.
      if (
        !this.isDestroyed &&
        this.counter === 0 &&
        this.state === 'processing'
      ) {
        this._setState('ready');
      }
    }
  }

  private emitPaymentNotCompleted(orderId = this.orderId) {
    this.emit(
      EVENTS.PURCHASE_FAILURE,
      toPaymentFailure(
        new Error(resolveTexts(this.checkoutConfig.texts).paymentNotCompleted),
        orderId
      )
    );
  }

  /**
   * The redirect attempt ended some other way: forget it and drop a closed-page check still running for it.
   * @internal Also called by the method group when another of its methods starts paying the shared order.
   */
  endRedirectAttempt() {
    this.isAwaitingRedirect = false;
    this.redirectAttempt += 1;
  }

  private endSettling(settling: OrderSettling) {
    settling.isSettled = true;
    if (this.settling === settling) {
      this.settling = undefined;
    }
  }

  private completeOrder(orderId: string) {
    this.isPaymentAttemptOpen = false;
    this._setState('completed');
    this.emit(EVENTS.SUCCESS, {
      orderId,
      status: 'succeeded',
    });
  }

  private reportOrderFailure(error: unknown, settling: OrderSettling) {
    this.endSettling(settling);
    if (this.isDestroyed) {
      return;
    }
    settling.handlers.onOutcome?.();
    this.emit(EVENTS.PURCHASE_FAILURE, toPaymentFailure(error));
    settling.handlers.finish();
  }

  /** Polls the order; a failed or cancelled order throws its decline. */
  private async waitForOrder(
    orderId: string,
    attempts: number,
    intervalMs: number,
    isSuperseded: () => boolean = () => false
  ): Promise<OrderPollResult> {
    let isLastPollAnswered = false;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (attempt > 1) {
        await new Promise(resolve => setTimeout(resolve, intervalMs));
      }
      if (this.isDestroyed || isSuperseded()) {
        return 'processing';
      }
      isLastPollAnswered = false;
      let response;
      try {
        response = await this.syncOrderStatus(orderId);
      } catch {
        continue;
      }
      if (response.status !== 'success') {
        continue;
      }
      isLastPollAnswered = true;
      if (this.apiClient.processPaymentResponse(response).type === 'success') {
        return 'succeeded';
      }
    }
    return isLastPollAnswered ? 'processing' : 'unanswered';
  }

  private applySessionCardFieldConfig(
    response: CreateClientSessionResponse
  ): void {
    const cardConfig = {
      ...(this.checkoutConfig.card || {}),
    } as BillingCardOptions;

    if (
      cardConfig.emailAddress?.visible === undefined &&
      response.data?.show_email_field !== undefined
    ) {
      cardConfig.emailAddress = {
        ...cardConfig.emailAddress,
        visible: response.data.show_email_field,
      };
    }

    if (
      this.shouldApplySessionCardholderNameConfig &&
      response.data?.show_cardholder_name_field !== undefined
    ) {
      cardConfig.cardholderName = {
        ...cardConfig.cardholderName,
        required: response.data.show_cardholder_name_field,
      };
    }

    const countryFieldOverrides = this.normalizeCountryFieldOverrides(
      response.data?.country_field_overrides
    );
    const detectedCountryCode =
      this.normalizeCountryCode(response.data?.detected_country_code) ||
      this.cardCountryCode;

    this.cardSessionFieldConfig = {
      ...this.cardSessionFieldConfig,
      showCountrySelector:
        response.data?.show_country_selector_field ??
        this.cardSessionFieldConfig.showCountrySelector,
      showPostalCode:
        response.data?.show_postal_code_field ??
        this.cardSessionFieldConfig.showPostalCode,
      detectedCountryCode:
        detectedCountryCode || this.cardSessionFieldConfig.detectedCountryCode,
      validCountries:
        response.data?.valid_countries ||
        this.cardSessionFieldConfig.validCountries,
      countryFieldOverrides:
        countryFieldOverrides ||
        this.cardSessionFieldConfig.countryFieldOverrides,
    };

    if (Object.keys(cardConfig).length > 0) {
      this.checkoutConfig.card = cardConfig;
    }

    this.cardCountryCode =
      this.cardSessionFieldConfig.detectedCountryCode || this.cardCountryCode;
    if (!this.isPostalCodeVisible()) {
      this.cardPostalCode = undefined;
    }
  }

  private getPrimerCardConfig() {
    const cardConfig = {
      ...(this.checkoutConfig.card || {}),
    } as BillingCardOptions & {
      emailAddress?: unknown;
      [key: string]: unknown;
    };
    delete cardConfig.emailAddress;
    return Object.keys(cardConfig).length
      ? (cardConfig as CheckoutOptions['card'])
      : undefined;
  }

  private getPaymentEmailAddress = () => {
    if (this.cardEmailAddress?.trim() === this.checkoutConfig.customer.email) {
      return undefined;
    }
    const email =
      this.cardEmailAddress?.trim() || this.checkoutConfig.customer.email;
    if (!email || !isValidEmail(email)) {
      return undefined;
    }
    const template = this.checkoutConfig.card?.emailAddress?.template;
    if (template?.includes('{{email}}')) {
      return template.replace(/\{\{email\}\}/g, email);
    }
    return email;
  };

  private mergeApplePayCollectingEmailOptions(
    checkoutOptions: CheckoutOptions
  ): CheckoutOptions {
    if (!this.isCollectingApplePayEmail) {
      return checkoutOptions;
    }

    const billingFields = Array.from(
      new Set([
        ...(checkoutOptions.applePay?.billingOptions
          ?.requiredBillingContactFields || []),
        ...(APPLE_PAY_COLLECTING_EMAIL_OPTIONS.billingOptions
          ?.requiredBillingContactFields || []),
      ])
    );
    const shippingFields = Array.from(
      new Set([
        ...(checkoutOptions.applePay?.shippingOptions
          ?.requiredShippingContactFields || []),
        ...(APPLE_PAY_COLLECTING_EMAIL_OPTIONS.shippingOptions
          ?.requiredShippingContactFields || []),
      ])
    );

    return merge(checkoutOptions, {
      applePay: {
        billingOptions: {
          requiredBillingContactFields: billingFields,
        },
        shippingOptions: {
          requiredShippingContactFields: shippingFields,
        },
      },
    }) as CheckoutOptions;
  }

  private handleCardInputValueChange = (
    inputName: 'emailAddress' | 'countryCode' | 'postalCode',
    value: string
  ) => {
    if (inputName === 'emailAddress') {
      this.cardEmailAddress = value?.trim() || undefined;
      return;
    }
    if (inputName === 'countryCode') {
      this.cardCountryCode = this.normalizeCountryCode(value);
      if (!this.isPostalCodeVisible()) {
        this.cardPostalCode = undefined;
      }
    } else if (inputName === 'postalCode') {
      this.cardPostalCode = value?.trim() || undefined;
    }
    this.hasEnteredAddress = true;
    if (this.isTaxEnabled()) {
      this.scheduleTaxRecalc();
    }
  };

  // Tax is driven by the tenant's tax_calculation_provider setting (surfaced as session.tax_enabled).
  // enableTax stays as a legacy host override only when the backend doesn't report the flag.
  private isTaxEnabled = (): boolean =>
    this.cachedSessionResponse?.data?.tax_enabled ??
    this.checkoutConfig.enableTax ??
    false;

  private getSessionTaxInfo = (): TaxInfo | undefined => {
    const data = this.cachedSessionResponse?.data;
    if (!data || data.amount_total == null) {
      return undefined;
    }
    return {
      amountTotal: data.amount_total,
      currency: data.currency ?? '',
      ...resolveTaxDisplay(data),
    };
  };

  private getSessionAmount = (): { value: number; currency: string } | null => {
    const data = this.cachedSessionResponse?.data;
    const value = data?.amount_total ?? data?.amount;
    if (value == null || !data?.currency) {
      return null;
    }
    return { value, currency: data.currency };
  };

  private emitTaxInfo = (info: TaxInfo) => {
    this.lastTaxInfo = info;
    this.checkoutConfig.onTaxChange?.(info);
    this.emit(EVENTS.TAX_CHANGE, info);
  };

  private emitSessionTaxEstimate = () => {
    const info = this.getSessionTaxInfo();
    if (info) {
      this.emitTaxInfo(info);
    }
  };

  private runTaxRecalc = async (): Promise<void> => {
    const orderId = this.orderId;
    const countryCode = this.getSelectedCountryCode();
    if (!orderId || !countryCode) {
      return;
    }
    const seq = ++this.taxRecalcSeq;
    try {
      const tax = await this.apiClient.recalculateTax({
        orderId,
        clientToken: this.cachedSessionResponse?.data?.client_token ?? '',
        countryCode,
        postalCode: this.cardPostalCode,
      });
      if (seq !== this.taxRecalcSeq) {
        return;
      }
      this.receiveTaxInfo({
        amountTotal: tax.amount_total,
        currency: tax.currency,
        ...resolveTaxDisplay(tax),
      });
    } catch (err) {
      if (seq !== this.taxRecalcSeq) {
        return;
      }
      this.receiveTaxError(err as Error);
    }
  };

  receiveTaxInfo = (info: TaxInfo) => {
    this.emitTaxInfo(info);
    this.onAmountChange?.({ value: info.amountTotal, currency: info.currency });
  };

  receiveTaxError = (err: Error) => {
    // Recalc failed for the new address; surface it instead of silently showing a stale total.
    console.warn('[funnelfox-billing] tax recalculation failed', err);
    if (this.lastTaxInfo) {
      this.emit(EVENTS.TAX_CHANGE, this.lastTaxInfo);
    }
    this.checkoutConfig.onTaxError?.(err);
  };

  notifyTaxPending = () => {
    this.checkoutConfig.onTaxPending?.();
    this.emit(EVENTS.TAX_PENDING);
  };

  restoreTaxInfo = () => {
    if (this.lastTaxInfo) {
      this.emitTaxInfo(this.lastTaxInfo);
    }
  };

  taxEnabled = (): boolean => this.isTaxEnabled();

  getTaxAddress = () => ({
    countryCode: this.getSelectedCountryCode(),
    postalCode: this.cardPostalCode,
    entered: this.hasEnteredAddress,
  });

  private canRecalcTax = (): boolean =>
    !!this.orderId && !!this.getSelectedCountryCode();

  private cancelTaxRecalc = () => {
    this.taxRecalcSeq++;
    if (this.taxRecalcDebounce) {
      clearTimeout(this.taxRecalcDebounce);
      this.taxRecalcDebounce = undefined;
    }
  };

  private scheduleTaxRecalc = () => {
    if (this.group) {
      this.group.scheduleTaxRecalc();
      return;
    }
    if (this.isSwitchingPrice) {
      return;
    }
    if (this.taxRecalcDebounce) {
      clearTimeout(this.taxRecalcDebounce);
      this.taxRecalcDebounce = undefined;
      if (!this.canRecalcTax() && this.lastTaxInfo) {
        this.emitTaxInfo(this.lastTaxInfo);
      }
    }
    if (!this.canRecalcTax()) {
      return;
    }
    this.notifyTaxPending();
    this.taxRecalcDebounce = setTimeout(
      this.runTaxRecalc,
      TAX_RECALC_DEBOUNCE_MS
    );
  };

  // Flush a pending recalc so a card charge reflects the final entered address (no estimate drift).
  // Used for card payments only; wallets authorize their own amount and are left untouched.
  private flushTaxRecalc = async (): Promise<void> => {
    if (this.group) {
      if (this.isTaxEnabled()) {
        await this.group.flushTaxRecalc();
      }
      return;
    }
    if (this.taxRecalcDebounce) {
      clearTimeout(this.taxRecalcDebounce);
      this.taxRecalcDebounce = undefined;
    }
    if (this.isTaxEnabled()) {
      await this.runTaxRecalc();
    }
  };

  private convertCardSelectorsToElements(
    selectors: CardInputSelectors,
    container: HTMLElement
  ): CardInputElementsWithButton {
    const cardNumber = container.querySelector(
      selectors.cardNumber
    ) as HTMLElement;
    const expiryDate = container.querySelector(
      selectors.expiryDate
    ) as HTMLElement;
    const cvv = container.querySelector(selectors.cvv) as HTMLElement;
    const cardholderName = selectors.cardholderName
      ? (container.querySelector(selectors.cardholderName) as HTMLInputElement)
      : undefined;
    const emailAddress = selectors.emailAddress
      ? (container.querySelector(selectors.emailAddress) as HTMLInputElement)
      : undefined;
    const postalCode = selectors.postalCode
      ? (container.querySelector(selectors.postalCode) as HTMLInputElement)
      : undefined;
    const button = container.querySelector(
      selectors.button
    ) as HTMLButtonElement;

    if (!cardNumber || !expiryDate || !cvv || !button) {
      throw new CheckoutError(
        'Required card input elements not found in container'
      );
    }

    return {
      cardNumber,
      expiryDate,
      cvv,
      cardholderName,
      emailAddress,
      postalCode,
      button,
    };
  }

  private convertPaymentButtonSelectorsToElements(
    selectors: PaymentButtonSelectors
  ): PaymentButtonElements {
    const paypal = document.querySelector(selectors.paypal) as HTMLElement;
    const googlePay = document.querySelector(
      selectors.googlePay
    ) as HTMLElement;
    const applePay = document.querySelector(selectors.applePay) as HTMLElement;

    if (!paypal || !googlePay || !applePay) {
      throw new CheckoutError(
        'Required payment button elements not found in container'
      );
    }

    return {
      paypal,
      googlePay,
      applePay,
      ideal: selectors.ideal
        ? document.querySelector<HTMLElement>(selectors.ideal)
        : null,
    };
  }

  private getContainerElement(): HTMLElement {
    const containerElement = this.getContainer() as HTMLElement;
    if (!containerElement) {
      throw new CheckoutError(
        `Checkout container not found: ${this.checkoutConfig.container}`
      );
    }
    return containerElement;
  }

  private resolveCustomSelectorElements() {
    if (!this.hasCustomSelectors()) {
      return undefined;
    }
    return {
      cardElements: this.convertCardSelectorsToElements(
        this.checkoutConfig.cardSelectors,
        this.getContainerElement()
      ),
      paymentButtonElements: this.convertPaymentButtonSelectorsToElements(
        this.checkoutConfig.paymentButtonSelectors
      ),
    };
  }

  async _initializePrimerCheckout(
    customElements = this.resolveCustomSelectorElements()
  ) {
    const containerElement = this.getContainerElement();

    // Get selectors (either from config or default skin)
    let cardElements: CardInputElementsWithButton;
    let paymentButtonElements: PaymentButtonElements;
    let checkoutOptions: CheckoutOptions;
    let cardInputStyle: CheckoutRenderOptions['cardInputStyle'];
    let primerCheckoutTokens: CheckoutRenderOptions['primerCheckoutTokens'];
    let paymentMethodOrder: PaymentMethod[] | undefined;

    if (!customElements) {
      this.checkoutConfig.paymentMethodOrder =
        this.checkoutConfig.paymentMethodOrder || DEFAULT_PAYMENT_METHOD_ORDER;
      paymentMethodOrder = this.checkoutConfig.paymentMethodOrder;
      const defaultSkinCheckoutOptions =
        await this.getDefaultSkinCheckoutOptions();
      if (
        !defaultSkinCheckoutOptions.cardElements ||
        !defaultSkinCheckoutOptions.paymentButtonElements
      ) {
        throw new CheckoutError(
          'Default skin must provide cardSelectors and paymentButtonSelectors'
        );
      }
      cardElements =
        defaultSkinCheckoutOptions.cardElements as CardInputElementsWithButton;
      paymentButtonElements = defaultSkinCheckoutOptions.paymentButtonElements;
      // Only non-classic templates return a card input style; the classic skin keeps the built-in one.
      const {
        cardInputStyle: skinCardInputStyle,
        primerCheckoutTokens: skinPrimerCheckoutTokens,
        ...skinCheckoutOptions
      } = defaultSkinCheckoutOptions;
      cardInputStyle = skinCardInputStyle;
      primerCheckoutTokens = skinPrimerCheckoutTokens;
      checkoutOptions = this.getCheckoutOptions(skinCheckoutOptions);
    } else {
      if (this.checkoutConfig.paymentMethodOrder) {
        // eslint-disable-next-line no-console
        console.warn(
          'paymentMethodOrder is using only for default skin and will be ignored if you are using custom checkout'
        );
      }
      if (isTemplateSkin(this.checkoutConfig.template)) {
        // eslint-disable-next-line no-console
        console.warn(
          'template and theme apply only to the built-in checkout and are ignored with cardSelectors/paymentButtonSelectors'
        );
      }
      cardElements = customElements.cardElements;
      paymentButtonElements = customElements.paymentButtonElements;
      checkoutOptions = this.getCheckoutOptions({});
    }
    checkoutOptions = this.mergeApplePayCollectingEmailOptions(checkoutOptions);
    await this.pickPrimerWrapper();
    const clientToken = this.clientToken as string;
    await this.primerWrapper.renderCheckout(clientToken, checkoutOptions, {
      container: containerElement,
      cardElements,
      paymentButtonElements,
      onSubmit: this.handleSubmit,
      onInputChange: this.handleInputChange,
      onCardInputValueChange: this.handleCardInputValueChange,
      isCardholderNameRequired: () => this.isCardholderNameRequired(),
      isPostalCodeRequired: () => this.isPostalCodeVisible(),
      onMethodRender: this.handleMethodRender,
      onMethodsAvailable: this.handleMethodsAvailable,
      onMethodRenderError: this.handleMethodRenderError,
      onPaymentStartError: this.handlePaymentStartError,
      cardInputStyle,
      primerCheckoutTokens,
      texts: resolveTexts(this.checkoutConfig.texts),
      paymentMethodOrder,
    });
  }

  private handlePaymentStartError = (
    _method: PaymentMethod,
    error: unknown
  ) => {
    if (this.isDestroyed) {
      return;
    }
    this.emit(EVENTS.PURCHASE_FAILURE, toPaymentFailure(error, this.orderId));
  };

  private handleMethodRender = (method: PaymentMethod) => {
    this.reportLoad('ready', method);
    this.emit(EVENTS.METHOD_RENDER, method);
  };

  private handleMethodRenderError = (method: PaymentMethod) => {
    this.reportLoad('failed', method);
    this.emit(EVENTS.METHOD_RENDER_ERROR, method);
  };

  private reportLoad(
    outcome: 'ready' | 'failed',
    method: string,
    code?: string
  ): void {
    if (!this.loadReportTarget || this.loadReportedMethods.has(method)) {
      return;
    }
    this.loadReportedMethods.add(method);
    reportCheckoutLoad(this.loadReportTarget, outcome, method, code);
  }

  /** Reports a load that failed before any method rendered, e.g. on the session request. */
  reportLoadFailure(error: unknown): void {
    if (this.loadReportedMethods.size > 0) {
      return;
    }
    const code = (error as { code?: unknown } | undefined)?.code;
    this.reportLoad(
      'failed',
      this.loadPendingMethod ?? 'checkout',
      typeof code === 'string' ? code : undefined
    );
  }

  private handleSubmit = (isSubmitting: boolean) => {
    this.onLoaderChangeWithRace(isSubmitting);
    this._setState(isSubmitting ? 'processing' : 'ready');
  };

  private handleTokenizeSuccess: OnTokenizeSuccess = async (
    paymentMethodTokenData,
    primerHandler
  ) => {
    if (!this.orderId) {
      primerHandler.handleFailure(
        'Order ID not found or checkout has been destroyed'
      );
      return;
    }
    try {
      this.onLoaderChangeWithRace(true);
      this._setState('processing');
      if (chargesSessionAmount(this.activePaymentMethodType)) {
        await this.flushTaxRecalc();
      }
      const [radarSessionId, airwallexDeviceId] = await Promise.all([
        this.cachedSessionResponse?.radarSessionId,
        this.cachedSessionResponse?.airwallexDeviceId,
      ]);
      const paymentResponse = await this.apiClient.createPayment({
        orderId: this.orderId as string,
        paymentMethodToken: paymentMethodTokenData.token,
        email: this.getPaymentEmailAddress(),
        countryCode: this.getPaymentCountryCode(),
        postalCode: this.getPaymentPostalCode(),
        clientMetadata: {
          radarSessionId,
          airwallexDeviceId,
        },
      });
      const result = this.apiClient.processPaymentResponse(paymentResponse);
      await this._processPaymentResult(result, primerHandler);
    } catch (error: unknown) {
      this._setState('error');
      this.emit(EVENTS.PURCHASE_FAILURE, toPaymentFailure(error));
      primerHandler.handleFailure(
        (error as Error)?.message || 'Payment processing failed'
      );
    } finally {
      this.isApplePaySheetOpen = false;
      this.onLoaderChangeWithRace(false);
      this._setState('ready');
    }
  };

  private handleResumeSuccess: OnResumeSuccess = async (
    resumeTokenData,
    primerHandler
  ) => {
    this.endRedirectAttempt();
    if (this.redirectPaidOrderId && this.redirectPaidOrderId === this.orderId) {
      primerHandler.handleSuccess();
      return;
    }
    if (!this.orderId) {
      primerHandler.handleFailure(
        'Order ID not found or checkout has been destroyed'
      );
      return;
    }
    try {
      this.onLoaderChangeWithRace(true);
      this._setState('processing');
      const resumeResponse = await this.apiClient.resumePayment({
        orderId: this.orderId as string,
        resumeToken: resumeTokenData.resumeToken,
      });
      const result = this.apiClient.processPaymentResponse(resumeResponse);
      await this._processPaymentResult(result, primerHandler);
    } catch (error: unknown) {
      this._setState('error');
      this.emit(EVENTS.PURCHASE_FAILURE, toPaymentFailure(error, this.orderId));
      primerHandler.handleFailure(
        (error as Error)?.message || 'Payment processing failed'
      );
    } finally {
      this.isApplePaySheetOpen = false;
      this.emit(EVENTS.PURCHASE_COMPLETED);
      this.onLoaderChangeWithRace(false);
      this._setState('ready');
    }
  };

  handleMethodsAvailable = (methods: PaymentMethod[]) => {
    this.emit(EVENTS.METHODS_AVAILABLE, methods);
  };

  async _processPaymentResult(
    result: PaymentProcessResult,
    primerHandler: OnResumeSuccessHandler | OnTokenizeSuccessHandler
  ) {
    if (result.orderId) {
      this.orderId = result.orderId;
    }

    switch (result.type) {
      case 'success':
        this._setState('completed');
        this.emit(EVENTS.SUCCESS, {
          orderId: result.orderId,
          status: result.status as
            | 'succeeded'
            | 'failed'
            | 'cancelled'
            | 'processing',
        });
        primerHandler.handleSuccess();
        break;
      case 'action_required':
        this._setState('action_required');
        this.isAwaitingRedirect =
          this.activePaymentMethodType === PaymentMethod.ADYEN_IDEAL;
        this.clientToken = result.clientToken;
        primerHandler.continueWithNewClientToken(result.clientToken);
        break;
      case 'processing':
        this._setState('processing');
        setTimeout(() => {
          primerHandler.handleFailure(
            'Payment is still processing. Please check back later.'
          );
        }, 30000);
        break;
      default:
        throw new CheckoutError(`Unknown payment result type: ${result.type}`);
    }
  }

  private getCheckoutOptions(
    options: Partial<CheckoutOptions>
  ): CheckoutOptions {
    let wasPaymentProcessedStarted = false;
    const checkoutConfig = { ...this.checkoutConfig };
    delete checkoutConfig.card;
    // UI-only settings for the built-in skins; Primer never needs them.
    delete checkoutConfig.template;
    delete checkoutConfig.theme;
    delete checkoutConfig.texts;
    return {
      ...checkoutConfig,
      ...options,
      card: merge(this.getPrimerCardConfig() || {}, options.card || {}),
      applePay: merge(
        DEFAULT_BUTTONS_OPTIONS[PaymentMethod.APPLE_PAY],
        options.applePay || {},
        this.checkoutConfig.applePay || {}
      ),
      onTokenizeSuccess: this.handleTokenizeSuccess,
      onResumeSuccess: this.handleResumeSuccess,
      onResumeError: error => {
        this.isApplePaySheetOpen = false;
        this.endRedirectAttempt();
        if (
          error.stack?.includes('PROCESSOR_3DS') &&
          error.code === 'RESUME_ERROR' &&
          error.message?.includes('fetch resume key')
        ) {
          // Ignore 3DS close error, because it is not understandable by user
          return;
        }
        this.emit(EVENTS.PURCHASE_FAILURE, error);
      },
      onCheckoutFail: error => {
        this.isApplePaySheetOpen = false;
        this.endRedirectAttempt();
        this.emit(EVENTS.PURCHASE_FAILURE, error);
      },
      onTokenizeError: error => {
        this.isApplePaySheetOpen = false;
        this.endRedirectAttempt();
        this.emit(EVENTS.PURCHASE_FAILURE, error);
      },
      onTokenizeStart: () => {
        wasPaymentProcessedStarted = true;
      },
      onTokenizeShouldStart: data => {
        if (data.paymentMethodType === PaymentMethod.APPLE_PAY) {
          if (this.isApplePaySheetOpen) {
            return false;
          }
          this.isApplePaySheetOpen = true;
        }
        this.endRedirectAttempt();
        this.group?.endRedirectAttempts(this);
        this.activePaymentMethodType = data.paymentMethodType as PaymentMethod;
        this.emit(EVENTS.ERROR, undefined);
        this.emit(
          EVENTS.START_PURCHASE,
          data.paymentMethodType as PaymentMethod,
          { orderId: this.orderId }
        );
        return true;
      },
      onPaymentMethodAction: action => {
        switch (action) {
          case 'PAYMENT_METHOD_SELECTED':
            this.emit(EVENTS.ERROR, undefined);
            break;
          case 'PAYMENT_METHOD_UNSELECTED':
            this.isApplePaySheetOpen = false;
            if (!wasPaymentProcessedStarted) {
              this.emit(EVENTS.PURCHASE_CANCELLED);
            } else if (this.isAwaitingRedirect) {
              // Primer reports a closed bank page only by unselecting the method.
              this.isAwaitingRedirect = false;
              void this.handleRedirectClosed();
            }
            wasPaymentProcessedStarted = false;
            break;
        }
      },
    };
  }

  updatePrice(
    newPriceId: string,
    clientMetadata?: MetadataType,
    displayLocale?: DisplayLocaleOptions
  ): Promise<void> {
    if (this.group) {
      return this.group.updatePrice(newPriceId, clientMetadata, displayLocale);
    }
    return enqueueForOrder(this.orderId ?? `checkout:${this.id}`, () =>
      this.applyPrice(newPriceId, clientMetadata, displayLocale)
    );
  }

  applyGroupPrice(
    newPriceId: string,
    clientMetadata: MetadataType | undefined,
    displayLocale: DisplayLocaleOptions | undefined,
    sendToBilling: boolean
  ): Promise<void> {
    return this.applyPrice(
      newPriceId,
      clientMetadata,
      displayLocale,
      sendToBilling
    );
  }

  private async applyPrice(
    newPriceId: string,
    clientMetadata?: MetadataType,
    displayLocale?: DisplayLocaleOptions,
    sendToBilling = true
  ) {
    this._ensureNotDestroyed();
    requireString(newPriceId, 'priceId');
    if (this.isPriceLocked()) {
      throw new CheckoutError(
        'Cannot update price while payment is processing'
      );
    }

    if (!this.group) {
      this.cancelTaxRecalc();
      this.isSwitchingPrice = true;
    }
    try {
      this.onLoaderChangeWithRace(true);
      this._setState('updating');
      if (!this.group) {
        sessionService.invalidate(this.sessionParams());
      }
      const displayCurrency =
        displayLocale?.displayCurrency ?? this.checkoutConfig.displayCurrency;
      const displayCountry =
        displayLocale?.displayCountry ?? this.checkoutConfig.displayCountry;
      if (sendToBilling) {
        const response = (await this.apiClient.updateClientSession({
          orderId: this.orderId,
          clientToken: this.clientToken,
          priceId: newPriceId,
          clientMetadata,
          displayCurrency,
          displayCountry,
        })) as TaxRecalculationResponse;
        const amount = response?.data;
        if (amount?.amount_total != null && amount.currency) {
          this.onAmountChange?.({
            value: amount.amount_total,
            currency: amount.currency,
          });
        }
      }
      this.checkoutConfig.priceId = newPriceId;
      this.checkoutConfig.clientMetadata = {
        ...this.checkoutConfig.clientMetadata,
        ...clientMetadata,
      };
      this.checkoutConfig.displayCurrency = displayCurrency;
      this.checkoutConfig.displayCountry = displayCountry;
      await this.primerWrapper.refreshClientSession();
      this.onLoaderChangeWithRace(false);
      this._setState('ready');
      this.isSwitchingPrice = false;
      if (!this.group && this.isTaxEnabled()) {
        this.scheduleTaxRecalc();
      }
    } catch (error) {
      this.onLoaderChangeWithRace(false);
      this._setState('error');
      this.isSwitchingPrice = false;
      if (!this.group && this.isTaxEnabled()) {
        this.scheduleTaxRecalc();
      }
      this.emit(EVENTS.ERROR, error);
      throw error;
    }
  }

  getStatus() {
    return {
      id: this.id,
      state: this.state,
      orderId: this.orderId,
      priceId: this.checkoutConfig.priceId,
      isDestroyed: this.isDestroyed,
    };
  }

  async destroy() {
    if (this.isDestroyed) return;
    // A payment the buyer came back with and this checkout did not settle is left to the next checkout.
    releaseRedirectReturn(this, false);
    try {
      this.stopUnhandledTelemetry();
      if (this.group) {
        this.group.release(this);
      } else {
        sessionService.invalidate(this.sessionParams());
      }
      this.endRedirectAttempt();
      await this.primerWrapper.destroy();
      this._setState('destroyed');
      this.orderId = null;
      this.clientToken = null;
      this.isDestroyed = true;
      this.emit(EVENTS.DESTROY);
      this.removeAllListeners();
    } catch (error) {
      // eslint-disable-next-line no-console
      console.warn('Error during checkout cleanup:', error);
    }
  }

  _setState(newState: CheckoutState) {
    if (this.state !== newState) {
      const oldState = this.state;
      this.state = newState;
      this.emit(EVENTS.STATUS_CHANGE, newState, oldState);
    }
  }

  _ensureNotDestroyed() {
    if (this.isDestroyed) {
      throw new CheckoutError('Checkout instance has been destroyed');
    }
  }

  getContainer(): Element | null {
    return document.querySelector(this.checkoutConfig.container);
  }

  isInState(state: string): boolean {
    return this.state === state;
  }

  isReady(): boolean {
    return this.state === 'ready' && !this.isDestroyed;
  }

  /**
   * Replaces texts of a template checkout while it is shown, e.g. a pay button text with a price that changed.
   * Keys left out keep their value; the classic checkout keeps the texts it was created with.
   */
  setTexts(texts: Partial<CheckoutTexts>): void {
    this.checkoutConfig.texts = { ...this.checkoutConfig.texts, ...texts };
    this.onTextsChange?.(resolveTexts(this.checkoutConfig.texts));
  }

  /** Blocks or unblocks every payment method, e.g. while the host moves the checkout to another price. */
  setDisabled(disabled: boolean): void {
    this.isDisabledByHost = disabled;
    this.primerWrapper.disableButtons(disabled || this.counter > 0);
  }

  /** The amount is fixed from the payment start until its outcome. */
  isPriceLocked(): boolean {
    return this.state === 'processing' || this.isPaymentAttemptOpen;
  }

  isProcessing(): boolean {
    return ['processing', 'action_required'].includes(this.state as string);
  }

  private normalizeCountryCode(
    countryCode?: string | null
  ): string | undefined {
    const normalized = countryCode?.trim().toUpperCase();
    return normalized || undefined;
  }

  private normalizeCountryFieldOverrides(
    overrides?: CreateClientSessionResponse['data']['country_field_overrides']
  ) {
    if (!overrides) {
      return undefined;
    }

    return Object.entries(overrides).reduce<
      NonNullable<
        CreateClientSessionResponse['data']['country_field_overrides']
      >
    >((result, [countryCode, override]) => {
      const normalizedCountryCode = this.normalizeCountryCode(countryCode);
      if (normalizedCountryCode && override) {
        result[normalizedCountryCode] = override;
      }
      return result;
    }, {});
  }

  private getSelectedCountryCode(): string | undefined {
    return (
      this.normalizeCountryCode(this.cardCountryCode) ||
      this.normalizeCountryCode(this.cardSessionFieldConfig.detectedCountryCode)
    );
  }

  private getCountryFieldOverride(countryCode = this.getSelectedCountryCode()) {
    if (!countryCode) {
      return undefined;
    }

    return this.cardSessionFieldConfig.countryFieldOverrides?.[countryCode];
  }

  private isCardholderNameRequired() {
    return !!this.checkoutConfig.card?.cardholderName?.required;
  }

  private isPostalCodeVisible(countryCode = this.getSelectedCountryCode()) {
    const defaultValue = !!this.cardSessionFieldConfig.showPostalCode;
    const overrideValue =
      this.getCountryFieldOverride(countryCode)?.show_postal_code;

    if (overrideValue === null || overrideValue === undefined) {
      return defaultValue;
    }

    return overrideValue;
  }

  private getPaymentCountryCode(): string | undefined {
    return this.getSelectedCountryCode();
  }

  private getPaymentPostalCode(): string | undefined {
    if (!this.isPostalCodeVisible()) {
      return undefined;
    }

    return this.cardPostalCode?.trim() || undefined;
  }

  // Creates containers to render hosted inputs with labels and error messages,
  // a card holder input with label and error, and a submit button.
  private async getDefaultSkinCheckoutOptions() {
    const { template } = this.checkoutConfig;
    if (template && template !== 'classic' && !isTemplateSkin(template)) {
      // eslint-disable-next-line no-console
      console.warn(
        `Unknown checkout template "${String(template)}", using 'classic'`
      );
    }
    const skinFactory = (
      isTemplateSkin(this.checkoutConfig.template)
        ? (await import('./skins/templates')).default
        : (await import('./skins/default')).default
    ) as SkinFactory;
    const skin: Skin = await skinFactory(
      this.checkoutConfig,
      this.cardSessionFieldConfig
    );

    this.on(EVENTS.INPUT_ERROR, skin.onInputError);
    this.on(EVENTS.STATUS_CHANGE, skin.onStatusChange);
    this.on(EVENTS.ERROR, (error: Error) => skin.onError(error));
    this.on(EVENTS.LOADER_CHANGE, skin.onLoaderChange);
    this.on(EVENTS.DESTROY, skin.onDestroy);
    this.on(EVENTS.SUCCESS, skin.onSuccess);
    this.on(EVENTS.START_PURCHASE, skin.onStartPurchase);
    this.on(EVENTS.PURCHASE_FAILURE, skin.onPurchaseFailure);
    this.on(EVENTS.PURCHASE_COMPLETED, skin.onPurchaseCompleted);
    this.on(EVENTS.METHODS_AVAILABLE, skin.onMethodsAvailable);
    this.on(EVENTS.METHODS_AVAILABLE, this.hideInitializingLoader);
    if (skin.onMethodRenderError) {
      this.on(EVENTS.METHOD_RENDER_ERROR, skin.onMethodRenderError);
    }
    if (skin.onAmountChange) {
      // Only template skins show the amount. Fed with fresh amounts only (session, price switch,
      // tax recalculation): TAX_CHANGE also replays the last tax info, which after a price switch
      // belongs to the old price.
      this.onAmountChange = skin.onAmountChange;
      this.onAmountChange(this.getSessionAmount());
    }
    this.onTextsChange = skin.onTextsChange;
    return skin.getCheckoutOptions();
  }
  private async getCardDefaultSkinCheckoutOptions(node: HTMLElement) {
    const CardSkin = (await import('./skins/card')).default;
    const skin: Skin = new CardSkin(
      node,
      this.checkoutConfig,
      this.cardSessionFieldConfig
    );
    skin.init();
    this.on(EVENTS.INPUT_ERROR, skin.onInputError);
    this.on(EVENTS.METHOD_RENDER, skin.onMethodRender);
    this.on(EVENTS.SUCCESS, skin.onDestroy);
    this.on(EVENTS.DESTROY, skin.onDestroy);
    return skin.getCheckoutOptions();
  }
  private onLoaderChangeWithRace = (state: boolean) => {
    const isLoading = !!(state ? ++this.counter : --this.counter);
    this.primerWrapper.disableButtons(isLoading || this.isDisabledByHost);
    this.emit(EVENTS.LOADER_CHANGE, isLoading);
  };
  showInitializingLoader() {
    renderLoader(this.checkoutConfig.container, {
      keepContent: this.hasCustomSelectors(),
    });
  }
  private hasCustomSelectors() {
    return Boolean(
      this.checkoutConfig.cardSelectors &&
      this.checkoutConfig.paymentButtonSelectors
    );
  }
  hideInitializingLoader() {
    hideLoader();
  }

  async initMethod(
    method: PaymentMethod,
    element: HTMLElement,
    callbacks: InitMethodCallbacks
  ) {
    this._ensureNotDestroyed();
    this.loadPendingMethod = method;
    if (!this.isReady()) {
      await this.createSession();
    }

    if (callbacks.onRenderSuccess) {
      this.on(EVENTS.METHOD_RENDER, callbacks.onRenderSuccess);
    }
    if (callbacks.onRenderError) {
      this.on(EVENTS.METHOD_RENDER_ERROR, callbacks.onRenderError);
    }
    if (callbacks.onLoaderChange) {
      this.on(EVENTS.LOADER_CHANGE, callbacks.onLoaderChange);
    }
    if (callbacks.onPaymentSuccess) {
      this.on(EVENTS.SUCCESS, callbacks.onPaymentSuccess);
    }
    if (callbacks.onPaymentPending) {
      this.on(EVENTS.PURCHASE_PENDING, callbacks.onPaymentPending);
    }
    if (callbacks.onPaymentFail) {
      this.on(EVENTS.PURCHASE_FAILURE, callbacks.onPaymentFail);
    }
    if (callbacks.onPaymentCancel) {
      this.on(EVENTS.PURCHASE_CANCELLED, callbacks.onPaymentCancel);
    }
    if (callbacks.onErrorMessageChange) {
      this.on(EVENTS.ERROR, callbacks.onErrorMessageChange);
    }
    if (callbacks.onPaymentStarted) {
      this.on(EVENTS.START_PURCHASE, callbacks.onPaymentStarted);
    }
    if (callbacks.onMethodsAvailable) {
      this.on(EVENTS.METHODS_AVAILABLE, callbacks.onMethodsAvailable);
    }
    let checkoutOptions: CheckoutOptions =
      this.mergeApplePayCollectingEmailOptions(this.getCheckoutOptions({}));
    let methodOptions: CheckoutRenderOptions = {
      onMethodRender: this.handleMethodRender,
      onMethodRenderError: this.handleMethodRenderError,
      onPaymentStartError: this.handlePaymentStartError,
      texts: resolveTexts(this.checkoutConfig.texts),
    };

    if (method === PaymentMethod.PAYMENT_CARD) {
      const cardDefaultOptions =
        await this.getCardDefaultSkinCheckoutOptions(element);
      checkoutOptions = this.getCheckoutOptions({
        ...cardDefaultOptions,
      });
      methodOptions = {
        cardElements: cardDefaultOptions.cardElements,
        onSubmit: this.handleSubmit,
        onInputChange: this.handleInputChange,
        onCardInputValueChange: this.handleCardInputValueChange,
        isCardholderNameRequired: () => this.isCardholderNameRequired(),
        isPostalCodeRequired: () => this.isPostalCodeVisible(),
        onMethodRender: this.handleMethodRender,
        onMethodRenderError: this.handleMethodRenderError,
        texts: resolveTexts(this.checkoutConfig.texts),
      };
    }

    await this.pickPrimerWrapper();
    // Before the headless checkout starts: a session offering nothing but this method fails there with its own error.
    if (
      this.primerWrapper instanceof PrimerWrapper &&
      this.primerWrapper.excludes(method)
    ) {
      this.handleMethodRenderError(method);
      throw new PaymentMethodUnavailableError(method);
    }
    await this.primerWrapper.initializeHeadlessCheckout(
      this.clientToken as string,
      checkoutOptions,
      method
    );
    const methodInterface = await this.primerWrapper.initMethod(
      method,
      element,
      methodOptions
    );
    this.startUnhandledTelemetry(method);
    if (this.isTaxEnabled() && !this.lastTaxInfo) {
      this.emitSessionTaxEstimate();
    }
    void this.resumeRedirectReturn(method);
    return {
      ...methodInterface,
      destroy: async () => {
        await methodInterface.destroy();
        await this.destroy();
      },
      updatePrice: (
        newPriceId: string,
        clientMetadata?: MetadataType,
        displayLocale?: DisplayLocaleOptions
      ) => this.updatePrice(newPriceId, clientMetadata, displayLocale),
      checkOrderStatus: () => this.checkOrderStatus(),
    };
  }

  private startUnhandledTelemetry(paymentMethod?: PaymentMethod): void {
    if (paymentMethod) {
      this.telemetryPaymentMethod = paymentMethod;
    }

    if (!this.isTelemetryEnabled || this.telemetryCleanup) {
      return;
    }

    this.telemetryCleanup = startUnhandledErrorTelemetry({
      id: this.id,
      orgId: this.orgId,
      baseUrl: this.baseUrl,
      enabled: this.isTelemetryEnabled,
      getContext: () => ({
        checkoutId: this.id,
        orderId: this.orderId,
        priceId: this.checkoutConfig.priceId,
        state: this.state,
        paymentMethod: this.telemetryPaymentMethod,
        reqId: this.cachedSessionResponse?.req_id,
      }),
    });
  }

  private stopUnhandledTelemetry(): void {
    this.telemetryCleanup?.();
    this.telemetryCleanup = null;
    this.telemetryPaymentMethod = undefined;
  }
}

export default CheckoutInstance;
