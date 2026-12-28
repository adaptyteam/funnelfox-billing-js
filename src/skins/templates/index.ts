import './styles.css';
import type { Skin, SkinFactory, CardSessionFieldConfig } from '../types';
import { PaymentMethod } from '../../enums';
import type {
  CardInputElementsWithButton,
  CardInputSelectors,
  CheckoutConfig,
  CheckoutState,
  CheckoutTexts,
  PaymentButtonElements,
} from '../../types';
import { fillText, resolveTexts } from '../../texts';
import CardSkin from '../card';
import {
  DEFAULT_BUTTONS_OPTIONS,
  DEFAULT_PAYMENT_METHOD_ORDER,
} from '../../constants';
import { merge } from '../../utils/helpers';
import { fromMinorUnits } from '../../utils/currency';
import { isTemplateSkin, type TemplateSkinName } from '../template-names';
import { methodKey, successMarkup, templateMarkup } from './markup';
import { scopeIds } from './scope-ids';
import {
  resolveTheme,
  themeCardInputStyle,
  themeCssVariables,
  themePrimerCheckoutTokens,
  themeWalletOptions,
  type ResolvedTheme,
} from './theme';

/** Minor units to a localized price, e.g. {999, 'usd'} -> "$9.99". Null when the currency is unknown. */
export function formatAmount(
  {
    value,
    currency,
  }: {
    value: number;
    currency: string;
  },
  locale?: string
): string | null {
  try {
    return currencyFormat(currency, locale).format(
      fromMinorUnits(value, currency)
    );
  } catch {
    return null;
  }
}

function currencyFormat(currency: string, locale?: string) {
  const options = {
    style: 'currency' as const,
    currency: currency.toUpperCase(),
  };
  if (locale) {
    try {
      return new Intl.NumberFormat(locale, options);
    } catch {
      return new Intl.NumberFormat('en-US', options);
    }
  }
  return new Intl.NumberFormat('en-US', options);
}

const ALL_METHODS = [
  PaymentMethod.APPLE_PAY,
  PaymentMethod.GOOGLE_PAY,
  PaymentMethod.PAYPAL,
  PaymentMethod.ADYEN_IDEAL,
  PaymentMethod.PAYMENT_CARD,
];

/** Client order first, then any method the client left out (kept hidden, see `excluded`). */
export function resolveMethodOrder(order?: PaymentMethod[]): {
  order: PaymentMethod[];
  excluded: Set<PaymentMethod>;
} {
  const wanted = (order?.length ? order : DEFAULT_PAYMENT_METHOD_ORDER).filter(
    (m, i, arr) => ALL_METHODS.includes(m) && arr.indexOf(m) === i
  );
  const rest = ALL_METHODS.filter(m => !wanted.includes(m));
  return { order: [...wanted, ...rest], excluded: new Set(rest) };
}

/**
 * Skin for the 'express', 'wallet-first' and 'tiles' templates.
 * Everything it renders lives under `.ff-tpl` and every CSS rule is scoped to it,
 * so the classic skin is never affected.
 */
export class TemplateSkin implements Skin {
  private containerEl: HTMLElement;
  private rootEl: HTMLElement;
  private cardInstance: CardSkin;
  private cardInputElements: CardInputElementsWithButton;
  private readonly name: TemplateSkinName;
  private readonly theme: ResolvedTheme;
  private readonly showAmount: boolean;
  private texts: CheckoutTexts;
  private lastAmount: { value: number; currency: string } | null = null;
  private readonly order: PaymentMethod[];
  private excluded: Set<PaymentMethod>;
  private availableMethods: PaymentMethod[] = [];
  private failedMethods = new Set<PaymentMethod>();
  private selectedMethod: PaymentMethod | null = null;
  private currentPurchaseMethod: PaymentMethod | null = null;
  private cleanups: Array<() => void> = [];

  constructor(
    private checkoutConfig: CheckoutConfig,
    private cardSessionFieldConfig?: CardSessionFieldConfig
  ) {
    const template = checkoutConfig.template;
    if (!isTemplateSkin(template)) {
      throw new Error(`Unknown checkout template: ${String(template)}`);
    }
    this.name = template;
    const containerEl = document.querySelector<HTMLElement>(
      checkoutConfig.container
    );
    if (!containerEl) {
      throw new Error(
        `Container element not found for selector: ${checkoutConfig.container}`
      );
    }
    this.containerEl = containerEl;
    this.theme = resolveTheme(checkoutConfig.theme);
    this.showAmount = checkoutConfig.theme?.showAmount === true;
    this.texts = resolveTexts(checkoutConfig.texts);
    const { order, excluded } = resolveMethodOrder(
      checkoutConfig.paymentMethodOrder
    );
    this.order = order;
    this.excluded = excluded;
  }

  async init() {
    this.containerEl.insertAdjacentHTML(
      'beforeend',
      templateMarkup(this.name, this.order, this.texts)
    );
    this.rootEl = this.containerEl.querySelector<HTMLElement>(
      ':scope > .ff-tpl:last-child'
    );
    this.rootEl.classList.add(`ff-tpl--${this.theme.mode}`);
    Object.entries(themeCssVariables(this.theme)).forEach(([k, v]) =>
      this.rootEl.style.setProperty(k, v)
    );

    const cardFormEl =
      this.rootEl.querySelector<HTMLElement>('.ff-tpl-card-form');
    this.cardInstance = new CardSkin(
      cardFormEl,
      this.checkoutConfig,
      this.cardSessionFieldConfig
    );
    await this.cardInstance.init();
    const button =
      this.rootEl.querySelector<HTMLButtonElement>('.ff-tpl-submit');
    if (!button) {
      throw new Error('Submit button is missing in the checkout template');
    }
    this.cardInputElements = {
      ...this.cardInstance.getCardInputElements(),
      button,
    };
    scopeIds(this.rootEl);
    this.wireInteractions();
  }

  private on<K extends keyof HTMLElementEventMap>(
    el: HTMLElement | null,
    type: K,
    handler: (e: HTMLElementEventMap[K]) => void
  ) {
    if (!el) return;
    el.addEventListener(type, handler);
    this.cleanups.push(() => el.removeEventListener(type, handler));
  }

  private wireInteractions() {
    if (this.name === 'wallet-first') {
      const toggle = this.rootEl.querySelector<HTMLButtonElement>(
        '.ff-tpl-card-toggle'
      );
      this.on(toggle, 'click', () =>
        this.setCardExpanded(toggle.getAttribute('aria-expanded') !== 'true')
      );
    }
    if (this.name === 'tiles') {
      const tiles = Array.from(
        this.rootEl.querySelectorAll<HTMLButtonElement>('.ff-tpl-tile')
      );
      tiles.forEach(tile => {
        this.on(tile, 'click', () =>
          this.selectMethod(tile.dataset.method as PaymentMethod)
        );
        this.on(tile, 'keydown', e => this.onTileKeydown(e, tile));
      });
    }
  }

  private onTileKeydown(e: KeyboardEvent, tile: HTMLButtonElement) {
    const visible = this.visibleMethods();
    const idx = visible.indexOf(tile.dataset.method as PaymentMethod);
    if (idx === -1) return;
    let next: PaymentMethod;
    if (e.key === 'ArrowRight') {
      next = visible[(idx + 1) % visible.length];
    } else if (e.key === 'ArrowLeft') {
      next = visible[(idx - 1 + visible.length) % visible.length];
    } else if (e.key === 'Home') {
      next = visible[0];
    } else if (e.key === 'End') {
      next = visible[visible.length - 1];
    } else {
      return;
    }
    this.selectMethod(next);
    this.rootEl
      .querySelector<HTMLButtonElement>(`.ff-tpl-tile--${methodKey(next)}`)
      ?.focus();
    e.preventDefault();
  }

  private visibleMethods() {
    return this.order.filter(
      m =>
        this.availableMethods.includes(m) &&
        !this.excluded.has(m) &&
        !this.failedMethods.has(m)
    );
  }

  private setCardExpanded(expanded: boolean) {
    const toggle = this.rootEl.querySelector<HTMLButtonElement>(
      '.ff-tpl-card-toggle'
    );
    const panel = this.rootEl.querySelector<HTMLElement>('.ff-tpl-card-panel');
    toggle?.setAttribute('aria-expanded', String(expanded));
    panel?.classList.toggle('is-collapsed', !expanded);
    // Collapsed content stays rendered for Primer but must not be reachable by keyboard or screen readers.
    panel?.toggleAttribute('inert', !expanded);
  }

  /** Tiles only: show one method's panel, keep the others rendered but collapsed. */
  selectMethod(method: PaymentMethod) {
    if (this.name !== 'tiles' || !this.visibleMethods().includes(method)) {
      return;
    }
    this.selectedMethod = method;
    this.rootEl
      .querySelectorAll<HTMLButtonElement>('.ff-tpl-tile')
      .forEach(tile => {
        const active = tile.dataset.method === method;
        tile.setAttribute('aria-selected', String(active));
        tile.tabIndex = active ? 0 : -1;
      });
    this.rootEl
      .querySelectorAll<HTMLElement>('.ff-tpl-panel')
      .forEach(panel => {
        const active = panel.dataset.method === method;
        panel.classList.toggle('is-active', active);
        panel.setAttribute('aria-hidden', String(!active));
        panel.toggleAttribute('inert', !active);
      });
  }

  renderCardForm(): void {
    // Card form is part of the template markup.
  }

  getCardInputElements(): CardInputElementsWithButton {
    return this.cardInputElements;
  }

  private getPaymentButtonElements(): PaymentButtonElements {
    const button = (method: PaymentMethod) =>
      this.methodEl(method)?.querySelector<HTMLElement>(
        '.ff-tpl-wallet-button'
      );
    return {
      paypal: button(PaymentMethod.PAYPAL),
      googlePay: button(PaymentMethod.GOOGLE_PAY),
      applePay: button(PaymentMethod.APPLE_PAY),
      ideal: button(PaymentMethod.ADYEN_IDEAL),
    };
  }

  getCheckoutOptions(): ReturnType<Skin['getCheckoutOptions']> {
    const wallets = themeWalletOptions(this.theme);
    return {
      ...this.cardInstance.getCheckoutOptions(),
      cardElements: this.getCardInputElements(),
      paymentButtonElements: this.getPaymentButtonElements(),
      // checkout.ts merges the client's applePay on top of this one.
      applePay: merge(
        DEFAULT_BUTTONS_OPTIONS[PaymentMethod.APPLE_PAY],
        wallets.applePay
      ),
      // paypal/googlePay from the skin win over the client config in checkout.ts, so merge it here.
      paypal: merge(
        DEFAULT_BUTTONS_OPTIONS[PaymentMethod.PAYPAL],
        wallets.paypal,
        this.checkoutConfig.paypal || {}
      ),
      googlePay: merge(
        DEFAULT_BUTTONS_OPTIONS[PaymentMethod.GOOGLE_PAY],
        wallets.googlePay,
        this.checkoutConfig.googlePay || {}
      ),
      cardInputStyle: themeCardInputStyle(this.theme),
      primerCheckoutTokens: themePrimerCheckoutTokens(this.theme),
    };
  }

  private methodEl(method: PaymentMethod) {
    return this.rootEl?.querySelector<HTMLElement>(
      `.ff-tpl-method--${methodKey(method)}`
    );
  }

  onLoaderChange = (isLoading: boolean) => {
    this.rootEl?.classList.toggle('is-loading', isLoading);
    this.rootEl?.setAttribute('aria-busy', String(isLoading));
  };

  onError = (error?: Error, paymentMethod?: PaymentMethod) => {
    if (!this.rootEl) return;
    if (!error) {
      this.rootEl
        .querySelectorAll('.ff-tpl-errors')
        .forEach(el => (el.textContent = ''));
      return;
    }
    if (!paymentMethod) return;
    const target =
      this.methodEl(paymentMethod)?.querySelector('.ff-tpl-errors');
    if (target) {
      target.textContent = error.message || '';
    }
  };

  onStatusChange = (state: CheckoutState, oldState: CheckoutState) => {
    if (state !== 'initializing' && oldState === 'initializing') {
      this.onLoaderChange(false);
    }
    if (state === 'updating') {
      this.onLoaderChange(true);
      // The new price's amount is unknown until a tax recalculation reports it; never show a stale one.
      this.onAmountChange(null);
    }
    if (state === 'ready' && oldState === 'updating') {
      this.onLoaderChange(false);
    }
  };

  onSuccess = () => {
    if (!this.rootEl) return;
    this.rootEl.classList.remove('is-loading');
    this.rootEl.removeAttribute('aria-busy');
    this.rootEl.classList.add('is-success');
    this.rootEl.innerHTML = successMarkup(this.texts);
  };

  onDestroy = () => {
    this.cleanups.forEach(fn => fn());
    this.cleanups = [];
    this.rootEl?.remove();
    this.rootEl = null;
  };

  onInputError = (event: { name: keyof CardInputSelectors; error: string }) => {
    this.cardInstance?.onInputError(event);
  };

  onMethodRender = (paymentMethod: PaymentMethod) => {
    if (paymentMethod === PaymentMethod.PAYMENT_CARD) {
      this.cardInstance.onMethodRender();
    }
    if (this.excluded.has(paymentMethod)) return;
    if (this.failedMethods.has(paymentMethod)) return;
    this.methodEl(paymentMethod)?.classList.add('is-visible');
    this.rootEl
      ?.querySelector(`.ff-tpl-tile--${methodKey(paymentMethod)}`)
      ?.classList.add('is-visible');
  };

  onMethodsAvailable = (methods: PaymentMethod[]) => {
    if (!this.rootEl) return;
    this.availableMethods = methods;
    if (methods.length && !this.visibleMethods().length) {
      // The client's paymentMethodOrder left out every available method: show them rather than nothing.
      // eslint-disable-next-line no-console
      console.warn(
        'paymentMethodOrder excludes every available payment method; showing the available ones'
      );
      this.excluded = new Set();
    }
    this.applyLayout();
    methods.forEach(this.onMethodRender);
  };

  /** A method Primer failed to render leaves the layout as if it was never available. */
  onMethodRenderError = (paymentMethod: PaymentMethod) => {
    if (!this.rootEl) return;
    this.failedMethods.add(paymentMethod);
    this.methodEl(paymentMethod)?.classList.remove('is-visible');
    this.rootEl
      .querySelector(`.ff-tpl-tile--${methodKey(paymentMethod)}`)
      ?.classList.remove('is-visible');
    this.applyLayout();
  };

  private applyLayout() {
    const visible = this.visibleMethods();
    const hasWallets = visible.some(m => m !== PaymentMethod.PAYMENT_CARD);
    const hasCard = visible.includes(PaymentMethod.PAYMENT_CARD);
    this.rootEl.classList.toggle('has-wallets', hasWallets);
    this.rootEl.classList.toggle('has-card', hasCard);
    if (this.name === 'wallet-first' && !hasWallets) {
      // Nothing to put first: show the card form right away.
      this.setCardExpanded(true);
    }
    if (this.name === 'tiles' && visible.length) {
      const keepSelected =
        this.selectedMethod && visible.includes(this.selectedMethod);
      this.selectMethod(keepSelected ? this.selectedMethod : visible[0]);
    }
  }

  /** With theme.showAmount the pay button reads "Pay $9.99" while the amount due today is known and above zero. */
  onAmountChange = (amount: { value: number; currency: string } | null) => {
    this.lastAmount = amount;
    const label = this.rootEl?.querySelector('.ff-tpl-submit span');
    if (!label) return;
    const text =
      this.showAmount && amount && amount.value > 0
        ? formatAmount(amount, this.checkoutConfig.locale)
        : null;
    label.textContent = text
      ? fillText(this.texts.payAmount, { amount: text })
      : this.texts.submit;
  };

  onTextsChange = (texts: CheckoutTexts) => {
    this.texts = texts;
    this.onAmountChange(this.lastAmount);
  };

  onStartPurchase = (paymentMethod: PaymentMethod) => {
    this.currentPurchaseMethod = paymentMethod;
  };

  onPurchaseFailure = (error: Error) => {
    if (this.currentPurchaseMethod) {
      this.onError(error, this.currentPurchaseMethod);
    }
    this.currentPurchaseMethod = null;
  };

  onPurchaseCompleted = () => {
    this.currentPurchaseMethod = null;
  };

  /** For tests and debugging. */
  get selected() {
    return this.selectedMethod;
  }
}

const createTemplateSkin: SkinFactory = async (
  checkoutConfig: CheckoutConfig,
  cardSessionFieldConfig?: CardSessionFieldConfig
): Promise<Skin> => {
  const skin = new TemplateSkin(checkoutConfig, cardSessionFieldConfig);
  await skin.init();
  return skin;
};

export default createTemplateSkin;
