import { PaymentMethod } from '../../enums';
import type {
  CheckoutConfig,
  CheckoutTemplatePreviewOptions,
} from '../../types';
import { resolveTexts } from '../../texts';
import { isTemplateSkin } from '../template-names';
import { TemplateSkin } from './index';
import { methodKey } from './markup';

const WALLET_NAMES: Record<string, string> = {
  [PaymentMethod.APPLE_PAY]: 'Apple Pay',
  [PaymentMethod.GOOGLE_PAY]: 'Google Pay',
  [PaymentMethod.PAYPAL]: 'PayPal',
};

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
      const button = document.createElement('div');
      button.className = `ff-tpl-preview-wallet ff-tpl-preview-wallet--${methodKey(method)}`;
      button.textContent = WALLET_NAMES[method];
      slot?.appendChild(button);
    });
  skin.onMethodsAvailable(options.methods);
  skin.onLoaderChange(false);
  root?.setAttribute('inert', '');
  return () => {
    skin.onDestroy();
    container.removeAttribute('data-ff-preview');
  };
}
