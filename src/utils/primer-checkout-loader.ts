/**
 * @fileoverview Runtime loader for Primer Checkout (@primer-io/primer-js)
 */

import {
  importPrimerCheckoutFallback,
  importPrimerCheckoutModule,
  PRIMER_CHECKOUT_FALLBACK_SOURCE,
} from './primer-checkout-module';

export type PrimerCheckoutOrigin = 'host' | 'cdn';

let loadingPromise: Promise<PrimerCheckoutOrigin> | null = null;
let isFallbackAbandoned = false;

async function importAndRegister(): Promise<PrimerCheckoutOrigin> {
  isFallbackAbandoned = false;
  try {
    (await importPrimerCheckoutModule()).loadPrimer();
    return 'host';
  } catch (error) {
    if (!PRIMER_CHECKOUT_FALLBACK_SOURCE || isFallbackAbandoned) {
      throw error;
    }
  }
  (await importPrimerCheckoutFallback()).loadPrimer();
  return 'cdn';
}

/**
 * Importing the module registers Primer's custom elements; a second copy on the page throws on the duplicate
 * `customElements.define`, so the module is imported once per page, and the fallback copy only after the first import
 * has failed, never next to one still loading.
 */
export function loadPrimerCheckout(): Promise<PrimerCheckoutOrigin> {
  if (!loadingPromise) {
    loadingPromise = importAndRegister().catch(error => {
      loadingPromise = null;
      throw error;
    });
  }
  return loadingPromise;
}

/** The page gave up on a load that hangs and runs on another SDK, so its late failure must not bring in the copy. */
export function abandonPrimerCheckoutFallback(): void {
  isFallbackAbandoned = true;
}

export function resetPrimerCheckoutLoader(): void {
  loadingPromise = null;
}
