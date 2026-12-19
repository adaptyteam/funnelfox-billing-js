/**
 * @fileoverview The SDK card skin on Primer Checkout's card form: our labels and fields around Primer's secure
 * inputs, which are styled only through Primer's CSS tokens.
 */

import type {
  CardInputElements,
  CardInputElementsWithButton,
  CardInputSelectors,
  CheckoutRenderOptions,
} from './types';
import { ConfigurationError } from './errors';
import { isValidEmail } from './utils/validation';
import { DEFAULT_TEXTS } from './texts';

const TOKENS_STYLE_ID = 'ff-primer-card-tokens';

// Matches the hosted-input skin: 36 px fields, 10 px text inset, 6 px radius, the same border and error colors.
// Primer sizes a field as line-height + 2 x --primer-space-medium and insets the text by the same token, so the
// 36 px height with a 10 px inset is 14 px + 2 x 10 px + 2 x 1 px border.
const TOKENS_CSS = `
.ff-primer-card primer-card-form {
  --primer-typography-body-large-font: inherit;
  --primer-typography-body-large-size: 16px;
  --primer-typography-body-large-line-height: 14px;
  --primer-space-medium: 10px;
  --primer-space-xsmall: 4px;
  --primer-radius-small: 6px;
  --primer-width-default: 1;
  --primer-width-focus: 1;
  --primer-width-error: 1;
  --primer-color-border-outlined-default: rgb(0 0 0 / 10%);
  --primer-color-border-outlined-hover: rgb(0 0 0 / 10%);
  --primer-color-border-outlined-active: rgb(0 0 0 / 10%);
  --primer-color-border-outlined-focus: rgb(0 0 0 / 10%);
  --primer-color-border-outlined-error: rgb(227, 47, 65);
  --primer-color-background-outlined-default: transparent;
  --primer-color-background-outlined-hover: transparent;
  --primer-color-background-outlined-active: transparent;
  --primer-color-background-outlined-focus: transparent;
  --primer-color-background-outlined-error: transparent;
  --primer-color-text-outlined-default: #000;
  --primer-color-text-placeholder: #757575;
  --primer-color-text-negative: #df1b41;
  --primer-typography-error-font: inherit;
  --primer-typography-error-size: 15px;
  --primer-typography-error-line-height: 17px;
  --primer-color-focus: transparent;
  display: block;
}
/* Primer's dialogs (3DS challenge) sit on z-index 1000 with no token to change it, so a page element above 1000
   would cover the challenge. checkout-web v2 used 100000. The host is display: contents, which ignores z-index;
   fixed keeps it out of the page flow (no extra gap in a flex or grid body). */
primer-portal-dialog {
  display: block;
  position: fixed;
  top: 0;
  left: 0;
  z-index: 100000;
}
/* Primer sizes a wallet button as 20 px + 2 x --primer-space-medium: 54 px with a 28 px radius, as in the legacy skin. The width
   follows the container, also one that centres its content (the default skin's wallet blocks), as the legacy
   buttons with buttonSizeMode fill did. */
.ff-primer-wallet {
  --primer-space-medium: 17px;
  --apple-pay-button-border-radius: 28px;
  width: 100%;
}
/* The Apple Pay button takes its height from the token on the document element, not from its host, and Primer
   declares the token on :root, so a more specific selector is needed. Everything else Primer renders outside
   <primer-checkout> (the method providers, the 3DS dialog) keeps Primer's default, 12 px in the pinned version,
   unless a rule above or below sets its own. */
html:root {
  --primer-space-medium: 17px;
}
primer-provider,
primer-portal-dialog {
  --primer-space-medium: 12px;
}
/* The expiry and CVV iframes are 20 px tall, but Primer aligns them to the top of a line-height tall slot, while the
   number field centres its iframe. A 20 px line keeps their 36 px field and puts the text in the middle, 3 px
   closer to the left border than in the number field. Only in the SDK's card markup: a host's own markup keeps
   the tokens it sets on its card form. */
.ff-primer-card .card-form-row primer-input-card-expiry,
.ff-primer-card .card-form-row primer-input-cvv {
  --primer-typography-body-large-line-height: 20px;
  --primer-space-medium: 7px;
}
/* The legacy hosted-input container is 3 px taller than its field: the gap under its inline iframe. */
.ff-primer-card primer-input-card-number,
.ff-primer-card primer-input-card-expiry,
.ff-primer-card primer-input-cvv {
  display: block;
  margin-bottom: 3px;
}
.ff-primer-card .ff-primer-cardholder-relay {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
`;

export function ensureTokens() {
  if (document.getElementById(TOKENS_STYLE_ID)) {
    return;
  }
  const style = document.createElement('style');
  style.id = TOKENS_STYLE_ID;
  style.textContent = TOKENS_CSS;
  document.head.appendChild(style);
}

export interface PrimerCardForm {
  submit(): Promise<void>;
  /**
   * Validates the skin's own fields, showing their errors. A `ConfigurationError` means the markup has no field for
   * something this payment requires, so the customer cannot fix it.
   */
  ownFieldsValid(): boolean | ConfigurationError;
  setDisabled(disabled: boolean): void;
  /** Keeps the form's current height while a payment is under way, for the time Primer hides the paid form. */
  holdSize(hold: boolean): void;
  destroy(): void;
}

function isLoader(node: ChildNode) {
  return (
    node instanceof HTMLElement && node.classList.contains('loader-container')
  );
}

function cardFormNodes(
  elements: CardInputElements | CardInputElementsWithButton
): HTMLElement[] {
  const nodes: (HTMLElement | undefined)[] = [
    elements.cardNumber,
    elements.expiryDate,
    elements.cvv,
    elements.cardholderName,
    elements.emailAddress,
  ];
  if ('button' in elements) {
    nodes.push(elements.button);
  }
  return nodes.filter((node): node is HTMLElement => Boolean(node));
}

function closestCommonAncestor(
  nodes: HTMLElement[],
  boundary: HTMLElement
): HTMLElement {
  let ancestor = nodes[0]?.parentElement;
  while (ancestor && ancestor !== boundary) {
    const current = ancestor;
    if (nodes.every(node => current.contains(node))) {
      return current;
    }
    ancestor = ancestor.parentElement;
  }
  return boundary;
}

/** The children of `root` from the first to the last one that holds a card field: wallet mounts around them stay put. */
function cardFormRange(root: HTMLElement, nodes: HTMLElement[]): ChildNode[] {
  const children = Array.from(root.childNodes);
  const holdsCardField = (child: ChildNode) =>
    nodes.some(node => child.contains(node));
  const first = children.findIndex(holdsCardField);
  let last = children.length - 1;
  while (last > first && !holdsCardField(children[last])) {
    last -= 1;
  }
  return first === -1 ? children : children.slice(first, last + 1);
}

/**
 * Moves the rendered card skin into `<primer-card-form>` (Primer's inputs must live inside it) and puts Primer's
 * number, expiry and CVV inputs into the skin's containers. Our own fields keep the legacy wrapper's validation.
 */
export function renderPrimerCardForm(
  provider: HTMLElement,
  htmlNode: HTMLElement,
  elements: CardInputElements | CardInputElementsWithButton,
  options: CheckoutRenderOptions,
  setCardholderName: (cardholderName: string) => void
): PrimerCardForm {
  ensureTokens();
  const skinRoot = elements.cardNumber.closest<HTMLElement>(
    '.ff-card-form-container'
  );
  const cardNodes = cardFormNodes(elements);
  const formRoot = skinRoot || closestCommonAncestor(cardNodes, htmlNode);
  // Primer stops rendering the provider's content once its payment succeeds, while Billing may still be confirming
  // the order: the skin's loader stays outside, over the form root.
  const movedNodes = skinRoot
    ? Array.from(formRoot.childNodes).filter(node => !isLoader(node))
    : cardFormRange(formRoot, cardNodes);

  const form = document.createElement('primer-card-form');
  form.setAttribute('hide-labels', '');
  const slot = document.createElement('div');
  slot.slot = 'card-form-content';
  formRoot.insertBefore(provider, movedNodes[0] ?? null);
  slot.append(...movedNodes);
  form.appendChild(slot);
  provider.classList.add('ff-primer-card');
  provider.appendChild(form);

  const texts = options.texts ?? DEFAULT_TEXTS;
  const secureInputs: [HTMLElement, string, string, string][] = [
    [
      elements.cardNumber,
      'primer-input-card-number',
      texts.cardNumberPlaceholder,
      texts.cardNumber,
    ],
    [
      elements.expiryDate,
      'primer-input-card-expiry',
      texts.expiryPlaceholder,
      texts.expiryAria,
    ],
    [elements.cvv, 'primer-input-cvv', texts.cvvPlaceholder, texts.cvvAria],
  ];
  const addedNodes: HTMLElement[] = [];
  for (const [container, tag, placeholder, ariaLabel] of secureInputs) {
    const input = document.createElement(tag);
    input.setAttribute('placeholder', placeholder);
    input.setAttribute('aria-label', ariaLabel);
    container.prepend(input);
    addedNodes.push(input);
  }

  // Primer Checkout tokenizes the name from its hosted name iframe, and setCardholderName only reaches that iframe
  // once it is mounted. The customer types into our field, so the iframe is kept out of sight and out of focus.
  if (elements.cardholderName) {
    const relay = document.createElement('div');
    relay.className = 'ff-primer-cardholder-relay';
    relay.setAttribute('aria-hidden', 'true');
    relay.setAttribute('inert', '');
    relay.appendChild(document.createElement('primer-input-card-holder-name'));
    slot.appendChild(relay);
    addedNodes.push(relay);
  }

  const dispatchError = (
    name: keyof CardInputSelectors,
    error: string | null
  ) => {
    options.onInputChange?.(name, error);
  };
  const getEmailError = () => {
    if (!elements.emailAddress) {
      return null;
    }
    return isValidEmail(elements.emailAddress.value.trim())
      ? null
      : texts.emailInvalid;
  };
  const getPostalCodeError = () =>
    options.isPostalCodeRequired?.() && !elements.postalCode?.value.trim()
      ? texts.postalCodeRequired
      : null;
  const getCardholderError = () =>
    options.isCardholderNameRequired?.() &&
    !elements.cardholderName?.value.trim()
      ? texts.cardholderNameRequired
      : null;

  const onCardholderInput = (event: Event) => {
    setCardholderName((event.target as HTMLInputElement).value);
    dispatchError('cardholderName', null);
  };
  const onEmailInput = (event: Event) => {
    const email = (event.target as HTMLInputElement).value.trim();
    options.onCardInputValueChange?.('emailAddress', email);
    dispatchError(
      'emailAddress',
      email && !isValidEmail(email) ? texts.emailInvalid : null
    );
  };
  const onCountryChange = (event: Event) => {
    options.onCardInputValueChange?.(
      'countryCode',
      (event.target as HTMLSelectElement).value.trim()
    );
    if (!options.isPostalCodeRequired?.()) {
      dispatchError('postalCode', null);
    }
  };
  const onPostalCodeInput = (event: Event) => {
    options.onCardInputValueChange?.(
      'postalCode',
      (event.target as HTMLInputElement).value.trim()
    );
    dispatchError('postalCode', getPostalCodeError());
  };

  const getMissingFieldsError = () => {
    const missing = [
      options.isCardholderNameRequired?.() &&
        !elements.cardholderName &&
        'cardholderName',
      options.isPostalCodeRequired?.() && !elements.postalCode && 'postalCode',
    ].filter(Boolean);
    return missing.length
      ? new ConfigurationError(
          `This payment requires ${missing.join(' and ')}, but cardSelectors has no field for it`
        )
      : null;
  };
  const validateOwnFields = () => {
    const cardholderError = getCardholderError();
    const emailError = getEmailError();
    const postalCodeError = getPostalCodeError();
    dispatchError('cardholderName', cardholderError);
    dispatchError('emailAddress', emailError);
    dispatchError('postalCode', postalCodeError);
    return !cardholderError && !emailError && !postalCodeError;
  };
  const submit = async () => {
    validateOwnFields();
    // A name typed before Primer's name iframe loaded never reached it.
    if (elements.cardholderName) {
      setCardholderName(elements.cardholderName.value);
    }
    // Primer validates and highlights its inputs only on a submit, so it gets one even when our fields are invalid;
    // the payment it would then start is stopped by ownFieldsValid. The card form listens on itself: a submit
    // dispatched on the document does not reach a form inside a provider.
    form.dispatchEvent(
      new CustomEvent('primer:card-submit', { bubbles: true, composed: true })
    );
  };
  const onButtonClick = () => {
    void submit();
  };

  const button = 'button' in elements ? elements.button : undefined;
  const buttonType = button?.getAttribute('type');
  if (button) {
    // A submit-type button inside the card form would be submitted by Primer too, past our validation.
    button.type = 'button';
  }
  elements.cardholderName?.addEventListener('input', onCardholderInput);
  elements.emailAddress?.addEventListener('input', onEmailInput);
  elements.countrySelector?.addEventListener('change', onCountryChange);
  elements.postalCode?.addEventListener('input', onPostalCodeInput);
  button?.addEventListener('click', onButtonClick);

  const ownFields = [
    elements.cardholderName,
    elements.emailAddress,
    elements.countrySelector,
    elements.postalCode,
    button,
  ];

  let heldMinHeight: string | undefined;
  return {
    submit,
    ownFieldsValid: () => getMissingFieldsError() ?? validateOwnFields(),
    setDisabled: (disabled: boolean) => {
      form.toggleAttribute('disabled', disabled);
      for (const field of ownFields) {
        if (field) {
          field.disabled = disabled;
        }
      }
    },
    holdSize: (hold: boolean) => {
      if (hold && heldMinHeight === undefined) {
        heldMinHeight = formRoot.style.minHeight;
        // The computed height is the box min-height applies to, whatever the box-sizing and transforms.
        formRoot.style.minHeight = getComputedStyle(formRoot).height;
      } else if (!hold && heldMinHeight !== undefined) {
        formRoot.style.minHeight = heldMinHeight;
        heldMinHeight = undefined;
      }
    },
    destroy: () => {
      if (heldMinHeight !== undefined) {
        formRoot.style.minHeight = heldMinHeight;
        heldMinHeight = undefined;
      }
      elements.cardholderName?.removeEventListener('input', onCardholderInput);
      elements.emailAddress?.removeEventListener('input', onEmailInput);
      elements.countrySelector?.removeEventListener('change', onCountryChange);
      elements.postalCode?.removeEventListener('input', onPostalCodeInput);
      button?.removeEventListener('click', onButtonClick);
      if (typeof buttonType === 'string') {
        button?.setAttribute('type', buttonType);
      } else {
        button?.removeAttribute('type');
      }
      // The markup belongs to the page, which may render a checkout into it again.
      for (const node of addedNodes) {
        node.remove();
      }
      const anchor = provider.parentNode === formRoot ? provider : null;
      for (const node of Array.from(slot.childNodes)) {
        formRoot.insertBefore(node, anchor);
      }
    },
  };
}
