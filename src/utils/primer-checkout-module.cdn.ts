/**
 * @fileoverview Where Primer Checkout comes from in the CDN build: funnels load the SDK as an ES module from the CDN,
 * so the build ships primer-js next to its chunks (`dist-cdn/primer-js-<version>/`) and imports it relative to this chunk.
 */

import { PRIMER_CHECKOUT_CDN_DIR } from '../constants';

export const PRIMER_CHECKOUT_SOURCE = new URL(
  `${PRIMER_CHECKOUT_CDN_DIR}/primer-loader.js`,
  import.meta.url
).href;
export const PRIMER_CHECKOUT_FALLBACK_SOURCE: string = '';

export function importPrimerCheckoutModule(): Promise<{
  loadPrimer: () => void;
}> {
  return import(
    /* webpackIgnore: true */ /* @vite-ignore */ PRIMER_CHECKOUT_SOURCE
  );
}

export function importPrimerCheckoutFallback(): Promise<{
  loadPrimer: () => void;
}> {
  return Promise.reject(new Error('Primer Checkout has no fallback copy'));
}
