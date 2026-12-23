import {
  claimRedirectReturn,
  clearRedirectOrder,
  redirectReturnUrl,
  releaseRedirectReturn,
  saveRedirectOrder,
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

  const owner = {};
  const other = {};

  afterEach(() => {
    releaseRedirectReturn(owner, false);
    releaseRedirectReturn(other, false);
  });

  it('gives back the saved order of the org and forgets it once the payment is finished', () => {
    saveRedirectOrder('org-1', 'order-1');
    openPage(`?step=pay&clientToken=${RETURN_TOKEN}`);

    expect(claimRedirectReturn('org-1', owner, jest.fn())).toEqual({
      orderId: 'order-1',
      clientToken: RETURN_TOKEN,
    });
    expect(currentSearch()).toBe(`?step=pay&clientToken=${RETURN_TOKEN}`);

    releaseRedirectReturn(owner, true);
    expect(currentSearch()).toBe('?step=pay');
    expect(claimRedirectReturn('org-1', owner, jest.fn())).toBeNull();
  });

  it('leaves an unfinished payment to the checkout that waited for it', () => {
    saveRedirectOrder('org-1', 'order-1');
    openPage(`?clientToken=${RETURN_TOKEN}`);
    const retry = jest.fn();

    expect(claimRedirectReturn('org-1', owner, jest.fn())).not.toBeNull();
    expect(claimRedirectReturn('org-1', other, retry)).toBeNull();

    releaseRedirectReturn(owner, false);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(claimRedirectReturn('org-1', other, jest.fn())).toEqual({
      orderId: 'order-1',
      clientToken: RETURN_TOKEN,
    });
  });

  it('ignores a token that is not a return from the bank', () => {
    saveRedirectOrder('org-1', 'order-1');
    const checkoutToken = token({ intent: 'CHECKOUT' });
    openPage(`?clientToken=${checkoutToken}`);

    expect(claimRedirectReturn('org-1', owner, jest.fn())).toBeNull();
    expect(currentSearch()).toBe(`?clientToken=${checkoutToken}`);
  });

  it('leaves an order of another org to that org', () => {
    saveRedirectOrder('org-2', 'order-2');
    openPage(`?clientToken=${RETURN_TOKEN}`);

    expect(claimRedirectReturn('org-1', owner, jest.fn())).toBeNull();
    expect(currentSearch()).toBe(`?clientToken=${RETURN_TOKEN}`);
    expect(claimRedirectReturn('org-2', other, jest.fn())).toMatchObject({
      orderId: 'order-2',
    });
  });

  it('forgets an order saved too long ago', () => {
    jest.useFakeTimers({ now: new Date('2026-12-23T10:00:00Z') });
    saveRedirectOrder('org-1', 'order-1');
    jest.setSystemTime(new Date('2026-12-23T11:30:00Z'));
    openPage(`?clientToken=${RETURN_TOKEN}`);

    expect(claimRedirectReturn('org-1', owner, jest.fn())).toBeNull();
    expect(currentSearch()).toBe('');
  });

  it('drops the return token when no payment waits for it', () => {
    saveRedirectOrder('org-1', 'order-1');
    clearRedirectOrder();
    openPage(`?clientToken=${RETURN_TOKEN}`);

    expect(claimRedirectReturn('org-1', owner, jest.fn())).toBeNull();
    expect(currentSearch()).toBe('');
  });
});
