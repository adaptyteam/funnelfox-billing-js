import type {
  CardInputSelectors,
  CheckoutOptions,
  CheckoutState,
  PaymentButtonElements,
  CheckoutConfig,
  PaymentMethod,
  CardInputElements,
  CardInputElementsWithButton,
  CountryFieldOverride,
  CountryOption,
  CheckoutStyle,
  CheckoutTexts,
} from '../types';

export interface CardSessionFieldConfig {
  showCountrySelector?: boolean;
  showPostalCode?: boolean;
  detectedCountryCode?: string;
  validCountries?: CountryOption[];
  countryFieldOverrides?: Record<string, CountryFieldOverride>;
}

export interface Skin {
  init(): Promise<void>;

  /**
   * Render or initialize the card form section within the container.
   * Implementations may be a no-op if the form is part of the base template.
   */
  renderCardForm(): void;

  getCheckoutOptions(): {
    cardElements?: CardInputElements | CardInputElementsWithButton;
    paymentButtonElements?: PaymentButtonElements;
    card?: CheckoutOptions['card'];
    applePay?: CheckoutOptions['applePay'];
    paypal?: CheckoutOptions['paypal'];
    googlePay?: CheckoutOptions['googlePay'];
    /** Style for Primer hosted card inputs; omitted by the classic skin. */
    cardInputStyle?: CheckoutStyle;
    /** Primer Checkout CSS tokens for the secure card inputs; omitted by the classic skin. */
    primerCheckoutTokens?: Record<string, string>;
  };

  /**
   * Get the DOM nodes corresponding to the card input selectors, for wiring
   * validation, error containers etc.
   */
  getCardInputElements(): CardInputElements;

  onLoaderChange?(isLoading: boolean): void;

  onError?(error?: Error, paymentMethod?: PaymentMethod): void;

  onMethodRender?(paymentMethod: PaymentMethod): void;

  onMethodRenderError?(paymentMethod: PaymentMethod): void;

  onStatusChange?(state: CheckoutState, oldState: CheckoutState): void;

  onSuccess?(): void;

  onDestroy?(): void;

  onInputError?(event: { name: keyof CardInputSelectors; error: string }): void;

  onStartPurchase?(paymentMethod: PaymentMethod): void;

  onPurchaseFailure?(error: Error): void;

  onPurchaseCompleted?(): void;

  onMethodsAvailable?(methods: PaymentMethod[]): void;

  /** Amount due today in minor units, or null while unknown (e.g. during a price update). */
  onAmountChange?(amount: { value: number; currency: string } | null): void;

  /** New texts from `checkout.setTexts`, already merged over the current ones. */
  onTextsChange?(texts: CheckoutTexts): void;
}

export type SkinFactory = (
  checkoutConfig: CheckoutConfig,
  cardSessionFieldConfig?: CardSessionFieldConfig
) => Promise<Skin>;
