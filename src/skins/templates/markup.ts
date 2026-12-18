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
  [PaymentMethod.ADYEN_IDEAL]: 'idealButton',
};

const tileLabel = (method: PaymentMethod, texts: CheckoutTexts) =>
  ({
    [PaymentMethod.PAYMENT_CARD]: texts.methodCard,
    [PaymentMethod.PAYPAL]: 'PayPal',
    [PaymentMethod.APPLE_PAY]: 'Apple Pay',
    [PaymentMethod.GOOGLE_PAY]: 'Google Pay',
    [PaymentMethod.ADYEN_IDEAL]: 'iDEAL',
  })[method];

const LOCK_ICON =
  '<svg class="ff-tpl-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M4 7V5a4 4 0 1 1 8 0v2h.5A1.5 1.5 0 0 1 14 8.5v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 13.5v-5A1.5 1.5 0 0 1 3.5 7H4Zm2 0h4V5a2 2 0 1 0-4 0v2Z"/></svg>';

const CARD_ICON =
  '<svg class="ff-tpl-icon" viewBox="0 0 20 16" aria-hidden="true" focusable="false"><rect x="1" y="2" width="18" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M1 6h18" stroke="currentColor" stroke-width="1.6"/></svg>';

const APPLE_ICON =
  '<svg class="ff-tpl-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12.15 6.9c-.95 0-2.42-1.08-3.96-1.04-2.04.03-3.91 1.18-4.96 3.01-2.12 3.68-.55 9.1 1.52 12.09 1.01 1.45 2.21 3.09 3.79 3.04 1.52-.07 2.09-.99 3.94-.99 1.83 0 2.35.99 3.96.95 1.64-.03 2.68-1.48 3.68-2.95 1.16-1.69 1.64-3.33 1.66-3.42-.04-.01-3.18-1.22-3.22-4.86-.03-3.04 2.48-4.49 2.6-4.56-1.43-2.09-3.62-2.32-4.39-2.38-2-.16-3.68 1.09-4.61 1.09ZM15.53 3.83c.84-1.01 1.4-2.43 1.25-3.83-1.21.05-2.66.81-3.53 1.82-.78.9-1.45 2.34-1.27 3.71 1.34.1 2.71-.69 3.56-1.7Z"/></svg>';

const GOOGLE_ICON =
  '<svg class="ff-tpl-icon" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5Z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65Z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19Z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48Z"/></svg>';

const PAYPAL_ICON =
  '<svg class="ff-tpl-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="#003087" d="M6.6 2h6.6c3.2 0 5 1.6 4.5 4.6-.5 3.1-2.7 4.6-5.6 4.6H9.9l-1.2 7.3H4.4Z"/><path fill="#0070E0" d="M9.6 5.4h5.3c2.9 0 4.4 1.5 4 4.3-.5 2.9-2.5 4.4-5.3 4.4h-1.8l-1 6.1H7.2Z" opacity=".9"/></svg>';

const BANK_ICON =
  '<svg class="ff-tpl-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path fill="currentColor" d="M8 1 1 4.5V6h14V4.5L8 1ZM2.5 7v5h2V7h-2Zm4.5 0v5h2V7H7Zm4.5 0v5h2V7h-2ZM1 13v2h14v-2H1Z"/></svg>';

const TILE_ICONS: Record<PaymentMethod, string> = {
  [PaymentMethod.PAYMENT_CARD]: CARD_ICON,
  [PaymentMethod.APPLE_PAY]: APPLE_ICON,
  [PaymentMethod.GOOGLE_PAY]: GOOGLE_ICON,
  [PaymentMethod.PAYPAL]: PAYPAL_ICON,
  [PaymentMethod.ADYEN_IDEAL]: BANK_ICON,
};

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
          TILE_ICONS[m]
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
