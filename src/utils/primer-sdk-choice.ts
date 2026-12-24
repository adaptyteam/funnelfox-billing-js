/**
 * @fileoverview Which Primer SDK runs a `primer_sdk=checkout` session on this page
 */

import { PRIMER_CHECKOUT_LOAD_TIMEOUT_MS } from '../constants';
import { PrimerError } from '../errors';
import { hasRedirectReturn } from '../redirect-return';
import {
  abandonPrimerCheckoutFallback,
  loadPrimerCheckout,
  type PrimerCheckoutOrigin,
} from './primer-checkout-loader';
import { PRIMER_CHECKOUT_SOURCE } from './primer-checkout-module';
import { loadPrimerSDK } from './primer-loader';

export type PrimerFallbackCode =
  | 'PRIMER_JS_CDN'
  | 'PRIMER_JS_LEGACY'
  | 'PRIMER_JS_LEGACY_TIMEOUT';

export interface PrimerSdkChoice {
  sdk: 'checkout' | 'legacy';
  fallbackCode?: PrimerFallbackCode;
}

class LoadTimeoutError extends Error {}

const HOSTING_HINT =
  'With a self-hosted SDK script serve the whole dist/ folder of the release, with a bundler deploy all its chunks.';

let choice: Promise<PrimerSdkChoice> | null = null;

const primerCheckoutUrl = () => PRIMER_CHECKOUT_SOURCE || 'an unknown location';

const loadFailure = (cause: unknown) =>
  new PrimerError(
    `Failed to load Primer Checkout from ${primerCheckoutUrl()}`,
    cause
  );

function withTimeout<T>(loading: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new LoadTimeoutError('Primer Checkout load timed out')),
      PRIMER_CHECKOUT_LOAD_TIMEOUT_MS
    );
    loading.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function checkoutFrom(origin: PrimerCheckoutOrigin): PrimerSdkChoice {
  if (origin === 'host') {
    return { sdk: 'checkout' };
  }
  // eslint-disable-next-line no-console
  console.warn(
    `[funnelfox-billing] Primer Checkout did not load from ${primerCheckoutUrl()}, loaded it from the FunnelFox CDN. ${HOSTING_HINT}`
  );
  return { sdk: 'checkout', fallbackCode: 'PRIMER_JS_CDN' };
}

async function chooseForPage(): Promise<PrimerSdkChoice> {
  try {
    return checkoutFrom(await withTimeout(loadPrimerCheckout()));
  } catch (error) {
    const isTimeout = error instanceof LoadTimeoutError;
    if (isTimeout) {
      abandonPrimerCheckoutFallback();
    }
    try {
      await loadPrimerSDK();
    } catch {
      throw loadFailure(error);
    }
    // eslint-disable-next-line no-console
    console.warn(
      `[funnelfox-billing] Primer Checkout did not load from ${primerCheckoutUrl()}, the checkout runs on Primer checkout-web v2. ${HOSTING_HINT}`,
      error
    );
    return {
      sdk: 'legacy',
      fallbackCode: isTimeout ? 'PRIMER_JS_LEGACY_TIMEOUT' : 'PRIMER_JS_LEGACY',
    };
  }
}

/**
 * Made once per page, so checkouts and method groups sharing a session never pay it from two SDKs. It is made again
 * only when neither SDK could load.
 *
 * A buyer back from the bank may have paid already, and only Primer Checkout can finish that payment: their org waits
 * for it as long as it takes and never gets v2, whatever the rest of the page runs on.
 */
export async function choosePrimerSdk(orgId: string): Promise<PrimerSdkChoice> {
  if (hasRedirectReturn(orgId)) {
    try {
      return checkoutFrom(await loadPrimerCheckout());
    } catch (error) {
      throw loadFailure(error);
    }
  }
  if (!choice) {
    choice = chooseForPage().catch(error => {
      choice = null;
      throw error;
    });
  }
  return choice;
}

export function resetPrimerSdkChoice(): void {
  choice = null;
}
