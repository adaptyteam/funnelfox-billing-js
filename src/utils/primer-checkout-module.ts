/**
 * @fileoverview Where Primer Checkout comes from in the ESM and CommonJS builds: the integrator's bundler resolves
 * `@primer-io/primer-js` from node_modules and serves it as a lazy chunk from the integrator's own host.
 * The UMD and CDN builds swap this file for `primer-checkout-module.umd.ts` / `.cdn.ts` (see rollup.config.js).
 */

export const PRIMER_CHECKOUT_SOURCE = '@primer-io/primer-js';
export const PRIMER_CHECKOUT_FALLBACK_SOURCE: string = '';

export function importPrimerCheckoutModule() {
  return import('@primer-io/primer-js');
}

export function importPrimerCheckoutFallback(): Promise<{
  loadPrimer: () => void;
}> {
  return Promise.reject(new Error('Primer Checkout has no fallback copy'));
}
