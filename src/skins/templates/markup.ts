import { PaymentMethod } from '../../enums';
import type { TemplateSkinName } from '../template-names';
import type { CheckoutTexts } from '../../types';

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, char => HTML_ESCAPES[char]);

/** Kebab key used in class names, e.g. APPLE_PAY -> apple-pay. */
export const methodKey = (method: PaymentMethod) =>
  method.replace(/_/g, '-').toLowerCase();

const BUTTON_IDS: Record<
  Exclude<PaymentMethod, PaymentMethod.PAYMENT_CARD>,
  string
> = {
  [PaymentMethod.APPLE_PAY]: 'applePayButton',
  [PaymentMethod.GOOGLE_PAY]: 'googlePayButton',
  [PaymentMethod.PAYPAL]: 'paypalButton',
};

const tileLabel = (method: PaymentMethod, texts: CheckoutTexts) =>
  ({
    [PaymentMethod.PAYMENT_CARD]: texts.methodCard,
    [PaymentMethod.PAYPAL]: 'PayPal',
    [PaymentMethod.APPLE_PAY]: 'Apple Pay',
    [PaymentMethod.GOOGLE_PAY]: 'Google Pay',
  })[method];

const LOCK_ICON =
  '<svg class="ff-tpl-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M4 7V5a4 4 0 1 1 8 0v2h.5A1.5 1.5 0 0 1 14 8.5v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 13.5v-5A1.5 1.5 0 0 1 3.5 7H4Zm2 0h4V5a2 2 0 1 0-4 0v2Z"/></svg>';

const CARD_ICON =
  '<svg class="ff-tpl-icon" viewBox="0 0 20 16" aria-hidden="true" focusable="false"><rect x="1" y="2" width="18" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M1 6h18" stroke="currentColor" stroke-width="1.6"/></svg>';

const CHEVRON_ICON =
  '<svg class="ff-tpl-icon ff-tpl-chevron" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const CHECK_ICON =
  '<svg class="ff-tpl-success-icon" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><circle cx="24" cy="24" r="22" fill="currentColor"/><path d="M14 24.5l6.5 6.5L34 17.5" fill="none" stroke="var(--ff-accent-contrast)" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function walletBlock(method: PaymentMethod) {
  const key = methodKey(method);
  const id = BUTTON_IDS[method as keyof typeof BUTTON_IDS];
  return `<div class="ff-tpl-method ff-tpl-method--${key}" data-method="${method}">
    <div class="ff-tpl-wallet-button" id="${id}"></div>
    <div class="ff-tpl-errors" role="alert"></div>
  </div>`;
}

function cardForm(texts: CheckoutTexts) {
  return `<div class="ff-tpl-card-form" id="cardForm">
      <div class="ff-tpl-loader" aria-hidden="true"><span class="ff-tpl-spinner"></span></div>
      <div class="ff-tpl-errors" role="alert"></div>
      <button class="ff-tpl-submit" id="submitButton" type="button">${LOCK_ICON}<span>${escapeHtml(texts.submit)}</span></button>
      <p class="ff-tpl-secure">${LOCK_ICON}<span>${escapeHtml(texts.secure)}</span></p>
    </div>`;
}

function cardBlock(collapsible: boolean, texts: CheckoutTexts) {
  const toggle = collapsible
    ? `<button type="button" class="ff-tpl-card-toggle" aria-expanded="false" aria-controls="ff-tpl-card-panel">${CARD_ICON}<span>${escapeHtml(texts.payWithCard)}</span>${CHEVRON_ICON}</button>`
    : '';
  return `<div class="ff-tpl-method ff-tpl-method--payment-card" data-method="${PaymentMethod.PAYMENT_CARD}">
    ${toggle}
    <div class="ff-tpl-card-panel${collapsible ? ' is-collapsed' : ''}" id="ff-tpl-card-panel"${collapsible ? ' inert' : ''}>
      ${cardForm(texts)}
    </div>
  </div>`;
}

function stackedLayout(
  order: PaymentMethod[],
  collapsible: boolean,
  texts: CheckoutTexts
) {
  const wallets = order.filter(m => m !== PaymentMethod.PAYMENT_CARD);
  return `<div class="ff-tpl-wallets">${wallets.map(walletBlock).join('')}</div>
    <div class="ff-tpl-divider"><span>${escapeHtml(collapsible ? texts.or : texts.orPayWithCard)}</span></div>
    ${cardBlock(collapsible, texts)}`;
}

function tilesLayout(order: PaymentMethod[], texts: CheckoutTexts) {
  const tiles = order
    .map(
      m =>
        `<button type="button" role="tab" class="ff-tpl-tile ff-tpl-tile--${methodKey(m)}" data-method="${m}" aria-selected="false" aria-controls="ff-tpl-panel-${methodKey(m)}" id="ff-tpl-tile-${methodKey(m)}">${
          m === PaymentMethod.PAYMENT_CARD ? CARD_ICON : ''
        }<span>${escapeHtml(tileLabel(m, texts))}</span></button>`
    )
    .join('');
  const panels = order
    .map(m => {
      const key = methodKey(m);
      const inner =
        m === PaymentMethod.PAYMENT_CARD
          ? `<div class="ff-tpl-card-panel">${cardForm(texts)}</div>`
          : `<div class="ff-tpl-wallet-button" id="${BUTTON_IDS[m as keyof typeof BUTTON_IDS]}"></div><div class="ff-tpl-errors" role="alert"></div>`;
      return `<div class="ff-tpl-method ff-tpl-panel ff-tpl-method--${key}" data-method="${m}" role="tabpanel" id="ff-tpl-panel-${key}" aria-labelledby="ff-tpl-tile-${key}">${inner}</div>`;
    })
    .join('');
  return `<div class="ff-tpl-tiles" role="tablist" aria-label="${escapeHtml(texts.paymentMethod)}">${tiles}</div>
    <div class="ff-tpl-panels">${panels}</div>`;
}

export function successMarkup(texts: CheckoutTexts) {
  return `<div class="ff-tpl-success" role="status">${CHECK_ICON}<p>${escapeHtml(texts.success)}</p></div>`;
}

/** Whole template markup. `order` must contain every payment method exactly once. */
export function templateMarkup(
  name: TemplateSkinName,
  order: PaymentMethod[],
  texts: CheckoutTexts
) {
  const body =
    name === 'tiles'
      ? tilesLayout(order, texts)
      : stackedLayout(order, name === 'wallet-first', texts);
  return `<div class="ff-tpl ff-tpl--${name} is-loading" data-ff-template="${name}">${body}</div>`;
}
