import {
  clearRedirectOrder,
  redirectReturnUrl,
  saveRedirectOrder,
  takeRedirectReturn,
} from '../src/redirect-return';

function token(payload: Record<string, unknown>) {
  const body = btoa(JSON.stringify(payload))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `header.${body}.signature`;
}

const RETURN_TOKEN = token({
  intent: 'REDIRECTION_END',
  paymentId: 'pay-1',
  resumeToken: 'resume-1',
});

const ORIGIN = 'http://localhost';

function openPage(search: string, hash = '') {
  window.location.href = `${ORIGIN}/checkout${search}${hash}`;
}

function currentSearch() {
  return new URL(window.location.href).search;
}

describe('redirect return', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    openPage('');
    jest
      .spyOn(window.history, 'replaceState')
      .mockImplementation((_state, _title, url) => {
        window.location.href = String(url);
      });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('returns the buyer to the page without its hash and a previous return token', () => {
    openPage(`?step=pay&clientToken=${RETURN_TOKEN}`, '#plans');

    expect(redirectReturnUrl()).toBe(`${ORIGIN}/checkout?step=pay`);
  });

  it('uses the return URL the integrator passes', () => {
    expect(redirectReturnUrl('https://shop.example/back')).toBe(
      'https://shop.example/back'
    );
  });

  it('gives back the saved order of the org once the buyer returns with a return token', () => {
    saveRedirectOrder('org-1', 'order-1');
    openPage(`?step=pay&clientToken=${RETURN_TOKEN}`);

    expect(takeRedirectReturn('org-1')).toEqual({
      orderId: 'order-1',
      clientToken: RETURN_TOKEN,
    });
    expect(currentSearch()).toBe('?step=pay');
    expect(takeRedirectReturn('org-1')).toBeNull();
  });

  it('ignores a token that is not a return from the bank', () => {
    saveRedirectOrder('org-1', 'order-1');
    const checkoutToken = token({ intent: 'CHECKOUT' });
    openPage(`?clientToken=${checkoutToken}`);

    expect(takeRedirectReturn('org-1')).toBeNull();
    expect(currentSearch()).toBe(`?clientToken=${checkoutToken}`);
  });

  it('does not resume an order of another org', () => {
    saveRedirectOrder('org-2', 'order-2');
    openPage(`?clientToken=${RETURN_TOKEN}`);

    expect(takeRedirectReturn('org-1')).toBeNull();
    expect(currentSearch()).toBe('');
  });

  it('forgets an order saved too long ago', () => {
    jest.useFakeTimers({ now: new Date('2026-12-23T10:00:00Z') });
    saveRedirectOrder('org-1', 'order-1');
    jest.setSystemTime(new Date('2026-12-23T11:30:00Z'));
    openPage(`?clientToken=${RETURN_TOKEN}`);

    expect(takeRedirectReturn('org-1')).toBeNull();
  });

  it('has nothing to resume once the payment ended on the page', () => {
    saveRedirectOrder('org-1', 'order-1');
    clearRedirectOrder();
    openPage(`?clientToken=${RETURN_TOKEN}`);

    expect(takeRedirectReturn('org-1')).toBeNull();
  });
});
