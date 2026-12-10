import template from './template.html';
import './styles.css';
import type { Skin } from '../types';
import type { CardSessionFieldConfig } from '../types';
import { fillText, resolveTexts } from '../../texts';
import {
  CardInputSelectors,
  CheckoutTexts,
  CheckoutConfig,
  CardInputElements,
  PaymentMethod,
} from '../../types';

class CardSkin implements Skin {
  private containerEl: HTMLElement;
  private cardInputElements: CardInputElements;
  currentPurchaseMethod: PaymentMethod;
  checkoutConfig: CheckoutConfig;
  cardSessionFieldConfig?: CardSessionFieldConfig;
  private texts: CheckoutTexts;
  private regionNames?: Intl.DisplayNames | null;

  constructor(
    containerEl: HTMLElement,
    checkoutConfig: CheckoutConfig,
    cardSessionFieldConfig?: CardSessionFieldConfig
  ) {
    if (!containerEl) {
      throw new Error('Container element not found');
    }

    this.containerEl = containerEl;
    this.checkoutConfig = checkoutConfig;
    this.cardSessionFieldConfig = cardSessionFieldConfig;
    this.containerEl.style.display = 'none';
    this.texts = resolveTexts(checkoutConfig.texts);
  }

  private get countryNames(): Intl.DisplayNames | null {
    if (this.regionNames === undefined) {
      this.regionNames = null;
      const locale = this.checkoutConfig.locale;
      if (locale) {
        try {
          this.regionNames = new Intl.DisplayNames([locale], {
            type: 'region',
          });
        } catch {
          this.regionNames = null;
        }
      }
    }
    return this.regionNames;
  }

  private countryName(code: string, fallback: string): string {
    try {
      return this.countryNames?.of(code) || fallback;
    } catch {
      return fallback;
    }
  }

  private applyTexts() {
    const labels: Record<string, keyof CheckoutTexts> = {
      cardNumberInput: 'cardNumber',
      expiryInput: 'expiry',
      cvvInput: 'cvv',
      cardHolderInput: 'cardholderName',
      emailAddressInput: 'email',
      countrySelectorInput: 'country',
      postalCodeInput: 'postalCode',
    };
    Object.entries(labels).forEach(([id, key]) => {
      const label = this.containerEl.querySelector(`label[for="${id}"]`);
      if (label) {
        label.textContent = this.texts[key];
      }
    });
    const placeholders: Record<string, keyof CheckoutTexts> = {
      cardHolderInput: 'cardholderNamePlaceholder',
      emailAddressInput: 'emailPlaceholder',
      postalCodeInput: 'postalCodePlaceholder',
    };
    Object.entries(placeholders).forEach(([id, key]) => {
      this.field<HTMLInputElement>(id)?.setAttribute(
        'placeholder',
        this.texts[key]
      );
    });
  }

  // A template checkout renames ids to keep them unique on the page and keeps the original in
  // data-ff-id (skins/templates/scope-ids.ts); the classic skin keeps its ids as they are.
  private field<T extends HTMLElement = HTMLElement>(id: string): T | null {
    return this.containerEl.querySelector<T>(`#${id}, [data-ff-id="${id}"]`);
  }

  private normalizeCountryCode(
    countryCode?: string | null
  ): string | undefined {
    const normalized = countryCode?.trim().toUpperCase();
    return normalized || undefined;
  }

  private getSelectedCountryCode(): string | undefined {
    const selector = this.field<HTMLSelectElement>('countrySelectorInput');

    return (
      this.normalizeCountryCode(selector?.value) ||
      this.normalizeCountryCode(
        this.cardSessionFieldConfig?.detectedCountryCode
      )
    );
  }

  private getCountryFieldOverride(countryCode = this.getSelectedCountryCode()) {
    if (!countryCode) {
      return undefined;
    }

    return this.cardSessionFieldConfig?.countryFieldOverrides?.[countryCode];
  }

  private isCountrySelectorVisible(): boolean {
    return !!this.cardSessionFieldConfig?.showCountrySelector;
  }

  private isCardholderNameVisible(): boolean {
    return !!this.checkoutConfig.card?.cardholderName?.required;
  }

  private isPostalCodeVisible(
    countryCode = this.getSelectedCountryCode()
  ): boolean {
    const defaultVisible = !!this.cardSessionFieldConfig?.showPostalCode;
    const overrideValue =
      this.getCountryFieldOverride(countryCode)?.show_postal_code;

    if (overrideValue === null || overrideValue === undefined) {
      return defaultVisible;
    }

    return overrideValue;
  }

  private setFieldVisibility(inputId: string, isVisible: boolean) {
    const field = this.field(inputId);
    if (field?.parentElement) {
      field.parentElement.style.display = isVisible ? '' : 'none';
    }
  }

  private setContainerVisibility(containerId: string, isVisible: boolean) {
    const container = this.field(containerId);
    if (container) {
      container.style.display = isVisible ? '' : 'none';
    }
  }

  private populateCountrySelector(selectEl: HTMLSelectElement) {
    const validCountries = this.cardSessionFieldConfig?.validCountries || [];
    const selectedCountryCode = this.getSelectedCountryCode();

    selectEl.innerHTML = '';
    selectEl.disabled = false;

    if (!validCountries.length) {
      const fallbackOption = document.createElement('option');
      fallbackOption.value = selectedCountryCode || '';
      fallbackOption.textContent = selectedCountryCode
        ? fillText(this.texts.detectedCountry, {
            country: selectedCountryCode,
          })
        : this.texts.countryUnavailable;
      selectEl.appendChild(fallbackOption);
      selectEl.disabled = true;
      return;
    }

    const placeholderOption = document.createElement('option');
    placeholderOption.value = '';
    placeholderOption.textContent = this.texts.selectCountry;
    selectEl.appendChild(placeholderOption);

    validCountries.forEach(country => {
      const option = document.createElement('option');
      option.value = country.code;
      option.textContent = this.countryName(country.code, country.name);
      selectEl.appendChild(option);
    });

    if (selectedCountryCode) {
      selectEl.value = selectedCountryCode;
    }
  }

  private updateDynamicFieldVisibility(
    countryCode = this.getSelectedCountryCode()
  ) {
    this.setFieldVisibility('cardHolderInput', this.isCardholderNameVisible());
    this.setFieldVisibility(
      'postalCodeInput',
      this.isPostalCodeVisible(countryCode)
    );

    const postalCodeInput = this.field<HTMLInputElement>('postalCodeInput');
    if (!this.isPostalCodeVisible(countryCode) && postalCodeInput) {
      postalCodeInput.value = '';
    }
  }

  wireCardInputs() {
    const cardNumber = this.field<HTMLElement>('cardNumberInput');
    const expiryDate = this.field<HTMLElement>('expiryInput');
    const cvv = this.field<HTMLElement>('cvvInput');
    const cardholderName = this.field<HTMLInputElement>('cardHolderInput');
    const hasEmailInput = !!this.checkoutConfig?.card?.emailAddress?.visible;
    let emailAddress: HTMLInputElement | undefined = undefined;
    if (hasEmailInput) {
      emailAddress = this.field<HTMLInputElement>('emailAddressInput');
      if (emailAddress) {
        emailAddress.value = this.checkoutConfig.customer.email || '';
      }
    } else {
      this.field<HTMLInputElement>(
        'emailAddressInput'
      ).parentElement.style.display = 'none';
    }
    const countrySelector = this.field<HTMLSelectElement>(
      'countrySelectorInput'
    );
    const postalCode = this.field<HTMLInputElement>('postalCodeInput');

    if (countrySelector) {
      this.populateCountrySelector(countrySelector);
      countrySelector.addEventListener('change', () => {
        this.updateDynamicFieldVisibility(
          this.normalizeCountryCode(countrySelector.value)
        );
      });
    }

    this.setContainerVisibility(
      'countrySelectorField',
      this.isCountrySelectorVisible()
    );
    this.updateDynamicFieldVisibility();

    if (
      !cardNumber ||
      !expiryDate ||
      !cvv ||
      !cardholderName ||
      (hasEmailInput && !emailAddress) ||
      !countrySelector ||
      !postalCode
    ) {
      throw new Error(
        'One or more card input elements are missing in the default skin'
      );
    }

    this.cardInputElements = {
      cardNumber,
      expiryDate,
      cvv,
      cardholderName,
      emailAddress,
      countrySelector,
      postalCode,
    };
  }

  async init() {
    this.containerEl.insertAdjacentHTML('afterbegin', template);
    this.applyTexts();
    this.wireCardInputs();
  }

  renderCardForm(): void {
    // Card form is part of the base template; no-op for default skin.
  }

  getCardInputElements(): CardInputElements {
    return this.cardInputElements;
  }

  getCheckoutOptions(): ReturnType<Skin['getCheckoutOptions']> {
    return {
      cardElements: this.getCardInputElements(),
    };
  }

  onInputError = (event: { name: keyof CardInputSelectors; error: string }) => {
    const { name, error } = event;
    const cardInputElements: CardInputElements = this.getCardInputElements();
    const elementsMap = {
      cardNumber: cardInputElements.cardNumber.parentElement,
      expiryDate: cardInputElements.expiryDate.parentElement,
      cvv: cardInputElements.cvv.parentElement,
      cardholderName: cardInputElements.cardholderName?.parentElement,
      emailAddress: cardInputElements.emailAddress?.parentElement,
      postalCode: cardInputElements.postalCode?.parentElement,
    };
    const errorContainer = elementsMap[name]?.querySelector('.errorContainer');
    if (errorContainer) {
      errorContainer.textContent = error || '';
    }
    if (
      name === 'cardholderName' ||
      name === 'emailAddress' ||
      name === 'postalCode'
    ) {
      const field =
        name === 'cardholderName'
          ? cardInputElements.cardholderName
          : name === 'emailAddress'
            ? cardInputElements.emailAddress
            : cardInputElements.postalCode;
      if (error) {
        field?.classList?.add('error');
      } else {
        field?.classList?.remove('error');
      }
    }
  };
  onMethodRender = () => {
    this.containerEl.style.display = 'block';
  };
  onDestroy = () => {
    if (this.containerEl.innerHTML) {
      this.containerEl.innerHTML = '';
    }
  };
}

export default CardSkin;
