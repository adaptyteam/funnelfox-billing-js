/**
 * @fileoverview Primer Checkout (@primer-io/primer-js) behind the same interface as the checkout-web v2 wrapper.
 *
 * The session is created in manual approval mode: Primer tokenizes, asks us to approve the payment attempt,
 * then creates the payment and runs 3DS itself.
 */

import { ALLOWED_PAYMENT_METHODS } from './constants';
import { PaymentMethod } from './enums';
import {
  CheckoutError,
  PaymentMethodUnavailableError,
  PrimerError,
} from './errors';
import { generateId } from './utils/helpers';
import { methodsToRender, renderEachMethod } from './utils/render-methods';
import { loadPrimerCheckout } from './utils/primer-checkout-loader';
import { PRIMER_CHECKOUT_SOURCE } from './utils/primer-checkout-module';
import { isTabAtBank, redirectReturnUrl } from './redirect-return';
import {
  ensureTokens,
  renderPrimerCardForm,
} from './primer-checkout-card-form';
import type {
  CheckoutOptions,
  CheckoutRenderOptions,
  PaymentMethodInterface,
} from './types';

export interface PrimerCheckoutHooks {
  /** Runs before Primer opens the payment attempt: the last moment the session amount may change. */
  beforePayment(method: PaymentMethod): Promise<void>;
  /**
   * Returns the order when its payment now waits at the bank's page. `isCurrent` tells whether the attempt is still
   * open: it may have ended while our backend was answering.
   */
  approve(
    paymentAttemptId: string,
    isCurrent: () => boolean
  ): Promise<string | undefined>;
  onSuccess(): void;
  /**
   * `approvalError` is our backend's refusal, if the attempt failed because of it. `paymentCreated` tells whether
   * Primer had created the payment, so it may still settle.
   */
  onFailure(
    approvalError: unknown,
    paymentCreated?: boolean
  ): Promise<void> | void;
  /** `bankOrderId` is the order whose payment was waiting at the bank's page when the buyer closed it. */
  onCancel(bankOrderId?: string): void;
  /** A payment was stopped before its start because another one is being settled. */
  onRefused(error: CheckoutError): void;
  /** A payment was stopped because the session is locked: the checkout needs a new one before the buyer pays. */
  onSessionLocked(): void;
  isActive(): boolean;
  /** The checkout moved to a new session: its order and client token are now this session's. */
  onSessionRenewed?(session: unknown): void;
}

interface PrimerCheckoutApi {
  refreshSession(): Promise<void>;
  setCardholderName(cardholderName: string): void;
}

interface PaymentStartDetail {
  paymentMethodType: string;
  abortPaymentCreation(): void;
  continuePaymentCreation(data?: { idempotencyKey?: string }): void;
}

interface PaymentFailureDetail {
  payment?: { id?: string };
}

interface ApprovalDetail {
  paymentAttemptId: string;
  continueFlow(): Promise<void>;
}

/** A payment from its start to its outcome, handled by the method instance that started it even if that one is re-rendered. */
interface PaymentAttempt {
  method: PaymentMethod;
  hooks: PrimerCheckoutHooks;
  approvalError?: unknown;
  bankOrderId?: string;
  /** The bank's page replaced this one, so Primer never reports how the payment ended here. */
  hasLeftPage?: boolean;
}

/** An order whose payment was left at the bank's page: Primer refuses every other payment in its session. */
interface BankOrder {
  orderId: string;
  /** The instance asking Billing about the order; without one the next method on the session takes over. */
  settler?: PrimerCheckoutHooks;
  /** Billing's answer is known, and only a new session is missing. */
  isChecked: boolean;
  needsNewSession: boolean;
}

// By client token, not on the shared checkout: a method group keeps its session when all its methods are re-rendered.
const bankOrders = new Map<string, BankOrder>();

// Primer reports readiness within seconds; a checkout that never gets there is a failed initialization.
const READY_TIMEOUT_MS = 30000;
const RESUME_TIMEOUT_MS = 30000;
// Primer leaves for the bank a moment after the approval is answered and tells nobody when.
const REDIRECT_LEAVE_MS = 10000;
// The approval itself is given up on after 60 seconds; a script it waits for can hang longer.
const REDIRECT_APPROVAL_MS = 90000;

/**
 * One `<primer-checkout>` per client session: Primer supports a single checkout per page, while the funnel renders
 * every payment method from its own `initMethod` call. Methods render through `<primer-provider>` wherever the
 * page puts them, and the checkout element itself shows nothing. Primer dispatches its lifecycle events on the
 * checkout element, so each shared checkout hears only its own session.
 */
class SharedCheckout {
  readonly id = generateId('ff-primer-checkout-');
  readonly element: HTMLElement;
  ready: Promise<PaymentMethod[]>;
  users = 0;
  private readonly renewListeners = new Set<
    (session: unknown, clientToken: string) => void
  >();
  private settleReady?: (methods: PaymentMethod[] | Error) => void;
  private api?: PrimerCheckoutApi;
  private readonly hooksByMethod = new Map<
    PaymentMethod,
    PrimerCheckoutHooks
  >();
  private readonly gatesByMethod = new Map<
    PaymentMethod,
    () => boolean | Error
  >();
  /** A payment stopped with an error already reported: Primer's failure event that follows says nothing new. */
  private reportedAbort?: PaymentMethod;
  private attempt?: PaymentAttempt;
  private redirectApprovals = 0;
  /** Whoever finishes a bank return or changes the session: until they are done nothing else is paid. */
  private readonly holders = new Set<object>();

  constructor(
    public clientToken: string,
    options: CheckoutOptions
  ) {
    ensureTokens();
    this.element = document.createElement('primer-checkout');
    this.element.id = this.id;
    this.element.setAttribute('loader-disabled', '');
    this.element.innerHTML = '<div slot="main"></div>';
    (this.element as HTMLElement & { options: unknown }).options =
      toPrimerOptions(options);

    this.ready = this.waitReady();
    this.listen('primer:ready', event => {
      this.api = (event as CustomEvent<PrimerCheckoutApi>).detail;
    });
    this.listen('primer:methods-update', event => {
      const types = (
        (event as CustomEvent<{ type: string }[]>).detail || []
      ).map(method => method.type);
      this.settleReady?.(toAllowedMethods(types));
    });
    this.listen('primer:state-change', event => {
      const error = (event as CustomEvent<{ primerJsError?: unknown }>).detail
        ?.primerJsError;
      if (error) {
        this.settleReady?.(
          new PrimerError('Failed to initialize Primer Checkout', error)
        );
      }
    });
    this.listen('primer:payment-start', event => this.onPaymentStart(event));
    this.listen('primer:payment-approval-required', event => {
      void this.onApprovalRequired(event as CustomEvent<ApprovalDetail>);
    });
    this.listen('primer:payment-success', event => {
      this.settle(event)?.hooks.onSuccess();
    });
    this.listen('primer:payment-failure', event => {
      const settled = this.settle(event);
      const payment = (event as CustomEvent<PaymentFailureDetail>).detail
        ?.payment;
      if (settled?.method === PaymentMethod.ADYEN_IDEAL) {
        closeBankWindow();
      }
      void settled?.hooks.onFailure(settled.approvalError, !!payment);
    });
    this.listen('primer:payment-cancel', event => {
      const settled = this.settle(event);
      if (settled?.bankOrderId) {
        this.closeBankPage(settled, settled.bankOrderId);
      } else {
        settled?.hooks.onCancel();
      }
    });
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener('pageshow', this.onPageShow);

    document.body.appendChild(this.element);
    this.element.setAttribute('client-token', clientToken);
  }

  private waitReady(): Promise<PaymentMethod[]> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.settleReady = undefined;
        reject(new PrimerError('Primer Checkout did not become ready'));
      }, READY_TIMEOUT_MS);
      this.settleReady = result => {
        clearTimeout(timer);
        this.settleReady = undefined;
        if (result instanceof Error) {
          reject(result);
        } else {
          resolve(result);
        }
      };
    });
  }

  onRenew(listener: (session: unknown, clientToken: string) => void) {
    this.renewListeners.add(listener);
    return () => {
      this.renewListeners.delete(listener);
    };
  }

  /**
   * Moves the checkout to a new client session in place: Primer Checkout starts again on the new token, the methods
   * and card fields stay where the page put them. Every checkout instance using this element takes the new session.
   */
  async renew(session: unknown, clientToken: string) {
    if (checkouts.get(this.clientToken) === this) {
      checkouts.delete(this.clientToken);
    }
    const bankOrder = this.bankOrder;
    if (bankOrder) {
      bankOrders.delete(this.clientToken);
      bankOrders.set(clientToken, bankOrder);
    }
    this.clientToken = clientToken;
    checkouts.set(clientToken, this);
    this.attempt = undefined;
    this.reportedAbort = undefined;
    this.ready = this.waitReady();
    this.element.setAttribute('client-token', clientToken);
    for (const listener of [...this.renewListeners]) {
      listener(session, clientToken);
    }
    const methods = await this.ready;
    bankOrders.delete(clientToken);
    return methods;
  }

  private get bankOrder() {
    return bankOrders.get(this.clientToken);
  }

  private closeBankPage(attempt: PaymentAttempt, orderId: string) {
    bankOrders.set(this.clientToken, {
      orderId,
      isChecked: false,
      needsNewSession: !!attempt.hasLeftPage,
    });
    this.settleBankOrder(attempt.hooks);
  }

  /** Has one instance on the page ask Billing about the order: the one that paid it, or whichever is left. */
  private settleBankOrder(payer?: PrimerCheckoutHooks) {
    const bankOrder = this.bankOrder;
    if (!bankOrder || bankOrder.isChecked || bankOrder.settler) {
      return;
    }
    const settler = payer?.isActive()
      ? payer
      : (this.hooksByMethod.get(PaymentMethod.ADYEN_IDEAL) ??
        this.hooksByMethod.values().next().value);
    if (settler) {
      bankOrder.settler = settler;
      settler.onCancel(bankOrder.orderId);
    }
  }

  /** Later, so a host that destroys or renders several methods at once is done with all of them. */
  settleBankOrderSoon() {
    setTimeout(() => this.settleBankOrder(), 0);
  }

  leaveBankOrder(settler: PrimerCheckoutHooks) {
    if (this.bankOrder?.settler === settler) {
      this.bankOrder.settler = undefined;
      this.settleBankOrderSoon();
    }
  }

  markBankOrderChecked() {
    if (this.bankOrder) {
      this.bankOrder.isChecked = true;
    }
  }

  unlockSession() {
    bankOrders.delete(this.clientToken);
  }

  get needsNewSession() {
    return !!this.bankOrder?.needsNewSession;
  }

  private readonly onPageHide = () => {
    if (this.attempt?.bankOrderId && isTabAtBank()) {
      this.attempt.hasLeftPage = true;
    }
  };

  /** The buyer pressed Back on the bank's page and the browser restored this one as it was, payment in flight. */
  private readonly onPageShow = (event: PageTransitionEvent) => {
    const attempt = this.attempt;
    if (event.persisted && attempt?.hasLeftPage && attempt.bankOrderId) {
      this.endAttempt();
      this.closeBankPage(attempt, attempt.bankOrderId);
    }
  };

  /** The instance that started the payment, or one still on the page when that one was re-rendered or removed. */
  private payer({
    method,
    hooks,
  }: PaymentAttempt): PrimerCheckoutHooks | undefined {
    if (hooks.isActive()) {
      return hooks;
    }
    return (
      this.hooksByMethod.get(method) ?? this.hooksByMethod.values().next().value
    );
  }

  /** `canStart` stops a payment Primer would start: its own inputs are valid, while the skin's fields are not. */
  register(
    method: PaymentMethod,
    hooks: PrimerCheckoutHooks,
    canStart?: () => boolean | Error
  ) {
    this.hooksByMethod.set(method, hooks);
    if (canStart) {
      this.gatesByMethod.set(method, canStart);
    } else {
      this.gatesByMethod.delete(method);
    }
  }

  /**
   * Only the instance that registered the method may remove it: a re-rendered method registers before the old one
   * is destroyed. A payment that instance already started keeps it until the payment's outcome.
   */
  unregister(method: PaymentMethod, hooks: PrimerCheckoutHooks) {
    if (this.hooksByMethod.get(method) === hooks) {
      this.hooksByMethod.delete(method);
      this.gatesByMethod.delete(method);
    }
  }

  refreshSession() {
    return this.api?.refreshSession();
  }

  setCardholderName(cardholderName: string) {
    this.api?.setCardholderName(cardholderName);
  }

  get isPaying() {
    return !!this.attempt;
  }

  /** An attempt can end while its approval is in flight, and Primer may still leave for the bank after it. */
  get isApprovingRedirect() {
    return this.redirectApprovals > 0;
  }

  get isRedirectOpen() {
    return (
      this.attempt?.method === PaymentMethod.ADYEN_IDEAL ||
      this.isApprovingRedirect
    );
  }

  private holdRedirect() {
    let isHeld = true;
    this.redirectApprovals += 1;
    const release = () => {
      if (!isHeld) {
        return;
      }
      isHeld = false;
      clearTimeout(timer);
      this.redirectApprovals -= 1;
      removeIfUnused(this);
    };
    let timer = setTimeout(release, REDIRECT_APPROVAL_MS);
    return {
      release,
      releaseLater: () => {
        clearTimeout(timer);
        if (isHeld) {
          timer = setTimeout(release, REDIRECT_LEAVE_MS);
        }
      },
    };
  }

  hold(owner: object, held: boolean) {
    if (held) {
      this.holders.add(owner);
    } else {
      this.holders.delete(owner);
    }
  }

  remove() {
    window.removeEventListener('pagehide', this.onPageHide);
    window.removeEventListener('pageshow', this.onPageShow);
    this.element.remove();
  }

  private listen(type: string, listener: EventListener) {
    this.element.addEventListener(type, listener);
  }

  /**
   * The hooks a payment outcome belongs to: those of the attempt in flight, otherwise (a wallet sheet closed before
   * any payment start) the method's current ones. The payment is over, so no attempt stays in flight.
   */
  private settle(event: Event): PaymentAttempt | undefined {
    const type = (event as CustomEvent<{ paymentMethodType?: string | null }>)
      .detail?.paymentMethodType as PaymentMethod | null | undefined;
    const attempt = this.attempt;
    if (attempt && (!type || type === attempt.method)) {
      this.endAttempt();
      return attempt;
    }
    if (type && type === this.reportedAbort) {
      this.reportedAbort = undefined;
      return undefined;
    }
    const hooks = type ? this.hooksByMethod.get(type) : undefined;
    return type && hooks ? { method: type, hooks } : undefined;
  }

  private onPaymentStart(event: Event) {
    const detail = (event as CustomEvent<PaymentStartDetail>).detail;
    event.preventDefault();
    const hooks = this.hooksByMethod.get(
      detail.paymentMethodType as PaymentMethod
    );
    if (!hooks) {
      // Nobody could approve this payment, so it must not reach the approval step.
      detail.abortPaymentCreation();
      return;
    }
    const bankOrder = this.bankOrder;
    if (
      this.holders.size > 0 ||
      (bankOrder && !bankOrder.isChecked) ||
      (detail.paymentMethodType === PaymentMethod.ADYEN_IDEAL &&
        (this.isApprovingRedirect || isRedirectOpenElsewhere(this)))
    ) {
      detail.abortPaymentCreation();
      this.reportedAbort = detail.paymentMethodType as PaymentMethod;
      hooks.onRefused(
        new CheckoutError(
          'The previous payment is still processing. Please check back later.'
        )
      );
      return;
    }
    const gate =
      this.gatesByMethod.get(detail.paymentMethodType as PaymentMethod)?.() ??
      true;
    if (gate !== true) {
      detail.abortPaymentCreation();
      if (gate instanceof Error) {
        this.reportedAbort = detail.paymentMethodType as PaymentMethod;
        void hooks.onFailure(gate);
      }
      return;
    }
    if (bankOrder) {
      detail.abortPaymentCreation();
      this.reportedAbort = detail.paymentMethodType as PaymentMethod;
      hooks.onSessionLocked();
      return;
    }
    const attempt: PaymentAttempt = {
      method: detail.paymentMethodType as PaymentMethod,
      hooks,
    };
    this.attempt = attempt;
    hooks.beforePayment(attempt.method).then(
      () => detail.continuePaymentCreation(),
      error => {
        detail.abortPaymentCreation();
        if (this.attempt === attempt) {
          this.endAttempt();
        }
        void hooks.onFailure(error);
      }
    );
  }

  /** A checkout released while paying is removed only now: removing it earlier would drop the payment's outcome. */
  private endAttempt() {
    this.attempt = undefined;
    removeIfUnused(this);
  }

  private async onApprovalRequired(event: CustomEvent<ApprovalDetail>) {
    const { paymentAttemptId, continueFlow } = event.detail;
    const attempt = this.attempt;
    const hold =
      attempt?.method === PaymentMethod.ADYEN_IDEAL
        ? this.holdRedirect()
        : undefined;
    try {
      if (!attempt) {
        throw new PrimerError('No payment method is waiting for this approval');
      }
      attempt.bankOrderId = await attempt.hooks.approve(
        paymentAttemptId,
        () => this.attempt === attempt
      );
    } catch (error) {
      if (attempt) {
        attempt.approvalError = error;
      }
    }
    try {
      // Primer keeps the checkout locked until this is called, whatever our backend decided.
      await continueFlow();
    } catch (error) {
      // eslint-disable-next-line no-console
      console.warn('Primer Checkout continueFlow failed', error);
    }
    if (this.attempt === attempt) {
      // The attempt itself keeps other iDEAL payments out from here on.
      hold?.release();
    } else {
      // Even after an error: our backend may have approved a request whose answer was lost.
      hold?.releaseLater();
    }
  }
}

const checkouts = new Map<string, SharedCheckout>();

/**
 * The tab keeps one order for the bank return, and Primer names its payment only as it leaves for the bank, with
 * nothing in it that points to our order. So one iDEAL attempt at a time: otherwise the payment of one checkout could
 * be taken for the order another one saved meanwhile. A checkout the host removed from the page never ends its attempt.
 */
function isRedirectOpenElsewhere(checkout: SharedCheckout) {
  return [...checkouts.values()].some(
    other =>
      other !== checkout && other.isRedirectOpen && other.element.isConnected
  );
}

function acquireCheckout(clientToken: string, options: CheckoutOptions) {
  let checkout = checkouts.get(clientToken);
  if (!checkout) {
    checkout = new SharedCheckout(clientToken, options);
    checkouts.set(clientToken, checkout);
  }
  checkout.users += 1;
  return checkout;
}

function releaseCheckout(checkout: SharedCheckout) {
  checkout.users -= 1;
  removeIfUnused(checkout);
}

function removeIfUnused(checkout: SharedCheckout) {
  if (checkout.users > 0 || checkout.isPaying || checkout.isApprovingRedirect) {
    return;
  }
  checkout.remove();
  if (checkouts.get(checkout.clientToken) === checkout) {
    checkouts.delete(checkout.clientToken);
  }
}

/**
 * Primer opens the bank's window before the payment exists, with its dialog over the page. When the payment fails
 * before the bank's page is loaded (our backend refused it), Primer leaves both open. It closes the window with the dialog.
 */
function closeBankWindow() {
  for (const dialog of document.querySelectorAll('primer-portal-dialog')) {
    dialog.dispatchEvent(new CustomEvent('primer:dialog-close'));
  }
}

/**
 * Safari and iOS. checkout-web v2 offered Apple Pay only there. Primer Checkout loads Apple's JS SDK, which defines
 * its own ApplePaySession in other browsers to offer Apple Pay through a QR code, so only the browser's own class counts.
 */
function hasNativeApplePay() {
  const session = (
    window as unknown as { ApplePaySession?: { canMakePayments(): boolean } }
  ).ApplePaySession;
  if (!session) {
    return false;
  }
  try {
    return (
      Function.prototype.toString.call(session).includes('[native code]') &&
      session.canMakePayments()
    );
  } catch {
    return false;
  }
}

function toAllowedMethods(types: string[]): PaymentMethod[] {
  // Apple Pay outside Safari would also hide Google Pay (below) for every Chrome shopper; it stays off, as in v2.
  const methods = ALLOWED_PAYMENT_METHODS.filter(
    method =>
      types.includes(method) &&
      (method !== PaymentMethod.APPLE_PAY || hasNativeApplePay())
  );
  // Same rule as the legacy wrapper: where Apple Pay is available, Google Pay is not offered.
  if (methods.includes(PaymentMethod.APPLE_PAY)) {
    return methods.filter(method => method !== PaymentMethod.GOOGLE_PAY);
  }
  return methods;
}

// The legacy wrapper forced these on the rendered buttons with CSS (FFB-169, FFB-242); Primer Checkout draws
// its buttons in shadow DOM, so they go through its options and the wallet tokens in primer-checkout-card-form.
const WALLET_BUTTON_HEIGHT = 54;
const WALLET_BUTTON_RADIUS = 28;

function collectsApplePayEmail(options: CheckoutOptions) {
  const contactFields: string[] = [
    ...(options.applePay?.billingOptions?.requiredBillingContactFields || []),
    ...(options.applePay?.shippingOptions?.requiredShippingContactFields || []),
  ];
  return contactFields.includes('emailAddress');
}

function toPrimerOptions(options: CheckoutOptions) {
  return {
    ...(options.locale ? { locale: options.locale } : {}),
    submitButton: { useBuiltInButton: false },
    // Our skin renders its own cardholder input and validates it; Primer only receives the value, through its
    // hosted name input, which the card form mounts out of sight.
    card: { cardholderName: { visible: true, required: false } },
    // Without a return URL primer-js silently drops every redirect method (iDEAL) from the list.
    redirect: { returnUrl: redirectReturnUrl(options.returnUrl) },
    applePay: {
      buttonOptions: {
        type: options.applePay?.buttonType,
        buttonStyle: options.applePay?.buttonStyle,
      },
      // Primer Checkout collects the email as a shipping contact field only.
      ...(collectsApplePayEmail(options)
        ? { shippingOptions: { requiredShippingContactFields: ['email'] } }
        : {}),
    },
    googlePay: {
      buttonType: options.googlePay?.buttonType,
      buttonColor: options.googlePay?.buttonColor,
      buttonSizeMode: options.googlePay?.buttonSizeMode,
      buttonRadius: WALLET_BUTTON_RADIUS,
    },
    paypal: {
      style: {
        color: options.paypal?.buttonColor,
        shape: options.paypal?.buttonShape,
        label: options.paypal?.buttonLabel,
        height: options.paypal?.buttonHeight ?? WALLET_BUTTON_HEIGHT,
        borderRadius: WALLET_BUTTON_RADIUS,
      },
      paymentFlow: options.paypal?.paymentFlow,
      // The card is paid through our own card form; Primer would add PayPal's card button under the PayPal one.
      disableFunding: ['card'],
    },
  };
}

class PrimerCheckoutWrapper {
  isInitialized = false;
  private clientToken: string | null = null;
  private checkout: SharedCheckout | null = null;
  private availableMethods: PaymentMethod[] = [];
  private methodInterfaces: PaymentMethodInterface[] = [];
  private stopResume?: () => void;
  private stopRenewListener?: () => void;

  constructor(private readonly hooks: PrimerCheckoutHooks) {}

  async initializeHeadlessCheckout(
    clientToken: string,
    options: CheckoutOptions
  ) {
    try {
      await loadPrimerCheckout();
    } catch (error) {
      throw new PrimerError(
        `Failed to load Primer Checkout from ${PRIMER_CHECKOUT_SOURCE || 'an unknown location'}`,
        error
      );
    }
    if (!this.checkout) {
      this.clientToken = clientToken;
      this.checkout = acquireCheckout(clientToken, options);
      this.stopRenewListener = this.checkout.onRenew((session, token) => {
        this.clientToken = token;
        this.hooks.onSessionRenewed?.(session);
      });
    }
    try {
      this.availableMethods = await this.checkout.ready;
      if (this.availableMethods.length === 0) {
        throw new PrimerError('No allowed payment methods found');
      }
    } catch (error) {
      // A broken checkout must not be handed to the next attempt with the same session.
      this.stopRenewListener?.();
      releaseCheckout(this.checkout);
      this.checkout = null;
      this.clientToken = null;
      throw error;
    }
    options.onAvailablePaymentMethodsLoad?.(this.availableMethods);
  }

  async initMethod(
    method: PaymentMethod,
    htmlNode: HTMLElement,
    options: CheckoutRenderOptions
  ): Promise<PaymentMethodInterface> {
    const checkout = this.checkout;
    if (!checkout) {
      throw new PrimerError('Primer Checkout not initialized');
    }
    if (!this.availableMethods.includes(method)) {
      options.onMethodRenderError?.(method);
      throw new PaymentMethodUnavailableError(method);
    }
    checkout.register(method, this.hooks);

    const provider = document.createElement('primer-provider');
    provider.setAttribute('checkout-id', checkout.id);
    let methodInterface: PaymentMethodInterface;
    const removeMethod = () => {
      checkout.unregister(method, this.hooks);
      provider.remove();
      this.methodInterfaces = this.methodInterfaces.filter(
        item => item !== methodInterface
      );
    };

    if (method === PaymentMethod.PAYMENT_CARD && options.cardElements) {
      const cardForm = renderPrimerCardForm(
        provider,
        htmlNode,
        options.cardElements,
        options,
        cardholderName => checkout.setCardholderName(cardholderName)
      );
      checkout.register(method, this.hooks, cardForm.ownFieldsValid);
      methodInterface = {
        setDisabled: cardForm.setDisabled,
        submit: cardForm.submit,
        destroy: () => {
          cardForm.destroy();
          removeMethod();
        },
      };
    } else {
      const component = document.createElement(
        method === PaymentMethod.PAYMENT_CARD
          ? 'primer-card-form'
          : 'primer-payment-method'
      );
      if (method !== PaymentMethod.PAYMENT_CARD) {
        component.setAttribute('type', method);
        ensureTokens();
        provider.classList.add('ff-primer-wallet');
      }
      provider.appendChild(component);
      htmlNode.appendChild(provider);
      methodInterface = {
        setDisabled: (disabled: boolean) => {
          component.toggleAttribute('disabled', disabled);
        },
        submit: async () => {
          if (method === PaymentMethod.PAYMENT_CARD) {
            component.dispatchEvent(
              new CustomEvent('primer:card-submit', {
                bubbles: true,
                composed: true,
              })
            );
          }
        },
        destroy: removeMethod,
      };
    }
    options.onMethodRender?.(method);
    this.methodInterfaces.push(methodInterface);
    checkout.settleBankOrderSoon();
    return methodInterface;
  }

  async renderCheckout(
    clientToken: string,
    checkoutOptions: CheckoutOptions,
    renderOptions: CheckoutRenderOptions
  ) {
    await this.initializeHeadlessCheckout(clientToken, checkoutOptions);
    // The secure card inputs take their text colours from the checkout element, so they are set before mounting.
    for (const [name, value] of Object.entries(
      renderOptions.primerCheckoutTokens ?? {}
    )) {
      this.checkout?.element.style.setProperty(name, value);
    }
    if (!renderOptions.paymentButtonElements?.ideal) {
      // An integration without an iDEAL container keeps today's methods when Primer starts offering iDEAL.
      this.availableMethods = this.availableMethods.filter(
        method => method !== PaymentMethod.ADYEN_IDEAL
      );
    }
    renderOptions.onMethodsAvailable?.(this.availableMethods);
    const buttonNodes: Partial<Record<PaymentMethod, HTMLElement>> = {
      [PaymentMethod.PAYPAL]: renderOptions.paymentButtonElements?.paypal,
      [PaymentMethod.GOOGLE_PAY]:
        renderOptions.paymentButtonElements?.googlePay,
      [PaymentMethod.APPLE_PAY]: renderOptions.paymentButtonElements?.applePay,
      [PaymentMethod.ADYEN_IDEAL]:
        renderOptions.paymentButtonElements?.ideal ?? undefined,
    };
    await renderEachMethod(
      methodsToRender(this.availableMethods, renderOptions.paymentMethodOrder),
      method => {
        const node =
          method === PaymentMethod.PAYMENT_CARD
            ? renderOptions.container
            : buttonNodes[method];
        return node ? this.initMethod(method, node, renderOptions) : undefined;
      }
    );
    this.isInitialized = true;
  }

  /**
   * Finishes the payment the buyer comes back to from the bank's page: Primer Checkout started on the return token
   * resumes the payment by itself and reports its outcome. The order is settled by the caller either way, so a
   * checkout that fails to load or stays silent only ends the wait.
   */
  async resumeRedirectPayment(clientToken: string, options: CheckoutOptions) {
    await loadPrimerCheckout();
    if (!this.checkout) {
      return;
    }
    const element = document.createElement('primer-checkout');
    element.setAttribute('loader-disabled', '');
    element.hidden = true;
    (element as HTMLElement & { options: unknown }).options =
      toPrimerOptions(options);
    try {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, RESUME_TIMEOUT_MS);
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        this.stopResume = done;
        element.addEventListener('primer:payment-success', done);
        element.addEventListener('primer:payment-failure', done);
        // Primer gives up on the payment here; its outcome comes from Billing, as after any other end.
        element.addEventListener('primer:payment-cancel', done);
        element.addEventListener('primer:state-change', event => {
          if (
            (event as CustomEvent<{ primerJsError?: unknown }>).detail
              ?.primerJsError
          ) {
            done();
          }
        });
        document.body.appendChild(element);
        element.setAttribute('client-token', clientToken);
      });
    } finally {
      this.stopResume = undefined;
      element.remove();
    }
  }

  /**
   * Moves this checkout, and every other one on the same Primer Checkout, to a new client session. The others get it
   * even when this one is destroyed meanwhile, and nothing is paid in the old session until then.
   */
  async renewSession(
    createSession: () => Promise<{ session: unknown; clientToken: string }>
  ) {
    const checkout = this.checkout;
    if (!checkout) {
      throw new PrimerError('Primer Checkout not initialized');
    }
    const renewal = {};
    checkout.hold(renewal, true);
    checkout.markBankOrderChecked();
    try {
      const { session, clientToken } = await createSession();
      if (checkout.users > 0) {
        this.availableMethods = await checkout.renew(session, clientToken);
      }
    } finally {
      checkout.hold(renewal, false);
    }
  }

  /** The payment left at the bank's page is over, so its session takes payments again. */
  unlockSession() {
    this.checkout?.unlockSession();
  }

  /** Whether Primer still has the payment in flight on this page, so even an unlocked session takes no other one. */
  get needsNewSession() {
    return !!this.checkout?.needsNewSession;
  }

  /** Other methods of the session cannot start a payment while the one the buyer came back with is unsettled. */
  holdPayments(held: boolean) {
    this.checkout?.hold(this, held);
  }

  /** The buyer has already paid another order: this page takes no payment more, whoever of its methods stays. */
  blockPayments() {
    this.checkout?.hold(this.checkout, true);
  }

  disableButtons(disabled: boolean) {
    for (const methodInterface of this.methodInterfaces) {
      methodInterface.setDisabled(disabled);
    }
  }

  refreshClientSession() {
    return this.checkout?.refreshSession();
  }

  async destroy() {
    this.stopResume?.();
    this.checkout?.hold(this, false);
    for (const methodInterface of [...this.methodInterfaces]) {
      methodInterface.destroy?.();
    }
    this.stopRenewListener?.();
    this.stopRenewListener = undefined;
    if (this.checkout) {
      this.checkout.leaveBankOrder(this.hooks);
      releaseCheckout(this.checkout);
    }
    this.checkout = null;
    this.clientToken = null;
    this.isInitialized = false;
  }
}

export default PrimerCheckoutWrapper;
