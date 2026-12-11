/**
 * @fileoverview Where Primer Checkout comes from in the CDN build: funnels load the SDK as an ES module from the CDN,
 * so the build ships primer-js next to its chunks (`dist-cdn/primer-js/`) and imports it relative to this chunk.
 */

import { PRIMER_CHECKOUT_DIR } from '../constants';

export const PRIMER_CHECKOUT_SOURCE = new URL(
  `${PRIMER_CHECKOUT_DIR}/primer-loader.js`,
  import.meta.url
).href;

export function importPrimerCheckoutModule(): Promise<{
  loadPrimer: () => void;
}> {
  return import(
    /* webpackIgnore: true */ /* @vite-ignore */ PRIMER_CHECKOUT_SOURCE
  );
}
