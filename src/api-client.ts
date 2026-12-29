/**
 * @fileoverview API client for Funnefox backend integration
 */

import {
  API_ENDPOINTS,
  APPROVE_PAYMENT_TIMEOUT_MS,
  DEFAULTS,
  SDK_VERSION,
} from './constants';
import { APIError, NetworkError } from './errors';
import {
  CreateClientSessionOptions,
  CreateClientSessionRequest,
  CreateClientSessionResponse,
  CreatePaymentRequest,
  CreatePaymentResponse,
  MetadataType,
  OneClickRequest,
  OneClickWalletSessionData,
  PaymentProcessResult,
  TaxRecalculationData,
  TaxRecalculationResponse,
} from './types';
import { retry, withTimeout } from './utils/helpers';
import { createIdempotencyKey } from './utils/idempotency-key';
import {
  normalizeDisplayCountry,
  normalizeDisplayCurrency,
} from './utils/display-locale';

export function hasErrorCode(error: unknown, code: string): boolean {
  return (
    error instanceof APIError &&
    getResponseErrorCodes(error.response).includes(code)
  );
}

/** Billing may have done what the request asked for: no answer, an unreadable one, or one sent too early. */
export function isUnknownOutcome(error: unknown): boolean {
  if (error instanceof NetworkError) return true;
  if (error instanceof APIError) {
    const status = error.statusCode;
    return (
      status == null ||
      status < 400 ||
      status >= 500 ||
      status === 408 ||
      hasErrorCode(error, 'idempotency_key_in_progress')
    );
  }
  return false;
}

interface APIClientConfig {
  baseUrl: string;
  orgId: string;
  timeout?: number;
  retryAttempts?: number;
}

function parseRetryAfter(response: Response): number | null {
  const seconds = Number(response.headers?.get('Retry-After'));
  if (
    (response.status !== 429 && response.status !== 409) ||
    !Number.isFinite(seconds) ||
    seconds <= 0
  ) {
    return null;
  }
  return Math.min(seconds * 1000, DEFAULTS.MAX_RETRY_AFTER);
}

function retryAfterMs(error: unknown): number | null {
  return error instanceof APIError ? error.retryAfterMs : null;
}

class APIClient {
  baseUrl: string;
  orgId: string;
  timeout: number;
  retryAttempts: number;

  constructor(config: APIClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
    this.orgId = config.orgId;
    this.timeout = config.timeout || 30000;
    this.retryAttempts = config.retryAttempts || 3;
  }

  async request(endpoint: string, options: RequestInit = {}) {
    const url = `${this.baseUrl}/${this.orgId}${endpoint}`;
    const requestOptions: RequestInit = {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-SDK-Version': SDK_VERSION,
        ...(options.headers || {}),
      },
      ...options,
    };

    let lostAnswer: unknown;
    try {
      return await retry(
        async () => {
          try {
            return await withTimeout(
              this._makeRequest(url, requestOptions),
              this.timeout,
              'Request timed out',
              options.signal
            );
          } catch (error) {
            if (!(error instanceof APIError) || isUnknownOutcome(error))
              lostAnswer = error;
            throw error;
          }
        },
        options.signal && endpoint === API_ENDPOINTS.RESUME_PAYMENT
          ? 1
          : this.retryAttempts,
        DEFAULTS.RETRY_BASE_DELAY,
        retryAfterMs,
        options.signal
      );
    } catch (caught: unknown) {
      // The rate limit refuses this try only: an earlier one, its answer lost, may have charged the buyer. Only a
      // caller with a signal, the legacy checkout, goes on to look for that payment.
      const isPaymentLost =
        lostAnswer !== undefined &&
        options.signal !== undefined &&
        endpoint === API_ENDPOINTS.CREATE_PAYMENT &&
        caught instanceof APIError &&
        caught.statusCode === 429;
      const error = isPaymentLost ? lostAnswer : caught;
      if (error instanceof Error && error.name === 'APIError') {
        throw error;
      }
      throw new NetworkError('Network request failed', error);
    }
  }

  /**
   * Sends the request exactly once: no retry and, without `timeoutMs`, no client timeout
   * (FFB-704, decision 9).
   * Same URL, headers and error classes as `request()`. Used only by `silentPurchase`'s
   * `handle3DS` mode for `one_click` and `resume_payment`, which must not be POSTed twice;
   * `one_click` is re-sent by the caller only with the same idempotency key.
   */
  async requestOnce(
    endpoint: string,
    options: RequestInit = {},
    timeoutMs?: number
  ) {
    const url = `${this.baseUrl}/${this.orgId}${endpoint}`;
    const requestOptions: RequestInit = {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-SDK-Version': SDK_VERSION,
        ...(options.headers || {}),
      },
      ...options,
    };

    try {
      const request = this._makeRequest(url, requestOptions);
      return await (timeoutMs
        ? withTimeout(request, timeoutMs, 'Request timed out')
        : request);
    } catch (error: unknown) {
      if (error instanceof APIError) {
        // Same instance, enriched: _makeRequest leaves errorCode empty; fill it from the body.
        error.errorCode ??= getResponseErrorCodes(error.response)[0] ?? null;
        throw error;
      }
      if (error instanceof Error && error.name === 'NetworkError') {
        throw error;
      }
      throw new NetworkError('Network request failed', error);
    }
  }

  async _makeRequest(url: string, options: RequestInit) {
    let response: Response;
    try {
      response = await fetch(url, options);
    } catch (error: unknown) {
      if (error instanceof Error && error.name === 'NetworkError') {
        throw error;
      }
      throw new NetworkError('Network request failed', error);
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new APIError('Invalid JSON response', response.status, {});
    }

    if (!response.ok) {
      const d = data as {
        error?: { msg: string }[];
      };
      const message = d.error?.[0]?.msg || 'Failed to create payment';
      throw new APIError(message, response.status, {
        response: data,
        retryAfterMs: parseRetryAfter(response),
      });
    }
    return data;
  }

  async createClientSession(
    params: CreateClientSessionOptions
  ): Promise<CreateClientSessionResponse> {
    const payload: CreateClientSessionRequest = {
      region: params.region || 'default',
      integration_type: params.integration ?? 'primer',
      pp_ident: params.priceId,
      external_id: params.externalId,
      email_address: params.email,
      client_metadata: params.clientMetadata || {},
    };
    if (params.countryCode !== undefined) {
      payload.country_code = params.countryCode;
    }
    const displayCurrency = normalizeDisplayCurrency(params.displayCurrency);
    if (displayCurrency) {
      payload.display_currency_code = displayCurrency;
    }
    const displayCountry = normalizeDisplayCountry(params.displayCountry);
    if (displayCountry) {
      payload.display_country_code = displayCountry;
    }
    return (await this.request(API_ENDPOINTS.CREATE_CLIENT_SESSION, {
      method: 'POST',
      body: JSON.stringify(payload),
    })) as CreateClientSessionResponse;
  }

  async updateClientSession(params: {
    orderId: string;
    clientToken: string;
    priceId: string;
    clientMetadata?: MetadataType;
    displayCurrency?: string;
    displayCountry?: string;
  }) {
    const payload: Record<string, unknown> = {
      order_id: params.orderId,
      client_token: params.clientToken,
      pp_ident: params.priceId,
      client_metadata: params.clientMetadata || {},
    };
    const displayCurrency = normalizeDisplayCurrency(params.displayCurrency);
    if (displayCurrency) {
      payload.display_currency_code = displayCurrency;
    }
    const displayCountry = normalizeDisplayCountry(params.displayCountry);
    if (displayCountry) {
      payload.display_country_code = displayCountry;
    }
    return await this.request(API_ENDPOINTS.UPDATE_CLIENT_SESSION, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async createPayment(params: {
    orderId: string;
    paymentMethodToken: string;
    email?: string;
    countryCode?: string;
    postalCode?: string;
    subdivision?: string;
    taxCalculationId?: string;
    clientMetadata?: MetadataType;
    signal?: AbortSignal;
    idempotencyKey?: string;
    /** Sends the request without retries. */
    once?: boolean;
  }): Promise<CreatePaymentResponse> {
    const payload: CreatePaymentRequest = {
      order_id: params.orderId,
      payment_method_token: params.paymentMethodToken,
      client_metadata: params.clientMetadata || {},
    };
    if (params.email !== undefined) {
      payload.email_address = params.email;
    }
    if (params.countryCode !== undefined) {
      payload.country_code = params.countryCode;
    }
    if (params.postalCode !== undefined) {
      payload.postal_code = params.postalCode;
    }
    if (params.subdivision !== undefined) {
      payload.subdivision = params.subdivision;
    }
    if (params.taxCalculationId !== undefined) {
      payload.tax_calculation_id = params.taxCalculationId;
    }
    // One key per Pay press, so the retries below are answered with the first result instead of a second charge.
    const idempotencyKey = params.idempotencyKey ?? createIdempotencyKey();
    if (idempotencyKey) {
      payload.idempotency_key = idempotencyKey;
    }
    const options = {
      ...(params.signal && { signal: params.signal }),
      method: 'POST',
      body: JSON.stringify(payload),
    };
    return (await (params.once
      ? this.requestOnce(API_ENDPOINTS.CREATE_PAYMENT, options)
      : this.request(
          API_ENDPOINTS.CREATE_PAYMENT,
          options
        ))) as CreatePaymentResponse;
  }

  /** Primer Checkout: approve the payment attempt Primer opened after tokenizing. */
  async approvePayment(params: {
    orderId: string;
    paymentAttemptId: string;
    clientToken: string;
    email?: string;
    countryCode?: string;
    postalCode?: string;
    clientMetadata?: MetadataType;
  }): Promise<CreatePaymentResponse> {
    const payload: Record<string, unknown> = {
      order_id: params.orderId,
      payment_attempt_id: params.paymentAttemptId,
      client_token: params.clientToken,
      client_metadata: params.clientMetadata || {},
    };
    if (params.email !== undefined) {
      payload.email_address = params.email;
    }
    if (params.countryCode !== undefined) {
      payload.country_code = params.countryCode;
    }
    if (params.postalCode !== undefined) {
      payload.postal_code = params.postalCode;
    }
    // Once: a refusal (double purchase, attempt expired) is final, and a resend only aborts the attempt again.
    // Bounded well inside Primer's fixed 90 s approval window, so the checkout is unlocked before the attempt expires.
    return (await withTimeout(
      this.requestOnce(API_ENDPOINTS.APPROVE_PAYMENT, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
      APPROVE_PAYMENT_TIMEOUT_MS,
      'approve_payment timed out'
    )) as CreatePaymentResponse;
  }

  /** Legacy recovery owns its deadline and retries; Primer Checkout keeps the normal request policy. */
  async orderStatus(
    params: { orderId: string },
    signal?: AbortSignal
  ): Promise<CreatePaymentResponse> {
    const options = {
      method: 'POST',
      body: JSON.stringify({ order_id: params.orderId }),
    };
    return (await (signal
      ? this.requestOnce(API_ENDPOINTS.ORDER_STATUS, { ...options, signal })
      : this.request(
          API_ENDPOINTS.ORDER_STATUS,
          options
        ))) as CreatePaymentResponse;
  }

  async recalculateTax(params: {
    orderId: string;
    clientToken: string;
    countryCode: string;
    postalCode?: string;
    subdivision?: string;
  }): Promise<TaxRecalculationData> {
    const payload: Record<string, string> = {
      order_id: params.orderId,
      client_token: params.clientToken,
      country_code: params.countryCode,
    };
    if (params.postalCode) {
      payload.postal_code = params.postalCode;
    }
    if (params.subdivision) {
      payload.subdivision = params.subdivision;
    }
    const raw = (await this.request(API_ENDPOINTS.RECALCULATE_TAX, {
      method: 'POST',
      body: JSON.stringify(payload),
    })) as TaxRecalculationResponse;
    if (raw.status === 'error' || !raw.data) {
      const firstError = raw.error?.[0];
      throw new APIError(firstError?.msg || 'Tax recalculation failed', null, {
        errorCode: firstError?.code,
        errorType: firstError?.type,
        requestId: raw.req_id,
        response: raw,
      });
    }
    return raw.data;
  }

  async resumePayment(params: {
    orderId: string;
    resumeToken: string;
    signal?: AbortSignal;
  }): Promise<CreatePaymentResponse> {
    const payload = {
      order_id: params.orderId,
      resume_token: params.resumeToken,
    };
    return (await this.request(API_ENDPOINTS.RESUME_PAYMENT, {
      ...(params.signal && { signal: params.signal }),
      method: 'POST',
      body: JSON.stringify(payload),
    })) as CreatePaymentResponse;
  }

  processSessionResponse(response: CreateClientSessionResponse) {
    if (response.status === 'error') {
      const firstError = response.error?.[0];
      const message = firstError?.msg || 'Session creation failed';
      throw new APIError(message, null, {
        errorCode: firstError?.code,
        errorType: firstError?.type,
        requestId: response.req_id,
        response,
      });
    }
    const data = response.data;
    return {
      type: 'session_created',
      orderId: data.order_id,
      clientToken: data.client_token,
    };
  }

  processPaymentResponse(
    response: CreatePaymentResponse
  ): PaymentProcessResult {
    if (response.status === 'error') {
      const firstError = response.error?.[0];
      const message = firstError?.msg || 'Payment request failed';
      throw new APIError(message, null, {
        errorCode: firstError?.code,
        errorType: firstError?.type,
        response,
      });
    }

    const data = response.data;

    if (data.action_required_token) {
      return {
        type: 'action_required',
        orderId: data.order_id,
        clientToken: data.action_required_token,
      };
    }

    if (data.checkout_status) {
      switch (data.checkout_status) {
        case 'succeeded':
          return {
            type: 'success',
            orderId: data.order_id,
            status: 'succeeded',
          };
        case 'failed':
          throw new APIError(
            data.failed_message_for_user || 'Payment failed',
            null,
            {
              response,
              declineCode: data.decline_code,
              declineCodeSource: data.decline_code_source,
              orderId: data.order_id,
            }
          );
        case 'cancelled':
          throw new APIError('Payment was cancelled by user', null, {
            response,
            orderId: data.order_id,
          });
        case 'processing':
          return {
            type: 'processing',
            orderId: data.order_id,
            status: 'processing',
          };
        default:
          throw new APIError(
            `Unhandled checkout status: ${data.checkout_status}`,
            null,
            { response }
          );
      }
    }
    throw new APIError('Invalid payment response format', null, { response });
  }

  async oneClick(payload?: OneClickRequest) {
    return (await this.request(API_ENDPOINTS.ONE_CLICK, {
      method: 'POST',
      body: JSON.stringify(payload),
    })) as CreatePaymentResponse;
  }

  /** `one_click`, POSTed exactly once (see `requestOnce`). */
  async oneClickOnce(payload: OneClickRequest, timeoutMs?: number) {
    return (await this.requestOnce(
      API_ENDPOINTS.ONE_CLICK,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      timeoutMs
    )) as CreatePaymentResponse;
  }

  /** `one_click_wallet_session`: prepares the wallet re-auth button of a one-click upsell. */
  async oneClickWalletSession(
    payload: {
      pp_ident: string;
      external_id: string;
      client_metadata: Record<string, unknown>;
      display_currency_code?: string;
      cit_card_networks?: string[];
    },
    timeoutMs?: number
  ) {
    return (await this.requestOnce(
      API_ENDPOINTS.ONE_CLICK_WALLET_SESSION,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      timeoutMs
    )) as { status: string; data?: OneClickWalletSessionData; error?: unknown };
  }

  /** `resume_payment`, POSTed exactly once (see `requestOnce`). */
  async resumePaymentOnce(params: {
    orderId: string;
    resumeToken: string;
  }): Promise<CreatePaymentResponse> {
    return (await this.requestOnce(API_ENDPOINTS.RESUME_PAYMENT, {
      method: 'POST',
      body: JSON.stringify({
        order_id: params.orderId,
        resume_token: params.resumeToken,
      }),
    })) as CreatePaymentResponse;
  }

  async createSimpleClientSession(params: { countryCode?: string }) {
    const payload: Record<string, string> = {
      region: 'default',
      integration_type: 'primer',
    };
    if (params.countryCode) {
      payload.country_code = params.countryCode;
    }
    return (await this.request(API_ENDPOINTS.CREATE_SIMPLE_CLIENT_SESSION, {
      method: 'POST',
      body: JSON.stringify(payload),
    })) as CreateClientSessionResponse;
  }
}

/**
 * Returns the `error[].code` values of a backend error envelope
 * (`{status: 'error', error: [{msg, code, type}]}`), e.g. from `APIError.response`.
 */
export function getResponseErrorCodes(response: unknown): string[] {
  const errors = (response as { error?: unknown } | null | undefined)?.error;
  if (!Array.isArray(errors)) {
    return [];
  }
  return errors
    .map(item => (item as { code?: unknown } | null)?.code)
    .filter((code): code is string => typeof code === 'string');
}

export default APIClient;
