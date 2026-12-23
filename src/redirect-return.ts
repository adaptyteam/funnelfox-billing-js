import { getPrimerTokenIntent } from './one-click-3ds';

const STORAGE_KEY = 'funnelfox-billing:redirect-order';
const TOKEN_PARAM = 'clientToken';
const RETURN_INTENT = 'REDIRECTION_END';
// Longer than a buyer spends on the bank's page; an older record belongs to a payment that ended long ago.
const MAX_AGE_MS = 60 * 60 * 1000;

interface SavedRedirectOrder {
  orgId: string;
  orderId: string;
  savedAt: number;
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

/** Where Primer sends the buyer back from the bank: the page itself, without its hash and a previous return token. */
export function redirectReturnUrl(returnUrl?: string): string {
  if (returnUrl) {
    return returnUrl;
  }
  const url = new URL(window.location.href);
  url.hash = '';
  url.searchParams.delete(TOKEN_PARAM);
  return url.toString();
}

export function saveRedirectOrder(orgId: string, orderId: string) {
  try {
    storage()?.setItem(
      STORAGE_KEY,
      JSON.stringify({ orgId, orderId, savedAt: Date.now() })
    );
  } catch {
    // Without storage the buyer still comes back to a working checkout; only the webhook settles the payment.
  }
}

export function clearRedirectOrder() {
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
      typeof saved.savedAt !== 'number'
    ) {
      return null;
    }
    return saved as SavedRedirectOrder;
  } catch {
    return null;
  }
}

/**
 * The payment the buyer comes back to from the bank's page, taken once: the return token leaves the address, so a
 * reload does not resume the payment again, and the saved order is forgotten.
 */
export function takeRedirectReturn(orgId: string): RedirectReturn | null {
  const url = new URL(window.location.href);
  const clientToken = url.searchParams.get(TOKEN_PARAM);
  if (!clientToken || getPrimerTokenIntent(clientToken) !== RETURN_INTENT) {
    return null;
  }
  url.searchParams.delete(TOKEN_PARAM);
  window.history.replaceState(window.history.state, '', url.toString());

  const saved = readSavedOrder();
  if (!saved || saved.orgId !== orgId) {
    return null;
  }
  clearRedirectOrder();
  if (Date.now() - saved.savedAt > MAX_AGE_MS) {
    return null;
  }
  return { orderId: saved.orderId, clientToken };
}
