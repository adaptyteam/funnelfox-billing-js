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

function returnToken(): string | null {
  const clientToken = new URL(window.location.href).searchParams.get(
    TOKEN_PARAM
  );
  if (!clientToken || getPrimerTokenIntent(clientToken) !== RETURN_INTENT) {
    return null;
  }
  return clientToken;
}

function removeReturnToken() {
  const url = new URL(window.location.href);
  url.searchParams.delete(TOKEN_PARAM);
  window.history.replaceState(window.history.state, '', url.toString());
}

let claimedBy: object | undefined;
const waiting = new Set<() => void>();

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
  const clientToken = returnToken();
  if (!clientToken) {
    return null;
  }
  if (claimedBy && claimedBy !== owner) {
    waiting.add(retry);
    return null;
  }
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
    clearRedirectOrder();
    removeReturnToken();
    return null;
  }
  claimedBy = owner;
  return { orderId: saved.orderId, clientToken };
}

/** A finished return is forgotten, so a reload does not resume the payment again. */
export function releaseRedirectReturn(owner: object, finished: boolean) {
  if (claimedBy !== owner) {
    return;
  }
  claimedBy = undefined;
  const retries = [...waiting];
  waiting.clear();
  if (finished) {
    clearRedirectOrder();
    removeReturnToken();
    return;
  }
  for (const retry of retries) {
    retry();
  }
}
