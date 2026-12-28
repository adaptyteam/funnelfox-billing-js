import CheckoutInstance, {
  TAX_RECALC_DEBOUNCE_MS,
  type CheckoutGroup,
} from './checkout';
import APIClient from './api-client';
import { DEFAULTS } from './constants';
import { CheckoutError, PaymentMethodUnavailableError } from './errors';
import sessionService, {
  type SessionParams,
} from './shared/services/session-service';
import { methodCheckoutConfig } from './method-config';
import { generateId, resolveTaxDisplay } from './utils/helpers';
import { getErrorImage } from './utils/error-image';
import { loadReportNow } from './utils/load-report';
import type { PaymentMethod } from './enums';
import type {
  CreateClientSessionResponse,
  DisplayLocaleOptions,
  InitializedPaymentMethod,
  MethodGroupMethodOptions,
  MetadataType,
  MethodGroup,
  MethodGroupOptions,
} from './types';

export class PaymentMethodGroup implements MethodGroup, CheckoutGroup {
  private readonly id = generateId('group_');
  private readonly members = new Set<CheckoutInstance>();
  private payer?: CheckoutInstance;
  private readonly apiClient: APIClient;
  private sessionRequest?: Promise<CreateClientSessionResponse>;
  private sessionKey?: SessionParams;
  private current: {
    priceId: string;
    displayCurrency?: string;
    displayCountry?: string;
    meta?: MetadataType;
  };
  private appliedPrice?: string;
  private priceUpdate: Promise<void> = Promise.resolve();
  private recalcTimer?: ReturnType<typeof setTimeout>;
  private recalcSeq = 0;
  private isSwitchingPrice = false;
  private recalcDeferred = false;
  private isDestroyed = false;

  constructor(private readonly options: MethodGroupOptions) {
    this.current = {
      priceId: options.priceId,
      displayCurrency: options.displayCurrency,
      displayCountry: options.displayCountry,
      meta: options.meta,
    };
    this.apiClient = new APIClient({
      baseUrl: options.baseUrl || DEFAULTS.BASE_URL,
      orgId: options.orgId,
      timeout: DEFAULTS.REQUEST_TIMEOUT,
      retryAttempts: DEFAULTS.RETRY_ATTEMPTS,
    });
  }

  async initMethod(
    method: PaymentMethod,
    htmlNode: HTMLElement,
    options: MethodGroupMethodOptions = {}
  ): Promise<InitializedPaymentMethod> {
    if (this.isDestroyed) throw new CheckoutError('Group has been destroyed');
    const startedAt = loadReportNow();
    const { style, card, applePay, googlePay, paypal, ...callbacks } = options;
    const checkout = new CheckoutInstance({
      orgId: this.options.orgId,
      baseUrl: this.options.baseUrl,
      checkoutConfig: methodCheckoutConfig({
        ...this.options,
        ...(style && { style }),
        ...(card && { card }),
        ...(applePay && { applePay }),
        ...(googlePay && { googlePay }),
        ...(paypal && { paypal }),
        ...this.current,
        sessionScope: [this.options.sessionScope, this.id]
          .filter(Boolean)
          .join(':'),
      }),
      group: this,
      loadReport: { entry: 'methodGroup', startedAt },
    });
    this.members.add(checkout);
    try {
      const handle = await checkout.initMethod(method, htmlNode, callbacks);
      checkout._ensureNotDestroyed();
      return handle;
    } catch (error) {
      if (checkout.isDestroyed) throw error;
      void checkout.destroy();
      this.members.delete(checkout);
      if (
        error instanceof PaymentMethodUnavailableError ||
        checkout.isDestroyed
      ) {
        throw error;
      }
      checkout.reportLoadFailure(error);
      getErrorImage(this.options.orgId, {
        baseUrl: this.options.baseUrl,
        message: error.message,
        code: error.code,
        req_id: error?.response?.req_id,
      });
      throw error;
    }
  }

  session(params: SessionParams): Promise<CreateClientSessionResponse> {
    if (!this.sessionRequest) {
      const request = sessionService.createSession({
        ...params,
        integration: 'primer',
      });
      this.sessionKey = params;
      this.sessionRequest = request;
      request.then(
        response => {
          if (response.status === 'error' && this.sessionRequest === request) {
            this.sessionRequest = undefined;
          }
        },
        () => {
          if (this.sessionRequest === request) {
            this.sessionRequest = undefined;
          }
        }
      );
    }
    return this.sessionRequest;
  }

  /** Members move to a new session together: the old one is locked by a payment left waiting at the bank. */
  renewSession(params: SessionParams): Promise<CreateClientSessionResponse> {
    sessionService.invalidate({
      ...(this.sessionKey ?? params),
      integration: 'primer',
    });
    this.sessionRequest = undefined;
    return this.session(params);
  }

  updatePrice(
    newPriceId: string,
    clientMetadata?: MetadataType,
    displayLocale?: DisplayLocaleOptions
  ): Promise<void> {
    const update = this.priceUpdate.then(() =>
      this.applyPrice(newPriceId, clientMetadata, displayLocale)
    );
    this.priceUpdate = update.then(
      () => undefined,
      () => undefined
    );
    return update;
  }

  private async applyPrice(
    newPriceId: string,
    clientMetadata?: MetadataType,
    displayLocale?: DisplayLocaleOptions
  ): Promise<void> {
    const displayCurrency =
      displayLocale?.displayCurrency ?? this.current.displayCurrency;
    const displayCountry =
      displayLocale?.displayCountry ?? this.current.displayCountry;
    const signature = JSON.stringify([
      newPriceId,
      clientMetadata ?? null,
      displayCurrency ?? null,
      displayCountry ?? null,
    ]);
    const [lead, ...others] = this.members;
    if (!lead || signature === this.appliedPrice) {
      return;
    }
    // Members share one session, so a payment any of them started fixes the amount for all.
    if ([...this.members].some(member => member.isPriceLocked())) {
      throw new CheckoutError(
        'Cannot update price while payment is processing'
      );
    }
    this.cancelTaxRecalc();
    this.isSwitchingPrice = true;
    this.recalcDeferred = false;
    const locale = { displayCurrency, displayCountry };
    let results: PromiseSettledResult<void>[];
    try {
      await lead.applyGroupPrice(newPriceId, clientMetadata, locale, true);
      this.appliedPrice = signature;
      this.current = {
        priceId: newPriceId,
        displayCurrency,
        displayCountry,
        meta: { ...this.current.meta, ...clientMetadata },
      };
      results = await Promise.allSettled(
        others.map(member =>
          member.applyGroupPrice(newPriceId, clientMetadata, locale, false)
        )
      );
    } catch (error) {
      this.finishPriceSwitch(false);
      throw error;
    }
    this.finishPriceSwitch(true);
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    );
    if (failure) {
      throw failure.reason;
    }
  }

  scheduleTaxRecalc(): void {
    if (this.isSwitchingPrice) {
      this.recalcDeferred = true;
      return;
    }
    const hadPending = this.cancelTaxRecalc();
    if (!this.taxAddress()) {
      if (hadPending) {
        this.members.forEach(member => member.restoreTaxInfo());
      }
      return;
    }
    this.members.forEach(member => member.notifyTaxPending());
    if (this.isDestroyed || !this.members.size) return;
    this.recalcTimer = setTimeout(() => {
      this.recalcTimer = undefined;
      void this.runTaxRecalc();
    }, TAX_RECALC_DEBOUNCE_MS);
  }

  async flushTaxRecalc(): Promise<void> {
    this.cancelTaxRecalc();
    await this.runTaxRecalc();
  }

  release(checkout: CheckoutInstance): void {
    this.members.delete(checkout);
    if (!this.members.size || this.payer === checkout) {
      this.cancelTaxRecalc();
    }
  }

  isPaying(): boolean {
    return this.isDestroyed || !!this.payer;
  }

  setPaying(checkout: CheckoutInstance, isPaying: boolean): void {
    if (isPaying && (this.isDestroyed || this.payer)) return;
    if (!isPaying && this.payer !== checkout) {
      return;
    }
    this.payer = isPaying ? checkout : undefined;
    for (const member of this.members) {
      if (this.isDestroyed || this.payer !== (isPaying ? checkout : undefined))
        break;
      if (member !== checkout) {
        member.setLockedByGroup(isPaying);
      }
    }
  }

  async destroy(): Promise<void> {
    if (this.isDestroyed) {
      return;
    }
    this.isDestroyed = true;
    this.cancelTaxRecalc();
    if (this.sessionKey) {
      sessionService.invalidate({ ...this.sessionKey, integration: 'primer' });
    }
    this.sessionRequest = undefined;
    await Promise.all([...this.members].map(member => member.destroy()));
  }

  private finishPriceSwitch(priceApplied: boolean): void {
    this.isSwitchingPrice = false;
    const recalcDeferred = this.recalcDeferred;
    this.recalcDeferred = false;
    if (!priceApplied && !recalcDeferred) {
      return;
    }
    if ([...this.members].some(member => member.taxEnabled())) {
      this.scheduleTaxRecalc();
    }
  }

  private cancelTaxRecalc(): boolean {
    this.recalcSeq++;
    if (!this.recalcTimer) {
      return false;
    }
    clearTimeout(this.recalcTimer);
    this.recalcTimer = undefined;
    return true;
  }

  private taxAddress(): { countryCode: string; postalCode?: string } | null {
    const addresses = [...this.members].map(member => member.getTaxAddress());
    const address =
      addresses.find(candidate => candidate.entered && candidate.countryCode) ??
      addresses.find(candidate => candidate.countryCode);
    return address?.countryCode
      ? { countryCode: address.countryCode, postalCode: address.postalCode }
      : null;
  }

  private async runTaxRecalc(): Promise<void> {
    const seq = ++this.recalcSeq;
    const address = this.taxAddress();
    const session = this.sessionRequest ? await this.sessionRequest : null;
    if (
      seq !== this.recalcSeq ||
      !address ||
      !session ||
      session.status === 'error'
    ) {
      return;
    }
    const { orderId, clientToken } =
      this.apiClient.processSessionResponse(session);
    try {
      const tax = await this.apiClient.recalculateTax({
        orderId,
        clientToken: clientToken ?? '',
        countryCode: address.countryCode,
        postalCode: address.postalCode,
      });
      if (seq !== this.recalcSeq) {
        return;
      }
      const info = {
        amountTotal: tax.amount_total,
        currency: tax.currency,
        ...resolveTaxDisplay(tax),
      };
      this.members.forEach(member => member.receiveTaxInfo(info));
    } catch (error) {
      if (seq !== this.recalcSeq) {
        return;
      }
      this.members.forEach(member => member.receiveTaxError(error as Error));
    }
  }
}
