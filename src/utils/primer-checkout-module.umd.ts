/**
 * @fileoverview Where Primer Checkout comes from in the UMD build: there is no bundler on the page, so the build
 * ships primer-js next to the SDK script (`dist/primer-js/`) and imports it from the same host.
 */

import { PRIMER_CHECKOUT_DIR } from '../constants';
import { PRIMER_CHECKOUT_FALLBACK_URL } from './primer-checkout-fallback-url';

// document.currentScript is only set while the script runs for the first time, so it is read at load.
const sdkScriptSrc =
  typeof document !== 'undefined' &&
  document.currentScript instanceof HTMLScriptElement
    ? document.currentScript.src
    : '';

export const PRIMER_CHECKOUT_SOURCE = sdkScriptSrc
  ? new URL(`${PRIMER_CHECKOUT_DIR}/primer-loader.js`, sdkScriptSrc).href
  : '';

// Hosting only the SDK file was enough before Primer Checkout, so its folder may be missing next to the script.
// Through URL, so the minifier does not inline it: webpack fails on a literal https import when it bundles this file.
export const PRIMER_CHECKOUT_FALLBACK_SOURCE = PRIMER_CHECKOUT_FALLBACK_URL
  ? new URL(PRIMER_CHECKOUT_FALLBACK_URL).href
  : '';

export function importPrimerCheckoutModule(): Promise<{
  loadPrimer: () => void;
}> {
  if (!PRIMER_CHECKOUT_SOURCE) {
    return Promise.reject(
      new Error(
        'Cannot locate Primer Checkout: the SDK script URL is unknown. Load the SDK with a <script src> tag.'
      )
    );
  }
  return import(
    /* webpackIgnore: true */ /* @vite-ignore */ PRIMER_CHECKOUT_SOURCE
  );
}

export function importPrimerCheckoutFallback(): Promise<{
  loadPrimer: () => void;
}> {
  return import(
    /* webpackIgnore: true */ /* @vite-ignore */ PRIMER_CHECKOUT_FALLBACK_SOURCE
  );
}
