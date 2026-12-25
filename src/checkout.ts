/**
 * @fileoverview Checkout instance manager for Funnefox SDK
 */

import {
  reportCheckoutLoad,
  type LoadReportEntry,
  type LoadReportTarget,
} from './utils/load-report';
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
import APIClient, { hasDescriptor } from './api-client';
import { Mount } from './mount';
import { scopeIds } from './skins/templates/scope-ids';
import { Card } from './yuno/card';
import {
  descriptor,
  eligible,
  InvalidGrant,
  validCheckoutSecret,
  supportsNegotiation,
  InvalidOrigin,
} from './yuno/sdk';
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
} from './constants';
import { CheckoutError, ConfigurationError } from './errors';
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
import { renderLoader } from './assets/loader/loader';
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
import {
  startUnhandledErrorTelemetry,
  suppressWindowReports,
} from './utils/unhandled-error-telemetry';
import { resolveTexts } from './texts';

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
  updatePrice(
    newPriceId: string,
    clientMetadata?: MetadataType,
    displayLocale?: DisplayLocaleOptions
  ): Promise<void>;
  scheduleTaxRecalc(): void;
  flushTaxRecalc(): Promise<void>;
  release(checkout: CheckoutInstance): void;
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
type OrderSettlementHandlers = {
  settle?: () => void;
  finish: () => void;
  releaseLoader: () => void;
};

class CheckoutInstance extends EventEmitter<CheckoutEventMap> {
  id: string;
  orgId: string;
  baseUrl?: string;
  region?: string;
  checkoutConfig: CheckoutConfigWithCallbacks;
  private isDisabledByHost = false;
  private initialLoader?: Element;
  private mounts = new Set<Mount>();
  private primary?: Mount;
  private root?: HTMLElement;
  private resumeReports?: () => void;
  #negotiation?: AbortController;
  #card?: Card;
  private disposal?: Promise<void>;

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
  isDestroyed: boolean;
  private isOrderPending = false;
  private pendingSettlement?: OrderSettlementHandlers;
  private orderCheck?: Promise<OrderOutcome>;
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
  private isSwitchingPrice = false;
  private lastTaxInfo?: TaxInfo;
  private onAmountChange?: (
    amount: { value: number; currency: string } | null
  ) => void;
  private onTextsChange?: (texts: CheckoutTexts) => void;
  private showCardNotice?: (text?: string) => void;
  private activePaymentMethodType?: PaymentMethod;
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

  private reserveMount(requireProtection: boolean) {
    try {
      const capable =
        requireProtection &&
        !this.group &&
        eligible(this.checkoutConfig, this.region) &&
        supportsNegotiation(this.apiClient.baseUrl, this.orgId);
      if (requireProtection && !capable) throw new InvalidGrant();
      const customElements = this.resolveCustomSelectorElements();
      const root = requireProtection
        ? this.getContainerElement()
        : (this.getContainer() as HTMLElement | null);
      const extras = customElements
        ? [
            ...Object.values(customElements.cardElements),
            ...Object.values(customElements.paymentButtonElements),
          ].filter(Boolean)
        : [];
      const mount = new Mount(
        [root, ...extras].filter(Boolean),
        this.sessionParams(),
        capable
      );
      if (requireProtection && !mount.protectedRoot) {
        mount.release();
        throw new InvalidGrant();
      }
      return { customElements, root, mount };
    } catch (error) {
      if (error instanceof InvalidOrigin) throw error;
      if (!requireProtection) {
        if (
          error instanceof CheckoutError ||
          (typeof DOMException !== 'undefined' && error instanceof DOMException)
        ) {
          this._setState('error');
          this.emit(EVENTS.ERROR, error);
        }
        throw error;
      }
      throw new InvalidGrant();
    }
  }

  async initialize(checkoutGrant?: string): Promise<this> {
    if (checkoutGrant !== undefined && !validCheckoutSecret(checkoutGrant))
      throw new InvalidGrant();
    const { customElements, root, mount } = this.reserveMount(
      checkoutGrant !== undefined
    );
    this.primary = mount;
    this.mounts.add(mount);
    this.root = root;
    if (mount.protectedRoot) {
      this.checkoutConfig = {
        ...this.checkoutConfig,
        customer: { ...this.checkoutConfig.customer },
        paymentMethodOrder: [PaymentMethod.PAYMENT_CARD],
        card: {
          ...this.checkoutConfig.card,
          cardholderName: { ...this.checkoutConfig.card?.cardholderName },
          emailAddress: { ...this.checkoutConfig.card?.emailAddress },
        },
      };
      this.privateEvents = true;
      this.resumeReports = suppressWindowReports();
      this.#negotiation = new AbortController();
      mount.watch(() => this.#negotiation.abort());
    }
    try {
      this.showInitializingLoader();
      this._setState('initializing');
      if (mount.protectedRoot) {
        const client = new APIClient({
          baseUrl: this.apiClient.baseUrl,
          orgId: this.orgId,
        });
        const session = await client.negotiateCard(
          this.sessionParams(),
          this.#negotiation.signal,
          checkoutGrant
        );
        this.checkRoot();
        if (hasDescriptor(session)) {
          await this.initializeCard(session, client, mount);
        } else {
          if (
            session?.status !== 'success' ||
            typeof session.data?.client_token !== 'string' ||
            !session.data.client_token.trim()
          )
            throw new CheckoutError('Invalid checkout session');
          mount.protectedRoot = false;
          this.privateEvents = false;
          this.resumeReports();
          this.acceptPrimerSession(session);
        }
      } else await this.createSession();
      this.followContainer();
      this.checkRoot();
      if (!this.#card) {
        mount.watch(this.retireLegacy);
        await this._initializePrimerCheckout(customElements);
        this.checkRoot();
        mount.mounted();
      }
      this._setState('ready');
      this.checkRoot();
      if (this.isTaxEnabled()) this.emitSessionTaxEstimate();
      this.startUnhandledTelemetry();
      const initialized = this.checkoutConfig?.onInitialized?.();
      if (this.#card) void Promise.resolve(initialized).catch(() => undefined);
      return this;
    } catch (cause) {
      const error =
        mount.protectedRoot && !(cause instanceof InvalidOrigin)
          ? new CheckoutError('Card checkout unavailable')
          : cause;
      this._setState('error');
      if (!mount.protectedRoot) await this.primerWrapper.destroy();
      const safe = !this.#card || (await this.#card.destroy());
      if (safe) {
        this.followContainer();
        if (
          (!mount.protectedRoot ||
            (root === this.getContainer() && root.isConnected)) &&
          mount.active &&
          !this.#negotiation?.signal.aborted
        )
          renderError(this.checkoutConfig.container, error?.response?.req_id);
        this.resumeReports?.();
        if (!mount.dispatched) mount.release();
      }
      this.emit(EVENTS.ERROR, error as Error);
      throw error;
    } finally {
      this.hideInitializingLoader();
    }
  }

  private retireLegacy = () => {
    this.stopUnhandledTelemetry();
    this.removeAllListeners();
  };

  private checkRoot() {
    this.primary?.checkAttachment();
    if (this.root && this.root !== this.getContainer())
      throw new CheckoutError('Checkout container replaced');
  }

  /** Until the form is rendered, the page may still add its container or replace it with a new one. */
  private followContainer() {
    if (!this.primary || this.primary.protectedRoot) return;
    const container = this.getContainer() as HTMLElement | null;
    if (!container || container === this.root) return;
    this.primary.move(this.root, container);
    this.root = container;
  }

  private async initializeCard(
    session: CreateClientSessionResponse,
    client: APIClient,
    mount: Mount
  ) {
    const config = this.checkoutConfig;
    const yuno = descriptor(session, config);
    const {
      amount_total,
      currency,
      tax_amount,
      tax_behavior,
      tax_inclusive_amount,
    } = session.data;
    if (tax_behavior && config.onTaxChange) {
      this.once(EVENTS.TAX_CHANGE, config.onTaxChange);
      this.emit(EVENTS.TAX_CHANGE, {
        amountTotal: amount_total,
        currency,
        ...resolveTaxDisplay({
          tax_behavior,
          tax_amount,
          tax_inclusive_amount,
        }),
      });
      this.checkRoot();
    }
    const orderId = session.data.order_id;
    this.orderId = orderId;
    config.card = {
      ...config.card,
      cardholderName: { ...config.card?.cardholderName, required: true },
      emailAddress: {
        ...config.card?.emailAddress,
        visible: !!(
          config.card?.emailAddress?.visible ||
          session.data.show_email_field ||
          !isValidEmail(config.customer.email)
        ),
      },
    };
    const { cardElements } = await this.getDefaultSkinCheckoutOptions();
    this.checkRoot();
    const inputs = cardElements as CardInputElementsWithButton;
    scopeIds(this.root);
    const radio = this.root.querySelector<HTMLInputElement>(
      '.ff-payment-method-radio'
    );
    radio.name = inputs.button.id;
    const reportRenderError = () => {
      if (!this.isDestroyed && mount.active)
        this.handleMethodRenderError(PaymentMethod.PAYMENT_CARD);
    };
    const card = new Card(
      client,
      mount,
      yuno,
      orderId,
      inputs,
      config.customer.email,
      resolveTexts(config.texts),
      {
        start: () =>
          this.emit(EVENTS.START_PURCHASE, PaymentMethod.PAYMENT_CARD, {
            orderId,
          }),
        loading: active => {
          if (active) this.showCardNotice?.();
          this.emit(EVENTS.LOADER_CHANGE, active);
          if (active && !this.isDestroyed) this._setState('processing');
        },
        invalid: this.handleInputChange,
        paymentEmail: this.getPaymentEmailAddress,
        pending: () => this.emit(EVENTS.PURCHASE_PENDING, { orderId }),
        paused: () => {
          this.showCardNotice?.(resolveTexts(config.texts).bankConfirmation);
          this._setState('action_required');
        },
        finish: result => {
          this.showCardNotice?.();
          if (result === 'succeeded') {
            this._setState('completed');
            if (!this.isDestroyed)
              this.emit(EVENTS.SUCCESS, { orderId, status: result });
          } else {
            if (result === 'cancelled') this.emit(EVENTS.PURCHASE_CANCELLED);
            else
              this.emit(
                EVENTS.PURCHASE_FAILURE,
                toPaymentFailure(
                  new Error('Payment could not be completed'),
                  orderId
                )
              );
            if (mount.dispatched && !this.isDestroyed) this._setState('error');
          }
        },
        ready: () => this._setState('ready'),
        unavailable: () => {
          this._setState('error');
          reportRenderError();
        },
      }
    );
    this.#card = card;
    card.setDisabled(this.isDisabledByHost);
    mount.watch(() => {
      void this.destroy();
    });
    try {
      await card.initialize();
    } catch (error) {
      reportRenderError();
      throw error;
    }
    this.checkRoot();
    this.handleMethodsAvailable([PaymentMethod.PAYMENT_CARD]);
    this.checkRoot();
    this.handleMethodRender(PaymentMethod.PAYMENT_CARD);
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

    this.acceptPrimerSession(response);
  }

  private acceptPrimerSession(response: CreateClientSessionResponse) {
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

    if (
      sessionResponse.data?.primer_sdk === 'checkout' &&
      !(this.primerWrapper instanceof PrimerCheckoutWrapper)
    ) {
      this.primerWrapper = new PrimerCheckoutWrapper(
        this.primerCheckoutHooks()
      );
    }
  }

  private dispatchPayment() {
    const mounts = [...this.mounts];
    for (const mount of mounts) mount.check();
    const releases = mounts.map(mount => mount.dispatch());
    return () => {
      for (const release of releases) release();
      if (this.isDestroyed) {
        for (const mount of mounts) if (!mount.dispatched) mount.release();
      }
    };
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
    };
    // Destroying this instance clears its order, while Primer still asks it to approve the payment it started.
    let settleAttempt: (() => void) | undefined;
    let approvalStarted = false;
    let attemptOrder: { orderId: string; clientToken: string } | undefined;
    return {
      beforePayment: async method => {
        for (const mount of this.mounts) mount.check();
        if (this.isOrderPending) {
          throw new CheckoutError(
            'The previous payment is still processing. Please check back later.'
          );
        }
        settleAttempt = undefined;
        approvalStarted = false;
        attemptOrder = {
          orderId: this.orderId as string,
          clientToken: this.clientToken as string,
        };
        this.isPaymentAttemptOpen = true;
        this.activePaymentMethodType = method;
        this.emit(EVENTS.ERROR, undefined);
        this.emit(EVENTS.START_PURCHASE, method, { orderId: this.orderId });
        // The amount is final once Primer opens the attempt: an approve after a change gets a conflict.
        // Wallets authorize their own amount, as in the legacy flow.
        if (method === PaymentMethod.PAYMENT_CARD) {
          takeLoader();
          await this.flushTaxRecalc();
        }
        settleAttempt = this.dispatchPayment();
      },
      approve: async paymentAttemptId => {
        approvalStarted = true;
        const settle = settleAttempt;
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
        if (response.data?.order_id) {
          this.orderId = response.data.order_id;
        }
        this.apiClient.processPaymentResponse(response, settle);
      },
      onSuccess: () => {
        void this.settleOrder(finish, releaseLoader, settleAttempt);
      },
      onFailure: async (approvalError, paymentCreated) => {
        if (!approvalStarted && !paymentCreated && !this.isOrderPending)
          settleAttempt?.();
        if (this.isDestroyed) {
          if (!paymentCreated && !this.isOrderPending) finish();
          return;
        }
        // A payment refused while an order is pending must not unlock the checkout for another attempt.
        if (this.isOrderPending) {
          if (approvalError) {
            this.emit(EVENTS.PURCHASE_FAILURE, toPaymentFailure(approvalError));
          }
          return;
        }
        // Primer tells the browser only a generic failure. A payment it created is settled by Billing, which may
        // still report it as processing, so its outcome comes from our order, as after a success. Without a payment
        // nothing can settle, and our order only adds the decline reason when it has one.
        if (!approvalError && paymentCreated) {
          await this.settleOrder(finish, releaseLoader, settleAttempt);
          return;
        }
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
        finish();
      },
      onCancel: () => {
        if (!approvalStarted && !this.isOrderPending) settleAttempt?.();
        this.emit(EVENTS.PURCHASE_CANCELLED);
        finish();
      },
    };
  }

  /** Syncs the order from Primer, so the purchase exists before the host reacts and does not wait for the webhook. */
  private syncOrderStatus() {
    return this.apiClient.orderStatus({ orderId: this.orderId as string });
  }

  /**
   * Primer reports success once the processor accepts the payment, but the purchase is ours only when Billing
   * confirms it. An order Billing has not settled in time is reported as pending, never as success: it can still go
   * through, so the checkout stays locked behind the loader and keeps watching the order. Running out of polls is
   * not an outcome: the order stays pending until `checkOrderStatus` finds it settled.
   */
  private async settleOrder(
    finish: () => void,
    releaseLoader: () => void,
    settle?: () => void
  ): Promise<void> {
    const settlement = { finish, releaseLoader, settle };
    const status = await this.watchOrder(
      settlement,
      ORDER_STATUS_POLL_ATTEMPTS,
      ORDER_STATUS_POLL_INTERVAL_MS
    );
    if (this.isDestroyed) {
      this.isPaymentAttemptOpen = false;
      return;
    }
    if (status !== 'processing') {
      return;
    }
    this.isOrderPending = true;
    this.pendingSettlement = settlement;
    this.emit(EVENTS.PURCHASE_PENDING, { orderId: this.orderId as string });
    await this.watchOrder(
      settlement,
      PENDING_ORDER_POLL_ATTEMPTS,
      PENDING_ORDER_POLL_INTERVAL_MS
    );
  }

  private async watchOrder(
    settlement: OrderSettlementHandlers,
    attempts: number,
    intervalMs: number
  ): Promise<OrderOutcome> {
    const wasPending = this.isOrderPending;
    // The background watch and checkOrderStatus can both see the order settle; only the first one reports it.
    const settledElsewhere = () => wasPending && !this.isOrderPending;
    let status: OrderSettlement;
    try {
      status = await this.waitForOrder(attempts, intervalMs, settlement.settle);
    } catch (error) {
      if (!settledElsewhere()) {
        this.reportOrderFailure(error, settlement.finish);
      }
      return 'failed';
    }
    if (settledElsewhere()) {
      return status;
    }
    if (this.isDestroyed || status === 'processing') {
      return 'processing';
    }
    this.completeOrder();
    settlement.releaseLoader();
    return 'succeeded';
  }

  /**
   * Asks Billing once more about an order reported as pending. A settled order is reported through the usual
   * success or failure callbacks; an order still processing stays pending.
   */
  async checkOrderStatus(): Promise<OrderOutcome> {
    if (this.#card) {
      this._ensureNotDestroyed();
      return this.#card.check();
    }
    const settlement = this.pendingSettlement;
    if (!this.isOrderPending || !settlement) {
      throw new CheckoutError('No payment is waiting for confirmation');
    }
    if (!this.orderCheck) {
      this.orderCheck = this.watchOrder(settlement, 1, 0).finally(() => {
        this.orderCheck = undefined;
      });
    }
    return this.orderCheck;
  }

  private completeOrder() {
    this.isOrderPending = false;
    this.isPaymentAttemptOpen = false;
    this.pendingSettlement = undefined;
    this._setState('completed');
    this.emit(EVENTS.SUCCESS, {
      orderId: this.orderId as string,
      status: 'succeeded',
    });
  }

  private reportOrderFailure(error: unknown, finish: () => void) {
    this.isOrderPending = false;
    this.pendingSettlement = undefined;
    if (this.isDestroyed) {
      return;
    }
    this.emit(EVENTS.PURCHASE_FAILURE, toPaymentFailure(error));
    finish();
  }

  /** Polls the order; a failed or cancelled order throws its decline. */
  private async waitForOrder(
    attempts: number,
    intervalMs: number,
    settle?: () => void
  ): Promise<OrderSettlement> {
    const wasPending = this.isOrderPending;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (attempt > 1) {
        await new Promise(resolve => setTimeout(resolve, intervalMs));
      }
      if (this.isDestroyed || (wasPending && !this.isOrderPending)) {
        return 'processing';
      }
      let response;
      try {
        response = await this.syncOrderStatus();
      } catch {
        continue;
      }
      if (
        response.status === 'success' &&
        !response.data?.action_required_token &&
        ['succeeded', 'failed', 'cancelled'].includes(
          response.data?.checkout_status
        )
      )
        settle?.();
      if (
        response.status === 'success' &&
        this.apiClient.processPaymentResponse(response).type === 'success'
      ) {
        return 'succeeded';
      }
    }
    return 'processing';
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

  private getPaymentEmailAddress = (value = this.cardEmailAddress) => {
    if (value?.trim() === this.checkoutConfig.customer.email) {
      return undefined;
    }
    const email = value?.trim() || this.checkoutConfig.customer.email;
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
    let containerElement = this.getContainerElement();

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
      containerElement = this.getContainerElement();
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
    await this.primerWrapper.renderCheckout(
      this.clientToken as string,
      checkoutOptions,
      {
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
        cardInputStyle,
        primerCheckoutTokens,
        texts: resolveTexts(this.checkoutConfig.texts),
        paymentMethodOrder,
      }
    );
  }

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

  private settleChallenge?: () => void;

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
      // Card charge must reflect the final entered address; wallets authorize their own amount, so
      // only flush the pending recalc for card payments.
      if (this.activePaymentMethodType === PaymentMethod.PAYMENT_CARD) {
        await this.flushTaxRecalc();
      }
      const [radarSessionId, airwallexDeviceId] = await Promise.all([
        this.cachedSessionResponse?.radarSessionId,
        this.cachedSessionResponse?.airwallexDeviceId,
      ]);
      const payment = {
        orderId: this.orderId as string,
        paymentMethodToken: paymentMethodTokenData.token,
        email: this.getPaymentEmailAddress(),
        countryCode: this.getPaymentCountryCode(),
        postalCode: this.getPaymentPostalCode(),
        clientMetadata: {
          radarSessionId,
          airwallexDeviceId,
        },
      };
      const settle = this.dispatchPayment();
      const paymentResponse = await this.apiClient.createPayment(payment);
      const result = this.apiClient.processPaymentResponse(
        paymentResponse,
        settle
      );
      await this._processPaymentResult(result, primerHandler, settle);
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
    if (!this.orderId) {
      primerHandler.handleFailure(
        'Order ID not found or checkout has been destroyed'
      );
      return;
    }
    try {
      this.onLoaderChangeWithRace(true);
      this._setState('processing');
      const settle = this.settleChallenge;
      this.settleChallenge = undefined;
      const resumeResponse = await this.apiClient.resumePayment({
        orderId: this.orderId as string,
        resumeToken: resumeTokenData.resumeToken,
      });
      const result = this.apiClient.processPaymentResponse(
        resumeResponse,
        settle
      );
      await this._processPaymentResult(result, primerHandler, settle);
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
    primerHandler: OnResumeSuccessHandler | OnTokenizeSuccessHandler,
    settle?: () => void
  ) {
    if (result.orderId) {
      this.orderId = result.orderId;
    }

    switch (result.type) {
      case 'success':
        settle?.();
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
        this.settleChallenge = settle;
        this._setState('action_required');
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
        this.emit(EVENTS.PURCHASE_FAILURE, error);
      },
      onTokenizeError: error => {
        this.isApplePaySheetOpen = false;
        this.emit(EVENTS.PURCHASE_FAILURE, error);
      },
      onTokenizeStart: () => {
        wasPaymentProcessedStarted = true;
      },
      onTokenizeShouldStart: data => {
        try {
          for (const mount of this.mounts) mount.check();
        } catch {
          return false;
        }
        if (data.paymentMethodType === PaymentMethod.APPLE_PAY) {
          if (this.isApplePaySheetOpen) {
            return false;
          }
          this.isApplePaySheetOpen = true;
        }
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
    if (this.primary?.protectedRoot)
      return Promise.reject(new CheckoutError('Card order cannot change'));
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
    if (this.disposal) return this.disposal;
    if (this.isDestroyed) return;
    if (this.primary?.protectedRoot) {
      this.isDestroyed = true;
      this.#negotiation.abort();
      this.disposal = this.disposeCard();
      return this.disposal;
    }
    try {
      this.stopUnhandledTelemetry();
      if (this.group) {
        this.group.release(this);
      } else {
        sessionService.invalidate(this.sessionParams());
      }
      await this.primerWrapper.destroy();
      for (const mount of this.mounts) {
        if (!mount.dispatched && !this.isPaymentAttemptOpen) mount.release();
      }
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

  private async disposeCard() {
    const safe = !this.#card || (await this.#card.destroy());
    this._setState('destroyed');
    this.orderId = null;
    this.emit(EVENTS.DESTROY);
    this.removeAllListeners();
    if (safe) {
      this.primary.release();
      this.resumeReports?.();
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
    if (this.#card) return this.#card.setDisabled(disabled);
    this.primerWrapper.disableButtons(disabled || this.counter > 0);
  }

  /** The amount is fixed from the payment start until its outcome. */
  isPriceLocked(): boolean {
    return (
      this.state === 'processing' ||
      this.isPaymentAttemptOpen ||
      (!!this.#card && this.isProcessing())
    );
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
    this.followContainer();
    this.checkRoot();
    const skin: Skin = await skinFactory(
      this.checkoutConfig,
      this.cardSessionFieldConfig
    );

    this.on(EVENTS.INPUT_ERROR, skin.onInputError);
    this.on(EVENTS.STATUS_CHANGE, skin.onStatusChange);
    this.on(EVENTS.ERROR, (error: Error) => skin.onError(error));
    if (!this.primary?.protectedRoot)
      this.on(EVENTS.LOADER_CHANGE, skin.onLoaderChange);
    if (this.primary?.protectedRoot) {
      const form = this.root.querySelector('.ff-skin-default');
      this.on(EVENTS.START_PURCHASE, () => skin.onError?.());
      this.showCardNotice = text =>
        skin.onError?.(
          text ? new Error(text) : undefined,
          PaymentMethod.PAYMENT_CARD
        );
      this.on(EVENTS.DESTROY, () => form?.remove());
    } else this.on(EVENTS.DESTROY, skin.onDestroy);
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
  private async getCardDefaultSkinCheckoutOptions(
    node: HTMLElement,
    mount: Mount
  ) {
    const CardSkin = (await import('./skins/card')).default;
    mount.checkAttachment();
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
    this.initialLoader = renderLoader(this.checkoutConfig.container, {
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
    this.initialLoader?.remove();
    this.initialLoader = undefined;
  }

  async initMethod(
    method: PaymentMethod,
    element: HTMLElement,
    callbacks: InitMethodCallbacks
  ) {
    this._ensureNotDestroyed();
    if (this.primary?.protectedRoot)
      throw new CheckoutError('Card order cannot change');
    const mount = new Mount([element], this.sessionParams());
    mount.watch(this.retireLegacy);
    this.mounts.add(mount);
    try {
      const result = await this.mountMethod(method, element, callbacks, mount);
      mount.mounted();
      return result;
    } catch (error) {
      if (this.mounts.size === 1) {
        await this.primerWrapper.destroy();
        this.retireLegacy();
      }
      if (!mount.dispatched) mount.release();
      this.mounts.delete(mount);
      throw error;
    }
  }

  private async mountMethod(
    method: PaymentMethod,
    element: HTMLElement,
    callbacks: InitMethodCallbacks,
    mount: Mount
  ) {
    this.loadPendingMethod = method;
    if (!this.isReady()) {
      await this.createSession();
    }

    mount.checkAttachment();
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
    };

    if (method === PaymentMethod.PAYMENT_CARD) {
      const cardDefaultOptions = await this.getCardDefaultSkinCheckoutOptions(
        element,
        mount
      );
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

    await this.primerWrapper.initializeHeadlessCheckout(
      this.clientToken as string,
      checkoutOptions,
      method
    );
    mount.checkAttachment();
    const methodInterface = await this.primerWrapper.initMethod(
      method,
      element,
      methodOptions
    );
    this.startUnhandledTelemetry(method);
    if (this.isTaxEnabled() && !this.lastTaxInfo) {
      this.emitSessionTaxEstimate();
    }
    return {
      ...methodInterface,
      ...(methodInterface.submit && {
        submit: async () => {
          mount.checkAttachment();
          return methodInterface.submit();
        },
      }),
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
