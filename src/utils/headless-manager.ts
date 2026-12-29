/**
 * @fileoverview Headless checkout cache manager
 */

import type {
  PrimerHeadlessCheckout,
  HeadlessUniversalCheckoutOptions,
} from '@primer-io/checkout-web';
import type { BillingApplePayOptions } from '../types';
import { merge } from './helpers';
import { PrimerError } from '../errors';
import { PaymentMethod } from '../enums';

/**
 * Primer headless options with our widened Apple Pay typing
 * (see ApplePayButtonType in types.d.ts). The value is handed to
 * Primer as-is; the cast below is type-level only.
 */
type HeadlessOptions = Omit<
  Partial<HeadlessUniversalCheckoutOptions>,
  'applePay'
> & {
  applePay?: BillingApplePayOptions;
};

/**
 * Manages caching and sequential creation of Primer headless checkout instances.
 * The cache belongs to one checkout: a headless reports its methods and payments only to the callbacks it was
 * created with, so another checkout of the same session needs its own. Creations are sequential across the page.
 */
export class HeadlessManager {
  private cache = new Map<string, Promise<PrimerHeadlessCheckout>>();
  private static queue: Promise<unknown> = Promise.resolve();

  /**
   * Generates a cache key from clientToken and serializable options
   */
  private generateKey(
    clientToken: string,
    options: HeadlessOptions,
    method?: PaymentMethod
  ): string {
    const serializableOptions = {
      paymentHandling: options.paymentHandling,
      apiVersion: options.apiVersion,
      style: options.style,
      card: options.card,
      applePay: options.applePay,
      paypal: options.paypal,
      googlePay: options.googlePay,
    };
    return `${clientToken}:${method || 'default'}:${JSON.stringify(serializableOptions)}`;
  }

  /**
   * Gets a cached headless instance or creates a new one.
   * Ensures sequential creation order to avoid race conditions.
   */
  getOrCreate(
    clientToken: string,
    options: HeadlessOptions,
    method?: PaymentMethod,
    owner = ''
  ): Promise<PrimerHeadlessCheckout> {
    // Headless captures the callbacks at creation. Never route a replacement
    // or another group's events to the first wrapper with matching options.
    const key = `${owner}:${this.generateKey(clientToken, options, method)}`;

    // Return cached promise if exists
    const cached = this.cache.get(key);
    if (cached) return cached;

    // Create new headless in sequential order
    const previousQueue = HeadlessManager.queue;
    const promise = (async () => {
      await previousQueue; // Wait for previous creation
      if (this.cache.get(key) !== promise) {
        throw new PrimerError('Checkout has been destroyed');
      }

      const primerOptions = merge<HeadlessUniversalCheckoutOptions>(
        {
          paymentHandling: 'MANUAL',
          apiVersion: '2.4',
        },
        options as Partial<HeadlessUniversalCheckoutOptions>
      );

      try {
        const headlessResult = await window.Primer.createHeadless(
          clientToken,
          primerOptions
        );
        const headless = await headlessResult;
        if (this.cache.get(key) !== promise) {
          throw new PrimerError('Checkout has been destroyed');
        }
        await headless.start();
        return headless;
      } catch (error: unknown) {
        // Remove from cache on failure
        if (this.cache.get(key) === promise) this.cache.delete(key);
        throw new PrimerError(
          'Failed to create Primer headless checkout',
          error
        );
      }
    })();

    this.cache.set(key, promise);
    HeadlessManager.queue = promise.catch(() => {}); // Update queue, ignore errors
    return promise;
  }

  /**
   * Removes a headless instance from the cache
   */
  remove(headlessPromise: Promise<PrimerHeadlessCheckout>): void {
    for (const [key, value] of this.cache.entries()) {
      if (value === headlessPromise) {
        this.cache.delete(key);
        break;
      }
    }
  }

  /**
   * Clears all cached instances
   */
  clear(): void {
    this.cache.clear();
  }
}
