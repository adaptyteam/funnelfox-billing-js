/**
 * @fileoverview Primer SDK integration wrapper
 */

import { DEFAULT_TEXTS } from './texts';
import type {
  Primer,
  HeadlessUniversalCheckoutOptions,
  OnResumeSuccess,
  OnTokenizeSuccess,
  OnTokenizeSuccessHandler,
  PaymentMethodInfo,
  PaymentMethodToken,
  IHeadlessPaymentMethodButton,
  IRedirectPaymentMethodManager,
  PrimerHeadlessCheckout,
  EventTypes,
  InputMetadata,
} from '@primer-io/checkout-web';
import { PaymentMethodUnavailableError, PrimerError } from './errors';
import { loadPrimerSDK } from './utils/primer-loader';
import { HeadlessManager } from './utils/headless-manager';
import { ALLOWED_PAYMENT_METHODS, inputStyle } from './constants';
import { isValidEmail } from './utils/validation';
import { methodsToRender, renderEachMethod } from './utils/render-methods';
import {
  CardInputSelectors,
  CheckoutOptions,
  PaymentMethodInterface,
  PrimerWrapperInterface,
  CheckoutRenderOptions,
  CardInputElementsWithButton,
} from './types';
import { PaymentMethod } from './enums';
import { generateId, getVisibleHostedInputError } from './utils/helpers';
import {
  renderRedirectMethodButton,
  replaceRedirectMethodLogo,
} from './utils/redirect-method-button';
import {
  isNativeOnlyApplePayButtonType,
  overlayNativeApplePayButton,
} from './utils/apple-pay-native-button';

declare global {
  interface Window {
    Primer?: typeof Primer;
  }
}
class PrimerWrapper implements PrimerWrapperInterface {
  isInitialized: boolean = false;
  private destroyCallbacks: (() => void)[] = [];
  private disposed = false;
  private readonly owner = generateId('legacy_');
  private disabled = false;

  private ensureLive() {
    if (this.disposed) throw new PrimerError('Checkout has been destroyed');
  }
  private currentHeadless: Promise<PrimerHeadlessCheckout> | null = null;
  private applePayOptions?: CheckoutOptions['applePay'];
  private availableMethods: PaymentMethod[] = [];
  private paymentMethodsInterfaces?: PaymentMethodInterface[] = [];
  private readonly headlessManager = new HeadlessManager();

  constructor(private readonly excludedMethods: PaymentMethod[] = []) {}

  excludes(method: PaymentMethod): boolean {
    return this.excludedMethods.includes(method);
  }

  isPrimerAvailable(): boolean {
    return (
      typeof window !== 'undefined' &&
      window.Primer &&
      typeof window.Primer?.createHeadless === 'function'
    );
  }

  /**
   * Loads Primer SDK unless it is ready; a script on the page may still lack its stylesheet, which the loader knows
   * @param version - Optional version to load (uses default if not specified)
   */
  async ensurePrimerLoaded(version?: string): Promise<void> {
    try {
      await loadPrimerSDK(version);
    } catch (error) {
      throw new PrimerError('Failed to load Primer SDK', error);
    }
  }

  ensurePrimerAvailable() {
    if (!this.isPrimerAvailable()) {
      throw new PrimerError(
        'Primer SDK not found. Please include the Primer SDK script before initializing FunnefoxSDK.'
      );
    }
  }

  private async createHeadlessCheckout(
    clientToken: string,
    options: Omit<Partial<HeadlessUniversalCheckoutOptions>, 'applePay'> & {
      applePay?: CheckoutOptions['applePay'];
      onTokenizeSuccess: OnTokenizeSuccess;
      onResumeSuccess: OnResumeSuccess;
    },
    method?: PaymentMethod
  ) {
    await this.ensurePrimerLoaded();
    this.ensureLive();
    this.applePayOptions = options.applePay;
    this.currentHeadless = this.headlessManager.getOrCreate(
      clientToken,
      options,
      method,
      this.owner
    );

    return this.currentHeadless;
  }

  disableButtons(disabled: boolean) {
    this.disabled = disabled;
    if (!this.paymentMethodsInterfaces) return;
    for (const paymentMethodInterface of this.paymentMethodsInterfaces) {
      if (this.disposed || this.disabled !== disabled) break;
      paymentMethodInterface.setDisabled(disabled);
    }
  }

  async renderButton(
    allowedPaymentMethod:
      | PaymentMethod.GOOGLE_PAY
      | PaymentMethod.APPLE_PAY
      | PaymentMethod.PAYPAL,
    {
      htmlNode,
      onMethodRenderError,
      onMethodRender,
    }: {
      htmlNode: HTMLElement;
      onMethodRenderError: (method: PaymentMethod) => void;
      onMethodRender: (method: PaymentMethod) => void;
    }
  ): Promise<PaymentMethodInterface> {
    let button: IHeadlessPaymentMethodButton;
    // Ensure Primer SDK is loaded
    await this.ensurePrimerLoaded();
    if (!this.currentHeadless) {
      throw new PrimerError('Headless checkout not found');
    }
    try {
      const headless = await this.currentHeadless;
      this.ensureLive();
      const pmManager =
        await headless.createPaymentMethodManager(allowedPaymentMethod);
      this.ensureLive();
      if (!pmManager) {
        throw new Error('Payment method manager is not available');
      }
      /* hack for FFB-169 & FFB-242
       * Primer SDK does not allow to set the height of the googlepay and applepay buttons, so we need to use a hack to set the height of the button.
       */
      const wrapper = document.createElement('div');
      wrapper.className = generateId('funnefox-primer-button-wrapper');
      const styleEl = document.createElement('style');
      document.head.appendChild(styleEl);
      const sheet = styleEl.sheet;
      if (sheet) {
        sheet.insertRule(`
          .${wrapper.className} {
            width: 100% !important;
          }
        `);
        sheet.insertRule(`
          .${wrapper.className} button {
            height: 54px !important;
            border-radius: 28px !important;
          }
        `);
      }
      htmlNode.appendChild(wrapper);
      /* end hack */

      /* PRD-1426: WebKit cannot render newer Apple Pay button types (e.g.
       * 'continue') through the CSS approach Primer v2 uses. For those types
       * we overlay Apple's official <apple-pay-button> element on top of the
       * visually hidden Primer button and forward clicks, keeping Primer's
       * payment flow untouched. The Primer button is hidden BEFORE it renders
       * to avoid a flash of the plain button; if the Apple SDK fails to load,
       * the rule is removed and Primer's own button stays visible (graceful
       * fallback to 'plain'). */
      const applePayConfig = this.applePayOptions;
      const nativeButtonType =
        allowedPaymentMethod === PaymentMethod.APPLE_PAY &&
        applePayConfig?.buttonType &&
        isNativeOnlyApplePayButtonType(applePayConfig.buttonType)
          ? applePayConfig.buttonType
          : null;
      let hideRuleIndex: number | null = null;
      if (nativeButtonType && sheet) {
        hideRuleIndex = sheet.insertRule(`
          .${wrapper.className} > button {
            opacity: 0 !important;
          }
        `);
      }

      button = pmManager.createButton();
      let nativeOverlay: HTMLElement | null = null;
      const destroy = () => {
        const index = this.destroyCallbacks.indexOf(destroy);
        if (index < 0) return;
        this.destroyCallbacks.splice(index, 1);
        styleEl.remove();
        wrapper.remove();
        nativeOverlay?.remove();
        button.clean();
      };
      this.destroyCallbacks.push(destroy);
      await button.render(wrapper, {});
      this.ensureLive();
      if (nativeButtonType) {
        nativeOverlay = await overlayNativeApplePayButton(wrapper, {
          buttonType: nativeButtonType,
          buttonStyle: applePayConfig?.buttonStyle,
        });
        this.ensureLive();
        if (!nativeOverlay && sheet && hideRuleIndex !== null) {
          sheet.deleteRule(hideRuleIndex);
        }
      }

      onMethodRender(allowedPaymentMethod);
      return {
        setDisabled: (disabled: boolean) => {
          button.setDisabled(disabled);
          if (nativeOverlay) {
            nativeOverlay.style.pointerEvents = disabled ? 'none' : '';
            nativeOverlay.style.opacity = disabled ? '0.5' : '';
          }
        },
        destroy,
      };
    } catch (error: unknown) {
      onMethodRenderError(allowedPaymentMethod);
      throw new PrimerError(
        `Failed to initialize Primer checkout method ${allowedPaymentMethod}`,
        error
      );
    }
  }

  /**
   * iDEAL and other redirect methods have no Primer button: the manager only starts the flow, which
   * tokenizes and then opens the bank's page through the usual continueWithNewClientToken / resume path.
   */
  async renderRedirectButton(
    method: PaymentMethod.ADYEN_IDEAL,
    {
      htmlNode,
      onMethodRenderError,
      onMethodRender,
      onPaymentStartError,
      text,
    }: {
      htmlNode: HTMLElement;
      onMethodRenderError: (method: PaymentMethod) => void;
      onMethodRender: (method: PaymentMethod) => void;
      onPaymentStartError?: (method: PaymentMethod, error: unknown) => void;
      text: string;
    }
  ): Promise<PaymentMethodInterface> {
    await this.ensurePrimerLoaded();
    if (!this.currentHeadless) {
      throw new PrimerError('Headless checkout not found');
    }
    try {
      const headless = await this.currentHeadless;
      this.ensureLive();
      const pmManager = (await headless.createPaymentMethodManager(
        method
      )) as IRedirectPaymentMethodManager | null;
      this.ensureLive();
      if (!pmManager) {
        throw new PaymentMethodUnavailableError(method);
      }
      const button = renderRedirectMethodButton(htmlNode, method, text);
      headless
        .getAssetsManager()
        .getPaymentMethodAsset(method)
        .then(asset => {
          if (asset?.iconUrl.colored) {
            replaceRedirectMethodLogo(button, asset.iconUrl.colored);
          }
        })
        .catch(() => {});
      const onClick = () => {
        if (button.disabled) {
          return;
        }
        pmManager.start().catch(error => {
          if (onPaymentStartError) {
            onPaymentStartError(method, error);
            return;
          }
          // eslint-disable-next-line no-console
          console.error(`Failed to start ${method}`, error);
        });
      };
      button.addEventListener('click', onClick);
      const destroy = () => {
        const index = this.destroyCallbacks.indexOf(destroy);
        if (index < 0) return;
        this.destroyCallbacks.splice(index, 1);
        button.removeEventListener('click', onClick);
        button.remove();
      };
      this.destroyCallbacks.push(destroy);
      onMethodRender(method);
      return {
        setDisabled: (disabled: boolean) => {
          button.disabled = disabled;
        },
        destroy,
      };
    } catch (error: unknown) {
      onMethodRenderError(method);
      if (error instanceof PaymentMethodUnavailableError) {
        throw error;
      }
      throw new PrimerError(
        `Failed to initialize Primer checkout method ${method}`,
        error
      );
    }
  }

  async initMethod(
    method: PaymentMethod,
    htmlNode: HTMLElement,
    options: CheckoutRenderOptions
  ): Promise<PaymentMethodInterface> {
    try {
      if (method === PaymentMethod.PAYMENT_CARD) {
        if (
          !options.cardElements ||
          !options.onSubmit ||
          !options.onInputChange
        ) {
          throw new PrimerError(
            'Card elements, onSubmit, and onInputChange are required for PAYMENT_CARD method'
          );
        }

        const cardInterface = await this.renderCardCheckoutWithElements(
          options.cardElements as CardInputElementsWithButton,
          {
            onSubmit: options.onSubmit,
            onInputChange: options.onInputChange,
            onMethodRenderError: options.onMethodRenderError,
            onMethodRender: options.onMethodRender,
            onCardInputValueChange: options.onCardInputValueChange,
            isCardholderNameRequired: options.isCardholderNameRequired,
            isPostalCodeRequired: options.isPostalCodeRequired,
            cardInputStyle: options.cardInputStyle,
            texts: options.texts,
          }
        );
        this.ensureLive();
        this.paymentMethodsInterfaces.push(cardInterface);
        if (this.disabled) cardInterface.setDisabled(true);
        return cardInterface;
      } else {
        const renderOptions = {
          htmlNode,
          onMethodRenderError: options.onMethodRenderError,
          onMethodRender: options.onMethodRender,
        };
        const buttonInterface =
          method === PaymentMethod.ADYEN_IDEAL
            ? await this.renderRedirectButton(method, {
                ...renderOptions,
                onPaymentStartError: options.onPaymentStartError,
                text: (options.texts ?? DEFAULT_TEXTS).payWithIdeal,
              })
            : await this.renderButton(method, renderOptions);
        this.ensureLive();
        this.paymentMethodsInterfaces.push(buttonInterface);
        if (this.disabled) buttonInterface.setDisabled(true);
        return buttonInterface;
      }
    } catch (error: unknown) {
      if (error instanceof PaymentMethodUnavailableError) {
        throw error;
      }
      throw new PrimerError(
        `Failed to initialize Primer checkout method ${method}`,
        error
      );
    }
  }

  private async renderCardCheckoutWithElements(
    elements: CardInputElementsWithButton,
    {
      onSubmit,
      onInputChange,
      onCardInputValueChange,
      isCardholderNameRequired,
      isPostalCodeRequired,
      onMethodRenderError,
      onMethodRender,
      cardInputStyle,
      texts = DEFAULT_TEXTS,
    }: CheckoutRenderOptions
  ): Promise<PaymentMethodInterface> {
    try {
      if (!this.currentHeadless) {
        throw new PrimerError('Headless checkout not found');
      }
      const headless = await this.currentHeadless;
      this.ensureLive();
      const pmManager =
        await headless.createPaymentMethodManager('PAYMENT_CARD');
      this.ensureLive();
      if (!pmManager) {
        throw new Error('Payment method manager is not available');
      }
      const hasEmail = !!elements.emailAddress;

      const { cardNumberInput, expiryInput, cvvInput } =
        pmManager.createHostedInputs();

      const validateForm = async () => {
        if (!pmManager) return false;

        const { valid, validationErrors } = await pmManager.validate();
        if (this.disposed) return false;
        const cardHolderError = isCardholderNameRequired?.()
          ? validationErrors.find(v => v.name === 'cardholderName')?.message
          : null;
        dispatchError('cardholderName', cardHolderError);
        let emailError: string | null = null;
        if (hasEmail) {
          const emailAddress = elements.emailAddress?.value?.trim();
          emailError = !isValidEmail(emailAddress) ? texts.emailInvalid : null;
          dispatchError('emailAddress', emailError);
        }
        const postalCodeError = getPostalCodeError();
        dispatchError('postalCode', postalCodeError);
        return valid && !emailError && !cardHolderError && !postalCodeError;
      };
      const dispatchError = (
        inputName: keyof CardInputSelectors,
        error: string | null
      ) => {
        onInputChange(inputName, error);
      };
      const getPostalCodeError = () => {
        const postalCode = elements.postalCode?.value?.trim();
        return isPostalCodeRequired?.() && !postalCode
          ? texts.postalCodeRequired
          : null;
      };

      const focusedHostedInputs = new Set<keyof CardInputSelectors>();
      const onHostedInputChange =
        (name: keyof CardInputSelectors) => (event: Event) => {
          const input = event as unknown as InputMetadata;
          const justFocused = input.active && !focusedHostedInputs.has(name);
          if (input.active) {
            focusedHostedInputs.add(name);
          } else {
            focusedHostedInputs.delete(name);
          }
          // Primer sends a change on focus before any keystroke; like Stripe, the error the buyer
          // came back to fix stays visible until they start typing.
          if (justFocused) {
            return;
          }
          dispatchError(name, getVisibleHostedInputError(input));
        };

      const cardHolderOnChange = async (e: Event) => {
        pmManager.setCardholderName((e.target as HTMLInputElement).value);
        dispatchError('cardholderName', null);
      };
      let emailAddressOnChange: ((e: Event) => void) | undefined;
      if (hasEmail) {
        emailAddressOnChange = (e: Event) => {
          const value = (e.target as HTMLInputElement).value;
          const email = value.trim();
          onCardInputValueChange?.('emailAddress', email);
          dispatchError(
            'emailAddress',
            email && !isValidEmail(email) ? texts.emailInvalid : null
          );
        };
        elements.emailAddress.addEventListener('input', emailAddressOnChange);
      }
      const countrySelectorOnChange = (e: Event) => {
        const countryCode = (e.target as HTMLSelectElement).value.trim();
        onCardInputValueChange?.('countryCode', countryCode);
        if (!isPostalCodeRequired?.()) {
          dispatchError('postalCode', null);
        }
      };
      const postalCodeOnChange = (e: Event) => {
        const postalCode = (e.target as HTMLInputElement).value.trim();
        onCardInputValueChange?.('postalCode', postalCode);
        dispatchError('postalCode', getPostalCodeError());
      };

      elements.cardholderName?.addEventListener('input', cardHolderOnChange);
      elements.emailAddress?.addEventListener('input', emailAddressOnChange);
      elements.countrySelector?.addEventListener(
        'change',
        countrySelectorOnChange
      );
      elements.postalCode?.addEventListener('input', postalCodeOnChange);
      cardNumberInput.addEventListener(
        'change' as EventTypes,
        onHostedInputChange('cardNumber')
      );
      expiryInput.addEventListener(
        'change' as EventTypes,
        onHostedInputChange('expiryDate')
      );
      cvvInput.addEventListener(
        'change' as EventTypes,
        onHostedInputChange('cvv')
      );

      let submitGeneration = 0;
      const onSubmitHandler = async () => {
        if (this.disabled || this.disposed) return;
        const isFormValid = await validateForm();
        if (!isFormValid || this.disabled || this.disposed) {
          return;
        }
        // Tokenization can transfer loading to a payment and allow a retry
        // before Primer settles this submit promise.
        const generation = ++submitGeneration;
        try {
          onSubmit(true);
          if (this.disposed) return;
          await pmManager.submit();
        } catch (error: unknown) {
          const primerError = new PrimerError(
            'Failed to submit payment',
            error
          );
          throw primerError;
        } finally {
          if (!this.disposed && generation === submitGeneration)
            onSubmit(false);
        }
      };

      elements.button?.addEventListener('click', onSubmitHandler);

      const renderInputs = () =>
        Promise.all([
          cardNumberInput.render(elements.cardNumber, {
            placeholder: texts.cardNumberPlaceholder,
            ariaLabel: texts.cardNumber,
            style: cardInputStyle || inputStyle,
          }),
          expiryInput.render(elements.expiryDate, {
            placeholder: texts.expiryPlaceholder,
            ariaLabel: texts.expiryAria,
            style: cardInputStyle || inputStyle,
          }),
          cvvInput.render(elements.cvv, {
            placeholder: texts.cvvPlaceholder,
            ariaLabel: texts.cvvAria,
            style: cardInputStyle || inputStyle,
          }),
        ]);
      const onDestroy = () => {
        elements.cardholderName?.removeEventListener(
          'input',
          cardHolderOnChange
        );
        elements.emailAddress?.removeEventListener(
          'input',
          emailAddressOnChange
        );
        elements.countrySelector?.removeEventListener(
          'change',
          countrySelectorOnChange
        );
        elements.postalCode?.removeEventListener('input', postalCodeOnChange);
        elements.button?.removeEventListener('click', onSubmitHandler);
        pmManager.removeHostedInputs();
      };
      this.destroyCallbacks.push(onDestroy);
      await renderInputs();
      this.ensureLive();
      onMethodRender(PaymentMethod.PAYMENT_CARD);
      return {
        setDisabled: (disabled: boolean) => {
          cardNumberInput.setDisabled(disabled);
          expiryInput.setDisabled(disabled);
          cvvInput.setDisabled(disabled);
          if (elements.button) {
            elements.button.disabled = disabled;
          }
          if (elements.cardholderName) {
            elements.cardholderName.disabled = disabled;
          }
          if (elements.emailAddress) {
            elements.emailAddress.disabled = disabled;
          }
          if (elements.countrySelector) {
            elements.countrySelector.disabled = disabled;
          }
          if (elements.postalCode) {
            elements.postalCode.disabled = disabled;
          }
        },
        submit: () => onSubmitHandler(),
        destroy: () => {
          if (!this.destroyCallbacks.includes(onDestroy)) return;
          this.destroyCallbacks = this.destroyCallbacks.filter(
            callback => callback !== onDestroy
          );
          onDestroy();
        },
      };
    } catch (error: unknown) {
      onMethodRenderError(PaymentMethod.PAYMENT_CARD);
      throw new PrimerError(
        'Failed to initialize Primer checkout method PAYMENT_CARD',
        error
      );
    }
  }

  async initializeHeadlessCheckout(
    clientToken: string,
    primerOptions: CheckoutOptions,
    method?: PaymentMethod
  ) {
    await this.createHeadlessCheckout(
      clientToken,
      {
        ...primerOptions,
        onTokenizeSuccess: this.wrapTokenizeHandler(
          primerOptions.onTokenizeSuccess
        ),
        // v2 MANUAL copies these functions once. Its overlay promise delivers
        // one result; look up the action binding when that result arrives.
        onResumeSuccess: this.wrapResumeHandler((data, handler) =>
          primerOptions.onResumeSuccess(data, handler)
        ),
        onResumeError: error => primerOptions.onResumeError?.(error),
        onAvailablePaymentMethodsLoad:
          this.wrapAvailablePaymentMethodsLoadHandler(
            primerOptions.onAvailablePaymentMethodsLoad
          ),
      },
      method
    );
  }

  async renderCheckout(
    clientToken: string,
    checkoutOptions: CheckoutOptions,
    checkoutRenderOptions: CheckoutRenderOptions
  ) {
    const {
      cardElements,
      paymentButtonElements,
      container,
      onSubmit,
      onInputChange,
      onMethodRender,
      onMethodRenderError,
      onPaymentStartError,
      onMethodsAvailable,
      onCardInputValueChange,
      isCardholderNameRequired,
      isPostalCodeRequired,
      cardInputStyle,
      texts,
      paymentMethodOrder,
    } = checkoutRenderOptions;
    await this.initializeHeadlessCheckout(clientToken, checkoutOptions);
    this.ensureLive();
    if (!paymentButtonElements?.ideal) {
      // An integration without an iDEAL container keeps today's methods when Primer starts offering iDEAL.
      this.availableMethods = this.availableMethods.filter(
        method => method !== PaymentMethod.ADYEN_IDEAL
      );
    }
    onMethodsAvailable?.(this.availableMethods);
    await renderEachMethod(
      methodsToRender(this.availableMethods, paymentMethodOrder),
      method => {
        if (method === PaymentMethod.PAYMENT_CARD) {
          // For card, use the main container
          return this.initMethod(method, container, {
            cardElements,
            onSubmit,
            onInputChange,
            onMethodRender,
            onMethodRenderError,
            onCardInputValueChange,
            isCardholderNameRequired,
            isPostalCodeRequired,
            cardInputStyle,
            texts,
          });
        } else {
          const buttonElementsMap = {
            [PaymentMethod.PAYPAL]: paymentButtonElements.paypal,
            [PaymentMethod.GOOGLE_PAY]: paymentButtonElements.googlePay,
            [PaymentMethod.APPLE_PAY]: paymentButtonElements.applePay,
            [PaymentMethod.ADYEN_IDEAL]: paymentButtonElements.ideal,
          };
          // For buttons, use the specific button container element
          const buttonElement = buttonElementsMap[method];
          return this.initMethod(method, buttonElement, {
            onMethodRender,
            onMethodRenderError,
            onPaymentStartError,
            texts,
          });
        }
      }
    );
    this.ensureLive();
    this.isInitialized = true;
  }

  private wrapTokenizeHandler(handler: OnTokenizeSuccess): OnTokenizeSuccess {
    return async (
      paymentMethodTokenData: PaymentMethodToken,
      primerHandler: OnTokenizeSuccessHandler
    ) => {
      try {
        await handler(paymentMethodTokenData, primerHandler);
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error('Error in tokenize handler:', error);
      }
    };
  }

  private wrapResumeHandler(handler: OnResumeSuccess): OnResumeSuccess {
    return async (resumeTokenData, primerHandler) => {
      try {
        await handler(resumeTokenData, primerHandler);
      } catch (error) {
        // eslint-disable-next-line no-console
        console.error('Error in resume handler:', error);
      }
    };
  }

  private wrapAvailablePaymentMethodsLoadHandler(
    onAvailablePaymentMethodsLoad?: (items: PaymentMethod[]) => void
  ) {
    return (items: PaymentMethodInfo[]) => {
      if (this.disposed) return;
      let isApplePayAvailable = false;
      this.availableMethods = ALLOWED_PAYMENT_METHODS.filter(method => {
        return items.some((item: PaymentMethodInfo) => {
          if (item.type === PaymentMethod.APPLE_PAY) {
            isApplePayAvailable = true;
          }
          return item.type === method;
        });
      });
      if (isApplePayAvailable) {
        this.availableMethods = this.availableMethods.filter(
          method => method !== PaymentMethod.GOOGLE_PAY
        );
      }
      this.availableMethods = this.availableMethods.filter(
        method => !this.excludedMethods.includes(method)
      );
      if (this.availableMethods.length === 0) {
        throw new PrimerError('No allowed payment methods found');
      }
      onAvailablePaymentMethodsLoad?.(this.availableMethods);
    };
  }

  async destroy() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.currentHeadless) {
      this.headlessManager.remove(this.currentHeadless);
      this.currentHeadless = null;
    }
    this.paymentMethodsInterfaces = [];
    const cleanup = [...this.destroyCallbacks].map(async destroy => destroy());
    this.destroyCallbacks = [];
    this.isInitialized = false;
    await Promise.allSettled(cleanup);
  }

  createHandlers(handlers: {
    onSuccess?: () => void;
    onError?: (e: Error) => void;
    onActionRequired?: (token: string) => void;
  }) {
    return {
      handleSuccess: () => {
        if (handlers.onSuccess) handlers.onSuccess();
      },
      handleFailure: (message: string) => {
        if (handlers.onError) handlers.onError(new Error(message));
      },
      continueWithNewClientToken: (newClientToken: string) => {
        if (handlers.onActionRequired)
          handlers.onActionRequired(newClientToken);
      },
    };
  }

  getCurrentCheckout() {
    return this.destroyCallbacks;
  }

  isActive(): boolean {
    return this.isInitialized && this.destroyCallbacks.length > 0;
  }

  validateContainer(selector: string) {
    const element = document.querySelector(selector);
    if (!element) {
      throw new PrimerError(`Checkout container not found: ${selector}`);
    }
    const computedStyle = window.getComputedStyle(element as Element);
    if (computedStyle.display === 'none') {
      // eslint-disable-next-line no-console
      console.warn(
        'Checkout container is hidden, this may cause display issues'
      );
    }
    return element;
  }

  refreshClientSession() {
    return this.currentHeadless?.then(headless =>
      headless.refreshClientSession()
    );
  }
}

export default PrimerWrapper;
