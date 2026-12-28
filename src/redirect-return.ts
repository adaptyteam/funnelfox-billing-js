import { decodePrimerToken } from './one-click-3ds';

const STORAGE_KEY = 'funnelfox-billing:redirect-order';
const TOKEN_PARAM = 'clientToken';
const RETURN_INTENT = 'REDIRECTION_END';
// primer-js keeps this key for the payment it sends to the bank's page in the whole tab (only the latest one), and
// drops it once it resumes that payment.
export const PRIMER_REDIRECT_KEY = 'primer:redirect-flow:';
// Longer than a buyer spends on the bank's page; an older record belongs to a payment that ended long ago.
const MAX_AGE_MS = 60 * 60 * 1000;

interface SavedRedirectOrder {
  orgId: string;
  orderId: string;
  savedAt: number;
  /** Primer's payment of the order, known once the buyer comes back with its return token. */
  paymentId?: string;
}

export interface RedirectReturn {
  orderId: string;
  clientToken: string;
}

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Where Primer sends the buyer back from the bank: the page itself without its hash, or the given URL. A return token
 * already in it is dropped, so a stale one cannot win over the token Primer adds.
 */
export function redirectReturnUrl(returnUrl?: string): string {
  const url = new URL(returnUrl || window.location.href, window.location.href);
  if (!returnUrl) {
    url.hash = '';
  }
  url.searchParams.delete(TOKEN_PARAM);
  return url.toString();
}

function writeSavedOrder(saved: SavedRedirectOrder) {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // Without storage the buyer still comes back to a working checkout; only the webhook settles the payment.
  }
}

/**
 * Saved before Primer sends the payment to the bank, so any payment id Primer still keeps is of an earlier payment:
 * left there, it would let that payment's return token pass for this order's.
 */
export function saveRedirectOrder(orgId: string, orderId: string) {
  forgetPrimerPayments();
  writeSavedOrder({ orgId, orderId, savedAt: Date.now() });
}

/** Clears the saved order only when it is still the one given: another attempt's order is not this one to drop. */
export function clearRedirectOrder(orderId: string) {
  if (readSavedOrder()?.orderId !== orderId) {
    return;
  }
  try {
    storage()?.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}

/** Whether Primer took this tab to the bank's page, not a popup. */
export function isTabAtBank(): boolean {
  try {
    return Object.keys(storage() ?? {}).some(key =>
      key.startsWith(PRIMER_REDIRECT_KEY)
    );
  } catch {
    return false;
  }
}

function forgetPrimerPayments() {
  try {
    const kept = storage();
    for (const key of Object.keys(kept ?? {})) {
      if (key.startsWith(PRIMER_REDIRECT_KEY)) {
        kept?.removeItem(key);
      }
    }
  } catch {
    // Nothing to clear.
  }
}

/** Another checkout on the page may have sent its own payment to the bank since: its order is not this one to drop. */
function forgetClaimedOrder({ orderId, paymentId }: Claim) {
  const saved = readSavedOrder();
  if (saved?.orderId === orderId && saved.paymentId === paymentId) {
    forgetSavedOrder();
  }
}

function forgetSavedOrder() {
  try {
    storage()?.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}

function readSavedOrder(): SavedRedirectOrder | null {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    const saved = raw ? (JSON.parse(raw) as Partial<SavedRedirectOrder>) : null;
    if (
      typeof saved?.orgId !== 'string' ||
      typeof saved.orderId !== 'string' ||
      typeof saved.savedAt !== 'number' ||
      (saved.paymentId !== undefined && typeof saved.paymentId !== 'string')
    ) {
      return null;
    }
    return saved as SavedRedirectOrder;
  } catch {
    return null;
  }
}

function returnToken(): { clientToken: string; paymentId: string } | null {
  const clientToken = new URL(window.location.href).searchParams.get(
    TOKEN_PARAM
  );
  const claims = clientToken ? decodePrimerToken(clientToken) : null;
  if (
    !clientToken ||
    claims?.intent !== RETURN_INTENT ||
    typeof claims.paymentId !== 'string'
  ) {
    return null;
  }
  return { clientToken, paymentId: claims.paymentId };
}

/**
 * Whether the token is for the payment of the saved order. The order is saved when its payment goes to the bank, and
 * Primer then keeps that payment's id in the same tab, so the first return binds the two; a later one has to match.
 */
function isPaymentOfSavedOrder(saved: SavedRedirectOrder, paymentId: string) {
  if (saved.paymentId) {
    return saved.paymentId === paymentId;
  }
  try {
    return storage()?.getItem(`${PRIMER_REDIRECT_KEY}${paymentId}`) != null;
  } catch {
    return false;
  }
}

function removeReturnToken() {
  const url = new URL(window.location.href);
  url.searchParams.delete(TOKEN_PARAM);
  window.history.replaceState(window.history.state, '', url.toString());
}

interface Claim {
  owner: object;
  orderId: string;
  clientToken: string;
  paymentId: string;
}

let claim: Claim | undefined;
const waiting = new Set<() => void>();

/** The saved order the return token belongs to; what can no longer be resumed is cleaned up on the way. */
function savedOrderOfReturn(
  orgId: string,
  paymentId: string
): SavedRedirectOrder | null {
  const saved = readSavedOrder();
  if (!saved) {
    removeReturnToken();
    return null;
  }
  // Another org's checkout on the same page may still resume it.
  if (saved.orgId !== orgId) {
    return null;
  }
  if (Date.now() - saved.savedAt > MAX_AGE_MS) {
    forgetSavedOrder();
    removeReturnToken();
    return null;
  }
  // The token is for a payment this order did not send to the bank: its outcome is not this order's. Billing's
  // webhook settles that payment; the saved order stays until it expires.
  if (!isPaymentOfSavedOrder(saved, paymentId)) {
    removeReturnToken();
    return null;
  }
  return saved;
}

/** Whether the buyer came back from the bank's page with a payment that is still to be finished here. */
export function hasRedirectReturn(orgId: string): boolean {
  const token = returnToken();
  return !!token && !!savedOrderOfReturn(orgId, token.paymentId);
}

/**
 * The payment the buyer comes back to from the bank's page, resumed by one checkout at a time. The saved order and
 * the return token stay until that checkout releases the return as finished, so a checkout destroyed on the way
 * leaves the payment to the next one, which `retry` starts when it was created in the meantime.
 */
export function claimRedirectReturn(
  orgId: string,
  owner: object,
  retry: () => void
): RedirectReturn | null {
  const token = returnToken();
  if (!token) {
    return null;
  }
  if (claim && claim.owner !== owner) {
    waiting.add(retry);
    return null;
  }
  const saved = savedOrderOfReturn(orgId, token.paymentId);
  if (!saved) {
    return null;
  }
  if (!saved.paymentId) {
    writeSavedOrder({ ...saved, paymentId: token.paymentId });
  }
  claim = { owner, orderId: saved.orderId, ...token };
  return { orderId: saved.orderId, clientToken: token.clientToken };
}

/** A finished return is forgotten, so a reload does not resume the payment again. */
export function releaseRedirectReturn(owner: object, finished: boolean) {
  if (claim?.owner !== owner) {
    return;
  }
  const released = claim;
  claim = undefined;
  const retries = [...waiting];
  waiting.clear();
  if (finished) {
    forgetClaimedOrder(released);
    const current = returnToken();
    if (current?.clientToken === released.clientToken) {
      removeReturnToken();
      return;
    }
    // A router may have put the return of another payment in the address meanwhile: it is for whoever waits. With
    // no other checkout waiting it stays in the address until the page is loaded again.
    if (!current) {
      return;
    }
  }
  for (const retry of retries) {
    retry();
  }
}
