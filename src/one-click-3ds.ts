/**
 * @fileoverview 3DS challenge for one-click purchases (FFB-704). Internal module.
 *
 * Primer can run a 3DS challenge only from a tokenization handler
 * (`handler.continueWithNewClientToken`), and a one-click purchase has no tokenization in the
 * browser: the backend charges the vaulted instrument. Mechanism M1 (proven by the FFB-704 spike
 * on the Primer sandbox): open a customer-bound CHECKOUT client session, start a headless
 * checkout, tokenize a vaulted instrument through the vault manager as a stand-in, and in
 * `onTokenizeSuccess` continue with the one-click `action_required_token` instead. Primer then
 * shows its 3DS overlay; `onResumeSuccess` yields the resume token for `resume_payment`.
 *
 * With processor 3DS (`PROCESSOR_3DS`) Primer frames the processor's hosted 3DS page and cannot
 * tell a frictionless check from a challenge, and nothing reaches the page from the cross-origin
 * frame (FFB-758 spike). A frictionless check finishes within ~5 s, so the overlay stays
 * invisible for `THREE_DS_OVERLAY_REVEAL_DELAY_MS` and only then counts as a shown challenge.
 */

import type {
  OnResumeSuccessHandler,
  OnTokenizeSuccessHandler,
  PrimerClientError,
  PrimerHeadlessCheckout,
  ResumeToken,
  VaultedPaymentMethod,
} from '@primer-io/checkout-web';
import type APIClient from './api-client';
import { NetworkError, PrimerError } from './errors';
import PrimerWrapper from './primer-wrapper';
import type { CreatePaymentResponse, OneClickFailedRequest } from './types';
import { PRIMER_DEFAULTS } from './constants';

/** Primer client-token intents that carry a 3DS step. */
export const PRIMER_3DS_INTENTS = ['3DS_AUTHENTICATION', 'PROCESSOR_3DS'];

/** Default `threeDSTimeoutMs`. */
export const DEFAULT_THREE_DS_TIMEOUT_MS = 600000;

/**
 * How long Primer's 3DS overlay stays invisible. Frictionless checks on billing-dev took
 * 4.2-5.0 s from overlay to resume; a real challenge is shown this much later.
 */
export const THREE_DS_OVERLAY_REVEAL_DELAY_MS = 6000;

/**
 * Primer's 3DS overlay (verified on Primer Web SDK 2.57.3 in the FFB-758 spike; still present in
 * the 2.59.10 bundle).
 */
const PRIMER_OVERLAY_SELECTOR = '#primer-overlay';

/** Close button of Primer's 3DS overlay (verified on 2.57.3 in the spike; still in 2.59.10). */
const PRIMER_OVERLAY_CLOSE_SELECTOR =
  '[data-testid="OverlayContent.closeButton"]';

/**
 * The native 3DS challenge's scene (3DS_AUTHENTICATION, Primer 2.59.10): not in #primer-overlay.
 * Primer opens it only for a challenge, never for a frictionless check. Several instances may each
 * have one, with the same id.
 */
const PRIMER_NATIVE_3DS_SCENE_ID = 'primer-checkout-scene-3ds';

const PRIMER_NATIVE_3DS_SCENE_SELECTOR = `[id="${PRIMER_NATIVE_3DS_SCENE_ID}"]`;

const PRIMER_NATIVE_3DS_OPEN_SCENE_SELECTOR = `${PRIMER_NATIVE_3DS_SCENE_SELECTOR}[aria-hidden="false"]`;

const PRIMER_NATIVE_3DS_MODAL_SELECTOR = '[id="primer-checkout-3ds-modal"]';

const PRIMER_HIDDEN_CLASS = 'PrimerCheckout--hidden';

const PRIMER_ENTER_CLASSES = [
  'PrimerCheckout--enter',
  'PrimerCheckout--entering',
  'PrimerCheckout--entered',
];

export type ThreeDSRunResult =
  | { kind: 'resumed'; response: CreatePaymentResponse }
  | { kind: 'failed'; error: Error }
  | { kind: 'abandoned' }
  | { kind: 'error'; error: Error; failedRequest?: OneClickFailedRequest };

export interface RunOneClickThreeDSParams {
  apiClient: APIClient;
  region: string;
  priceId: string;
  externalId: string;
  orderId: string;
  actionToken: string;
  timeoutMs: number;
  /** How long the overlay stays invisible (`THREE_DS_OVERLAY_REVEAL_DELAY_MS`). */
  revealDelayMs: number;
  /** Called once when the overlay becomes visible, i.e. the customer may see a challenge. */
  onChallengeShown: () => void;
}

/** Decodes the `intent` of a Primer client token (a JWT); `null` if it is not one. */
export function decodePrimerToken(
  token: string
): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) {
      return null;
    }
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as unknown;
    return payload && typeof payload === 'object'
      ? (payload as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function getPrimerTokenIntent(token: string): string | null {
  const intent = decodePrimerToken(token)?.intent;
  return typeof intent === 'string' ? intent : null;
}

/** The error Primer reports when the user closes the 3DS overlay (same check as checkout.ts). */
export function isThreeDSCloseError(
  error: { code?: string; message?: string; stack?: string } | null
): boolean {
  return Boolean(
    error?.stack?.includes('PROCESSOR_3DS') &&
    error.code === 'RESUME_ERROR' &&
    error.message?.includes('fetch resume key')
  );
}

/**
 * Picks the vaulted instrument used as the stand-in tokenization. Primer returns the vault
 * oldest-first and has no "default" flag; the 3DS check runs on the action token, not on this
 * instrument. Cards are preferred because their vault tokenization is silent (no CVV prompt).
 */
export function pickVaultedMethod(
  methods: VaultedPaymentMethod[] | null | undefined
): VaultedPaymentMethod | null {
  if (!methods || methods.length === 0) {
    return null;
  }
  return (
    methods.find(method => method.paymentInstrumentType === 'PAYMENT_CARD') ||
    methods[0]
  );
}

/** Clicks the close button of Primer's 3DS overlay; `false` if there is none. */
export function dismissPrimerOverlay(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  const button = document.querySelector<HTMLElement>(
    PRIMER_OVERLAY_CLOSE_SELECTOR
  );
  if (!button) {
    return false;
  }
  button.click();
  return true;
}

type BodyRootsWatch = {
  current: () => HTMLElement[];
  stop: () => HTMLElement[];
};

/**
 * Records the elements appended to <body> while a one-click 3DS run is in progress. Primer
 * renders a headless instance into its own <div> appended to <body>, so these are the roots of
 * this run's instance. The one-click instance is created and abandoned within the run and never
 * reused, which is what makes removing its root safe.
 */
export function watchBodyRoots(): BodyRootsWatch {
  if (
    typeof document === 'undefined' ||
    typeof MutationObserver === 'undefined'
  ) {
    return { current: () => [], stop: () => [] };
  }
  const added = new Set<HTMLElement>();
  const collect = (records: MutationRecord[]) => {
    records.forEach(record => {
      record.addedNodes.forEach(node => {
        if (node instanceof HTMLElement) {
          added.add(node);
        }
      });
    });
  };
  const observer = new MutationObserver(collect);
  observer.observe(document.body, { childList: true });
  return {
    current: () => {
      collect(observer.takeRecords());
      return Array.from(added);
    },
    stop: () => {
      collect(observer.takeRecords());
      observer.disconnect();
      return Array.from(added);
    },
  };
}

function findInRoots(roots: HTMLElement[], selector: string): boolean {
  return roots.some(
    root =>
      root.isConnected &&
      (root.matches(selector) || root.querySelector(selector) !== null)
  );
}

/**
 * The native 3DS challenge (3DS_AUTHENTICATION) has no close button. Removing the root of the
 * abandoned instance closes its bank window; Primer's own `onChallengeEnd` is a no-op once the
 * node is gone. Only roots that hold an open native scene are removed. Returns whether any was.
 */
export function removeOpenNativeThreeDSRoots(roots: HTMLElement[]): boolean {
  let removed = false;
  roots.forEach(root => {
    if (
      root.isConnected &&
      root.parentElement === document.body &&
      root.querySelector(PRIMER_NATIVE_3DS_OPEN_SCENE_SELECTOR)
    ) {
      root.remove();
      removed = true;
    }
  });
  return removed;
}

/**
 * Primer opens the challenge in the first native scene on the page, which can belong to another
 * instance (the paywall's checkout). That root must stay, its form lives there, so the scene is
 * put back into Primer's closed state instead. Returns whether the scene was open.
 */
export function hideOpenNativeThreeDSScene(scene: HTMLElement): boolean {
  if (!scene.isConnected || scene.getAttribute('aria-hidden') !== 'false') {
    return false;
  }
  scene.setAttribute('aria-hidden', 'true');
  scene.classList.remove(...PRIMER_ENTER_CLASSES);
  scene.classList.add(PRIMER_HIDDEN_CLASS);
  scene.querySelector(PRIMER_NATIVE_3DS_MODAL_SELECTOR)?.replaceChildren();
  return true;
}

/** Hides Primer's overlay until the returned function is called. */
export function hidePrimerOverlay(): () => void {
  if (typeof document === 'undefined') {
    return () => {};
  }
  const style = document.createElement('style');
  style.textContent = `${PRIMER_OVERLAY_SELECTOR}{opacity:0!important;pointer-events:none!important}`;
  document.head.appendChild(style);
  return () => style.remove();
}

/**
 * A Primer update that renames the overlay would leave it visible during the hidden phase, while
 * `threeDSChallenged` stays false for a check that finishes in that time.
 */
export function warnIfOverlayNotFound(): void {
  if (
    typeof document !== 'undefined' &&
    !document.querySelector(PRIMER_OVERLAY_SELECTOR)
  ) {
    console.warn(
      `[FunnelfoxSDK] Primer 3DS overlay ${PRIMER_OVERLAY_SELECTOR} not found`
    );
  }
}

/**
 * The native 3DS flow: a `3DS_AUTHENTICATION` action whose run roots hold Primer's native scene
 * and no legacy overlay. Its challenge is reported when the scene opens; there is nothing to hide,
 * since a frictionless check never opens it. Only this run's roots count: another instance on the
 * page must not decide it. A processor 3DS action never counts as native, whatever its roots hold.
 */
function isNativeThreeDS(intent: string, roots: HTMLElement[]): boolean {
  return (
    intent === '3DS_AUTHENTICATION' &&
    !findInRoots(roots, PRIMER_OVERLAY_SELECTOR) &&
    findInRoots(roots, PRIMER_NATIVE_3DS_SCENE_SELECTOR)
  );
}

/**
 * Calls `onOpen` once a native 3DS scene opens in this run's roots, or once the scene Primer opens
 * the challenge in (the first one on the page, see `hideOpenNativeThreeDSScene`) goes from hidden
 * to open while watched; that scene is passed to `onOpen`. A scene that was already open before
 * does not count: it is another instance's challenge. Returns the function that stops watching.
 * The body is observed because the run's roots can be appended after the start.
 */
function watchNativeThreeDSScene(
  getRoots: () => HTMLElement[],
  onOpen: (pageScene: HTMLElement | null) => void
): () => void {
  if (
    typeof document === 'undefined' ||
    typeof MutationObserver === 'undefined'
  ) {
    return () => {};
  }
  const seenHidden = new WeakSet<HTMLElement>();
  const check = () => {
    const pageScene = document.getElementById(PRIMER_NATIVE_3DS_SCENE_ID);
    if (pageScene) {
      if (pageScene.getAttribute('aria-hidden') !== 'false') {
        seenHidden.add(pageScene);
      } else if (seenHidden.has(pageScene)) {
        onOpen(pageScene);
        return;
      }
    }
    if (findInRoots(getRoots(), PRIMER_NATIVE_3DS_OPEN_SCENE_SELECTOR)) {
      onOpen(null);
    }
  };
  const observer = new MutationObserver(check);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['aria-hidden'],
  });
  check();
  return () => observer.disconnect();
}

function toPrimerError(message: string, error: unknown): PrimerError {
  return error instanceof PrimerError ? error : new PrimerError(message, error);
}

function callSafely(fn: () => void): void {
  try {
    fn();
  } catch {
    // Primer handler calls are best effort once the result is decided.
  }
}

/**
 * Runs the 3DS challenge for a one-click order and, when Primer hands back a resume token,
 * calls `resume_payment` once. Never rejects; the caller maps the result to an outcome.
 */
export async function runOneClickThreeDS(
  params: RunOneClickThreeDSParams
): Promise<ThreeDSRunResult> {
  const { apiClient, region, priceId, externalId, orderId, actionToken } =
    params;

  const intent = getPrimerTokenIntent(actionToken);
  if (!intent || !PRIMER_3DS_INTENTS.includes(intent)) {
    return {
      kind: 'error',
      error: new PrimerError(
        'Unsupported one-click action: the action token is not a Primer 3DS client token',
        { intent }
      ),
    };
  }

  const timeoutMs =
    Number.isFinite(params.timeoutMs) && params.timeoutMs > 0
      ? params.timeoutMs
      : DEFAULT_THREE_DS_TIMEOUT_MS;

  return new Promise<ThreeDSRunResult>(resolve => {
    let settled = false;
    let tokenized = false;
    let revealed = false;
    let revealTimer: ReturnType<typeof setTimeout> | null = null;
    let showOverlay: () => void = () => {};
    let stopWatchingScene: () => void = () => {};
    let openedPageScene: HTMLElement | null = null;
    // True only while create_client_session is in flight.
    let sessionInFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let headless: PrimerHeadlessCheckout | null = null;
    let bodyRoots: BodyRootsWatch | null = null;
    let ownRoots: HTMLElement[] = [];
    const currentRoots = () => (bodyRoots ? bodyRoots.current() : ownRoots);

    const settle = (result: ThreeDSRunResult) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (revealTimer) {
        clearTimeout(revealTimer);
        revealTimer = null;
      }
      showOverlay();
      stopWatchingScene();
      headless = null;
      if (bodyRoots) {
        ownRoots = bodyRoots.stop();
        bodyRoots = null;
      }
      resolve(result);
    };

    const onTimeout = () => {
      timer = null;
      if (revealed) {
        // The challenge was shown and the customer did not finish it.
        settle({ kind: 'abandoned' });
        // Close Primer's overlay; the close error it raises is ignored (already settled).
        const overlayClosed = dismissPrimerOverlay();
        const nativeClosed = removeOpenNativeThreeDSRoots(ownRoots);
        const pageSceneClosed =
          openedPageScene !== null &&
          hideOpenNativeThreeDSScene(openedPageScene);
        if (!overlayClosed && !nativeClosed && !pageSceneClosed) {
          console.warn(
            '[FunnelfoxSDK] 3DS timed out but no Primer 3DS window was found to close'
          );
        }
        return;
      }
      // No challenge was shown yet: this is a setup failure, not an abandoned challenge.
      if (sessionInFlight) {
        settle({
          kind: 'error',
          error: new NetworkError(
            'create_client_session did not respond within threeDSTimeoutMs'
          ),
          failedRequest: 'create_client_session',
        });
        return;
      }
      if (revealTimer) {
        // The overlay is about to be shown: the reveal restarts the timer.
        return;
      }
      settle({
        kind: 'error',
        error: new PrimerError(
          'Timed out before the 3DS challenge was shown (threeDSTimeoutMs)'
        ),
      });
    };
    timer = setTimeout(onTimeout, timeoutMs);

    const onTokenizeSuccess = (
      _data: unknown,
      handler: OnTokenizeSuccessHandler
    ) => {
      // A repeated tokenization would start a second reveal timer, so the challenge
      // (and the caller's onThreeDSStart) would be reported twice: refuse it.
      if (settled || tokenized) {
        callSafely(() => handler.handleFailure());
        return;
      }
      tokenized = true;
      const reveal = () => {
        if (settled || revealed) {
          return;
        }
        if (revealTimer) {
          clearTimeout(revealTimer);
          revealTimer = null;
        }
        revealed = true;
        showOverlay();
        stopWatchingScene();
        callSafely(params.onChallengeShown);
        // The whole timeout belongs to the challenge the customer can see.
        if (timer) {
          clearTimeout(timer);
        }
        timer = setTimeout(onTimeout, timeoutMs);
      };
      showOverlay = hidePrimerOverlay();
      stopWatchingScene = watchNativeThreeDSScene(currentRoots, pageScene => {
        openedPageScene = pageScene;
        reveal();
      });
      revealTimer = setTimeout(() => {
        revealTimer = null;
        // A native check reveals itself by opening its scene; one that has not by now is
        // frictionless so far, not a challenge.
        if (isNativeThreeDS(intent, currentRoots())) {
          // The timeout ran out while the reveal was pending and left the end to it.
          if (!timer) {
            onTimeout();
          }
          return;
        }
        warnIfOverlayNotFound();
        reveal();
      }, params.revealDelayMs);
      // Ignore the stand-in vaulted token: run the one-click 3DS action instead.
      handler.continueWithNewClientToken(actionToken);
    };

    const onResumeSuccess = async (
      data: ResumeToken,
      handler: OnResumeSuccessHandler
    ) => {
      if (settled) {
        callSafely(() => handler.handleFailure());
        return;
      }
      // The challenge is over: the timeout bounds only the challenge, never the POST.
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (revealTimer) {
        clearTimeout(revealTimer);
        revealTimer = null;
      }
      let response: CreatePaymentResponse;
      try {
        response = await apiClient.resumePaymentOnce({
          orderId,
          resumeToken: data.resumeToken,
        });
      } catch (error) {
        callSafely(() => handler.handleFailure());
        settle({
          kind: 'error',
          error: error as Error,
          failedRequest: 'resume_payment',
        });
        return;
      }
      const resumeData = response?.data;
      if (
        response?.status === 'success' &&
        resumeData?.checkout_status === 'succeeded' &&
        !resumeData.action_required_token
      ) {
        callSafely(() => handler.handleSuccess());
      } else {
        // A chained action token is never continued (no second challenge).
        callSafely(() =>
          handler.handleFailure(
            resumeData?.failed_message_for_user || undefined
          )
        );
      }
      settle({ kind: 'resumed', response });
    };

    const onResumeError = (error: PrimerClientError) => {
      if (isThreeDSCloseError(error)) {
        settle({ kind: 'abandoned' });
        return;
      }
      settle({
        kind: 'failed',
        error: toPrimerError('3DS authentication failed', error),
      });
    };

    const onCheckoutFail = (error: PrimerClientError) => {
      if (tokenized) {
        settle({
          kind: 'failed',
          error: toPrimerError('3DS authentication failed', error),
        });
      } else {
        settle({
          kind: 'error',
          error: toPrimerError(
            'Primer checkout failed before the 3DS challenge',
            error
          ),
        });
      }
    };

    const onTokenizeError = (error: PrimerClientError) => {
      settle({
        kind: 'error',
        error: toPrimerError(
          'Failed to tokenize the saved payment method',
          error
        ),
      });
    };

    (async () => {
      await new PrimerWrapper().ensurePrimerLoaded();
      if (settled) {
        return;
      }

      let clientToken: string;
      sessionInFlight = true;
      try {
        const session = await apiClient.createClientSession({
          priceId,
          externalId,
          region,
          clientMetadata: {},
        });
        clientToken = apiClient.processSessionResponse(session).clientToken;
        sessionInFlight = false;
      } catch (error) {
        sessionInFlight = false;
        settle({
          kind: 'error',
          error: error as Error,
          failedRequest: 'create_client_session',
        });
        return;
      }
      if (settled) {
        return;
      }

      bodyRoots = watchBodyRoots();
      // A dedicated instance, not the HeadlessManager cache used by checkouts.
      const instance = await window.Primer.createHeadless(clientToken, {
        paymentHandling: PRIMER_DEFAULTS.PAYMENT_HANDLING,
        apiVersion: PRIMER_DEFAULTS.API_VERSION,
        onAvailablePaymentMethodsLoad: () => {},
        onTokenizeSuccess,
        onTokenizeError,
        onResumeSuccess,
        onResumeError,
        onCheckoutFail,
      });
      headless = await instance;
      await headless.start();
      if (settled) {
        return;
      }

      const vaultManager = headless.createVaultManager();
      const methods = await vaultManager.fetchVaultedPaymentMethods();
      const method = pickVaultedMethod(methods);
      if (!method) {
        settle({
          kind: 'error',
          error: new PrimerError(
            'No saved payment method found for the one-click 3DS challenge'
          ),
        });
        return;
      }
      if (settled) {
        return;
      }
      await vaultManager.startPaymentFlow(method.id);
    })().catch(error => {
      settle({
        kind: 'error',
        error: toPrimerError(
          'Failed to start the one-click 3DS challenge',
          error
        ),
      });
    });
  });
}
