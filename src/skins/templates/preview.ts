import { PaymentMethod } from '../../enums';
import type {
  CheckoutConfig,
  CheckoutTemplatePreviewOptions,
} from '../../types';
import { resolveTexts } from '../../texts';
import { DEFAULT_BUTTONS_OPTIONS } from '../../constants';
import { isTemplateSkin } from '../template-names';
import { TemplateSkin } from './index';
import { methodKey } from './markup';
import { APPLE_PAY_LOGO, GOOGLE_PAY_LOGO, PAYPAL_LOGO } from './wallet-logos';
import { renderRedirectMethodButton } from '../../utils/redirect-method-button';

const APPLE_PAY_PREFIXES: Record<string, string> = {
  plain: '',
  continue: 'Continue with',
  buy: 'Buy with',
  'check-out': 'Check out with',
  checkout: 'Check out with',
  subscribe: 'Subscribe with',
  order: 'Order with',
  pay: 'Pay with',
};

const GOOGLE_PAY_PREFIXES: Record<string, string> = {
  plain: '',
  pay: 'Pay with',
  buy: 'Buy with',
  checkout: 'Checkout with',
  order: 'Order with',
  subscribe: 'Subscribe with',
  book: 'Book with',
  donate: 'Donate with',
};

interface WalletLook {
  prefix: string;
  name: string;
  logo: string;
}

/** The stand-in looks like the real button: the words of its button type, from the same defaults the checkout uses,
 * and the wallet's wordmark. */
function walletLook(
  method: PaymentMethod,
  options: CheckoutTemplatePreviewOptions
): WalletLook {
  if (method === PaymentMethod.APPLE_PAY) {
    const type =
      options.applePay?.buttonType ??
      DEFAULT_BUTTONS_OPTIONS[PaymentMethod.APPLE_PAY].buttonType ??
      'plain';
    return {
      prefix: APPLE_PAY_PREFIXES[type] ?? '',
      name: 'Apple Pay',
      logo: APPLE_PAY_LOGO,
    };
  }
  if (method === PaymentMethod.GOOGLE_PAY) {
    const type =
      options.googlePay?.buttonType ??
      DEFAULT_BUTTONS_OPTIONS[PaymentMethod.GOOGLE_PAY]?.buttonType ??
      'plain';
    return {
      prefix: GOOGLE_PAY_PREFIXES[type] ?? '',
      name: 'Google Pay',
      logo: GOOGLE_PAY_LOGO,
    };
  }
  return { prefix: 'Pay with', name: 'PayPal', logo: PAYPAL_LOGO };
}

function walletButton(method: PaymentMethod, look: WalletLook) {
  const button = document.createElement('div');
  button.className = `ff-tpl-preview-wallet ff-tpl-preview-wallet--${methodKey(method)}`;
  button.setAttribute(
    'aria-label',
    look.prefix ? `${look.prefix} ${look.name}` : look.name
  );
  if (look.prefix) {
    const prefix = document.createElement('span');
    prefix.textContent = look.prefix;
    button.appendChild(prefix);
  }
  button.insertAdjacentHTML('beforeend', look.logo);
  return button;
}

let previewCount = 0;

function fakeInput(text: string) {
  const input = document.createElement('div');
  input.className = 'ff-card-form-text-input ff-tpl-preview-input';
  input.textContent = text;
  return input;
}

/**
 * Draws a template the way the checkout shows it, without a session, Primer or any request: card fields and
 * wallet buttons are drawn stand-ins, and nothing in it can be clicked. For builders that preview a layout.
 * Returns a function that removes it.
 */
export async function renderCheckoutTemplatePreview(
  container: HTMLElement,
  options: CheckoutTemplatePreviewOptions
): Promise<() => void> {
  if (!isTemplateSkin(options.template)) {
    throw new Error('Classic has no template preview');
  }
  previewCount += 1;
  const previewId = `ff-tpl-preview-${previewCount}`;
  container.setAttribute('data-ff-preview', previewId);
  const skin = new TemplateSkin({
    priceId: '',
    customer: { externalId: '' },
    container: `[data-ff-preview="${previewId}"]`,
    template: options.template,
    theme: options.theme,
    texts: options.texts,
    locale: options.locale,
    card: options.card,
    paymentMethodOrder: options.methods,
  } as CheckoutConfig);
  await skin.init();
  const root = container.querySelector<HTMLElement>(
    ':scope > .ff-tpl:last-child'
  );
  const texts = resolveTexts(options.texts);
  const field = (id: string) =>
    root?.querySelector<HTMLElement>(`[data-ff-id="${id}"], #${id}`);
  field('cardNumberInput')?.prepend(fakeInput(texts.cardNumberPlaceholder));
  field('expiryInput')?.prepend(fakeInput(texts.expiryPlaceholder));
  field('cvvInput')?.prepend(fakeInput(texts.cvvPlaceholder));
  options.methods
    .filter(method => method !== PaymentMethod.PAYMENT_CARD)
    .forEach(method => {
      const slot = root?.querySelector(
        `.ff-tpl-method--${methodKey(method)} .ff-tpl-wallet-button`
      );
      if (!slot) {
        return;
      }
      if (method === PaymentMethod.ADYEN_IDEAL) {
        renderRedirectMethodButton(
          slot as HTMLElement,
          method,
          texts.payWithIdeal
        );
        return;
      }
      slot.appendChild(walletButton(method, walletLook(method, options)));
    });
  skin.onMethodsAvailable(options.methods);
  skin.onLoaderChange(false);
  root?.setAttribute('inert', '');
  return () => {
    skin.onDestroy();
    container.removeAttribute('data-ff-preview');
  };
}
