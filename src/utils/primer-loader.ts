/**
 * @fileoverview Dynamic loader for Primer SDK
 * Loads Primer script and CSS from CDN independently of bundler
 */

import { PRIMER_LEGACY_LOAD_TIMEOUT_MS } from '../constants';
import { loadScript, loadStylesheet } from './script-loader';

const PRIMER_CDN_BASE = 'https://sdk.primer.io/web';
const DEFAULT_VERSION = '2.59.10';

// Integrity hashes for specific versions (for SRI security)
const INTEGRITY_HASHES: Record<string, { js: string; css?: string }> = {
  '2.59.10': {
    js: 'sha384-ljZeT03W/Ja1PxE4t71YTBNazrfN4CpSb0LJUdPA/E28Xclgz/WsuM2O6TKwVJxz',
  },
};

let loadingPromise: Promise<void> | null = null;
let isLoaded = false;
// From then on window.Primer may come from our own script, whose stylesheet can still be missing.
let hasRequestedAssets = false;

function isPrimerOnWindow(): boolean {
  return (
    typeof window !== 'undefined' &&
    !!window.Primer &&
    typeof window.Primer.createHeadless === 'function'
  );
}

/**
 * Waits for window.Primer to be available
 */
function waitForPrimer(timeout = 10000): Promise<void> {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();

    const check = () => {
      if (isPrimerOnWindow()) {
        resolve();
        return;
      }

      if (Date.now() - startTime > timeout) {
        reject(
          new Error('Timeout waiting for Primer SDK to initialize on window')
        );
        return;
      }

      setTimeout(check, 50);
    };

    check();
  });
}

/**
 * Loads the Primer SDK script and CSS from CDN
 * @param version - The version of Primer SDK to load (default: 2.59.10)
 * @returns Promise that resolves when SDK is loaded and ready
 */
export async function loadPrimerSDK(version?: string): Promise<void> {
  // Already loaded
  if (isLoaded) {
    return;
  }

  // Already loading - return existing promise
  if (loadingPromise) {
    return loadingPromise;
  }

  // Check if Primer is already available (user may have loaded it manually)
  if (!hasRequestedAssets && isPrimerOnWindow()) {
    isLoaded = true;
    return;
  }

  const ver = version || DEFAULT_VERSION;
  const jsUrl = `${PRIMER_CDN_BASE}/v${ver}/Primer.min.js`;
  const cssUrl = `${PRIMER_CDN_BASE}/v${ver}/Checkout.css`;

  const hashes = INTEGRITY_HASHES[ver];

  hasRequestedAssets = true;
  loadingPromise = (async () => {
    const assets = new AbortController();
    const timer = setTimeout(
      () => assets.abort(),
      PRIMER_LEGACY_LOAD_TIMEOUT_MS
    );
    try {
      // Load CSS and JS in parallel
      await Promise.all([
        loadStylesheet({
          href: cssUrl,
          integrity: hashes?.css,
          crossOrigin: 'anonymous',
          signal: assets.signal,
        }),
        isPrimerOnWindow()
          ? undefined
          : loadScript({
              src: jsUrl,
              integrity: hashes?.js,
              crossOrigin: 'anonymous',
              appendTo: 'head',
              signal: assets.signal,
            }),
      ]);
      clearTimeout(timer);

      // Wait for Primer to be available on window
      await waitForPrimer();

      isLoaded = true;
    } catch (error) {
      clearTimeout(timer);
      // When one file fails, the other may still be loading.
      assets.abort();
      loadingPromise = null;
      throw error;
    }
  })();

  return loadingPromise;
}

/**
 * Checks if Primer SDK is currently loaded
 */
export function isPrimerLoaded(): boolean {
  return isLoaded;
}

/**
 * Resets the loader state (useful for testing)
 */
export function resetPrimerLoader(): void {
  loadingPromise = null;
  isLoaded = false;
  hasRequestedAssets = false;
}
