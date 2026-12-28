import { readFileSync } from 'fs';
import { join } from 'path';
import {
  PRIMER_REDIRECT_KEY,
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

/** What happens when a payment goes to the bank: we save its order, and primer-js keeps the payment id. */
function sendToBank(orgId: string, orderId: string, paymentId = 'pay-1') {
  saveRedirectOrder(orgId, orderId);
  window.sessionStorage.setItem(
    `primer:redirect-flow:${paymentId}`,
    JSON.stringify({ paymentMethod: 'ADYEN_IDEAL' })
  );
}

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

  it('does not take the return of an earlier payment for the order saved last', () => {
    sendToBank('org', 'order-1', 'pay-1');
    saveRedirectOrder('org', 'order-2');
    openPage(`?clientToken=${RETURN_TOKEN}`);

    expect(claimRedirectReturn('org', {}, jest.fn())).toBeNull();
  });

  it('relies on a storage key the installed primer-js really uses', () => {
    const primerJs = readFileSync(
      join(
        __dirname,
        '../node_modules/@primer-io/primer-js/dist/primer-loader.js'
      ),
      'utf8'
    );

    expect(primerJs).toContain(`"${PRIMER_REDIRECT_KEY}"`);
  });

  it('uses the return URL the integrator passes, without a stale return token', () => {
    expect(redirectReturnUrl('https://shop.example/back#top')).toBe(
      'https://shop.example/back#top'
    );
    expect(
      redirectReturnUrl(
        `https://shop.example/back?step=pay&clientToken=${RETURN_TOKEN}`
      )
    ).toBe('https://shop.example/back?step=pay');
  });

  const owner = {};
  const other = {};

  afterEach(() => {
    releaseRedirectReturn(owner, false);
    releaseRedirectReturn(other, false);
  });

  it('gives back the saved order of the org and forgets it once the payment is finished', () => {
    sendToBank('org-1', 'order-1');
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

  it('keeps the order another checkout sent to the bank while the claimed payment was settling', () => {
    sendToBank('org-1', 'order-1');
    openPage(`?clientToken=${RETURN_TOKEN}`);
    expect(claimRedirectReturn('org-1', owner, jest.fn())).not.toBeNull();

    sendToBank('org-1', 'order-2', 'pay-2');
    releaseRedirectReturn(owner, true);
    expect(currentSearch()).toBe('');

    const secondReturn = token({
      intent: 'REDIRECTION_END',
      paymentId: 'pay-2',
    });
    openPage(`?clientToken=${secondReturn}`);
    expect(claimRedirectReturn('org-1', other, jest.fn())).toEqual({
      orderId: 'order-2',
      clientToken: secondReturn,
    });
  });

  it('keeps a new payment of the same order sent to the bank while the claimed one was settling', () => {
    sendToBank('org-1', 'order-1');
    openPage(`?clientToken=${RETURN_TOKEN}`);
    expect(claimRedirectReturn('org-1', owner, jest.fn())).not.toBeNull();

    sendToBank('org-1', 'order-1', 'pay-2');
    releaseRedirectReturn(owner, true);

    const secondReturn = token({
      intent: 'REDIRECTION_END',
      paymentId: 'pay-2',
    });
    openPage(`?clientToken=${secondReturn}`);
    expect(claimRedirectReturn('org-1', other, jest.fn())).toMatchObject({
      orderId: 'order-1',
    });
  });

  it('leaves an unfinished payment to the checkout that waited for it', () => {
    sendToBank('org-1', 'order-1');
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

  it('leaves a return token that replaced the claimed one to the checkout waiting for it', () => {
    sendToBank('org-1', 'order-1');
    openPage(`?clientToken=${RETURN_TOKEN}`);
    const retry = jest.fn();
    expect(claimRedirectReturn('org-1', owner, jest.fn())).not.toBeNull();
    expect(claimRedirectReturn('org-1', other, retry)).toBeNull();

    sendToBank('org-1', 'order-2', 'pay-2');
    const secondReturn = token({
      intent: 'REDIRECTION_END',
      paymentId: 'pay-2',
    });
    openPage(`?step=2&clientToken=${secondReturn}`);
    releaseRedirectReturn(owner, true);

    expect(currentSearch()).toBe(`?step=2&clientToken=${secondReturn}`);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(claimRedirectReturn('org-1', other, jest.fn())).toEqual({
      orderId: 'order-2',
      clientToken: secondReturn,
    });
  });

  it('ignores a token that is not a return from the bank', () => {
    sendToBank('org-1', 'order-1');
    const checkoutToken = token({ intent: 'CHECKOUT' });
    openPage(`?clientToken=${checkoutToken}`);

    expect(claimRedirectReturn('org-1', owner, jest.fn())).toBeNull();
    expect(currentSearch()).toBe(`?clientToken=${checkoutToken}`);
  });

  it('leaves an order of another org to that org', () => {
    sendToBank('org-2', 'order-2');
    openPage(`?clientToken=${RETURN_TOKEN}`);

    expect(claimRedirectReturn('org-1', owner, jest.fn())).toBeNull();
    expect(currentSearch()).toBe(`?clientToken=${RETURN_TOKEN}`);
    expect(claimRedirectReturn('org-2', other, jest.fn())).toMatchObject({
      orderId: 'order-2',
    });
  });

  it('forgets an order saved too long ago', () => {
    jest.useFakeTimers({ now: new Date('2026-12-23T10:00:00Z') });
    sendToBank('org-1', 'order-1');
    jest.setSystemTime(new Date('2026-12-23T11:30:00Z'));
    openPage(`?clientToken=${RETURN_TOKEN}`);

    expect(claimRedirectReturn('org-1', owner, jest.fn())).toBeNull();
    expect(currentSearch()).toBe('');
  });

  it('drops the return token when no payment waits for it', () => {
    sendToBank('org-1', 'order-1');
    clearRedirectOrder('order-1');
    openPage(`?clientToken=${RETURN_TOKEN}`);

    expect(claimRedirectReturn('org-1', owner, jest.fn())).toBeNull();
    expect(currentSearch()).toBe('');
  });

  it('does not resume a payment the saved order did not send to the bank', () => {
    sendToBank('org-1', 'order-1', 'pay-other');
    openPage(`?clientToken=${RETURN_TOKEN}`);

    expect(claimRedirectReturn('org-1', owner, jest.fn())).toBeNull();
    expect(currentSearch()).toBe('');
    expect(
      window.sessionStorage.getItem('funnelfox-billing:redirect-order')
    ).not.toBeNull();
  });

  it('keeps the payment it matched once primer-js drops its own record', () => {
    sendToBank('org-1', 'order-1');
    openPage(`?clientToken=${RETURN_TOKEN}`);
    expect(claimRedirectReturn('org-1', owner, jest.fn())).not.toBeNull();
    releaseRedirectReturn(owner, false);
    window.sessionStorage.removeItem('primer:redirect-flow:pay-1');

    expect(claimRedirectReturn('org-1', other, jest.fn())).toMatchObject({
      orderId: 'order-1',
    });

    const otherPayment = token({
      intent: 'REDIRECTION_END',
      paymentId: 'pay-2',
    });
    releaseRedirectReturn(other, false);
    window.sessionStorage.setItem(
      'primer:redirect-flow:pay-2',
      JSON.stringify({ paymentMethod: 'ADYEN_IDEAL' })
    );
    openPage(`?clientToken=${otherPayment}`);
    expect(claimRedirectReturn('org-1', owner, jest.fn())).toBeNull();
  });

  it('leaves the saved order of another attempt in place', () => {
    sendToBank('org-1', 'order-1');

    clearRedirectOrder('order-2');
    openPage(`?clientToken=${RETURN_TOKEN}`);

    expect(claimRedirectReturn('org-1', owner, jest.fn())).toMatchObject({
      orderId: 'order-1',
    });
  });
});
