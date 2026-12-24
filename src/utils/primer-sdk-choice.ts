/**
 * @fileoverview Which Primer SDK runs a `primer_sdk=checkout` session on this page
 */

import { PRIMER_CHECKOUT_LOAD_TIMEOUT_MS } from '../constants';
import { PrimerError } from '../errors';
import { hasRedirectReturn } from '../redirect-return';
import { loadPrimerCheckout } from './primer-checkout-loader';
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
  'If you host the SDK script yourself, serve the whole dist/ folder of the release.';

let choice: Promise<PrimerSdkChoice> | null = null;

function withTimeout<T>(loading: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new LoadTimeoutError('Primer Checkout load timed out')),
      PRIMER_CHECKOUT_LOAD_TIMEOUT_MS
    );
    loading.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function choose(orgId: string): Promise<PrimerSdkChoice> {
  const source = PRIMER_CHECKOUT_SOURCE || 'an unknown location';
  try {
    if ((await withTimeout(loadPrimerCheckout())) === 'host') {
      return { sdk: 'checkout' };
    }
    // eslint-disable-next-line no-console
    console.warn(
      `[funnelfox-billing] Primer Checkout did not load from ${source}, loaded it from the FunnelFox CDN. ${HOSTING_HINT}`
    );
    return { sdk: 'checkout', fallbackCode: 'PRIMER_JS_CDN' };
  } catch (error) {
    const failure = new PrimerError(
      `Failed to load Primer Checkout from ${source}`,
      error
    );
    // The buyer is back from the bank and may have paid already; only Primer Checkout can finish that payment.
    if (hasRedirectReturn(orgId)) {
      throw failure;
    }
    try {
      await loadPrimerSDK();
    } catch {
      throw failure;
    }
    // eslint-disable-next-line no-console
    console.warn(
      `[funnelfox-billing] Primer Checkout did not load from ${source}, the checkout runs on Primer checkout-web v2. ${HOSTING_HINT}`,
      error
    );
    return {
      sdk: 'legacy',
      fallbackCode:
        error instanceof LoadTimeoutError
          ? 'PRIMER_JS_LEGACY_TIMEOUT'
          : 'PRIMER_JS_LEGACY',
    };
  }
}

/**
 * Made once per page, so checkouts and method groups sharing a session never pay it from two SDKs. It is made again
 * only when neither SDK could load.
 */
export function choosePrimerSdk(orgId: string): Promise<PrimerSdkChoice> {
  if (!choice) {
    choice = choose(orgId).catch(error => {
      choice = null;
      throw error;
    });
  }
  return choice;
}

export function resetPrimerSdkChoice(): void {
  choice = null;
}
