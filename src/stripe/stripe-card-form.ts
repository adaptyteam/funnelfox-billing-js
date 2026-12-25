import type { Mount } from '../mount';
import { getStripe } from './stripe-loader';
import { resolveTaxDisplay } from '../utils/helpers';
import { toPaymentFailure } from '../utils/payment-failure';
import type APIClient from '../api-client';
import type {
  StripeClientSessionResponse,
  StripeCardFormOptions,
  StripeCardForm,
} from '../types';

const TAX_RECALC_DEBOUNCE_MS = 600;

export async function mountStripeCardForm(
  element: HTMLElement,
  session: StripeClientSessionResponse,
  params: Pick<
    StripeCardFormOptions,
    | 'showWallets'
    | 'appearance'
    | 'onRenderSuccess'
    | 'onRenderError'
    | 'onPaymentSuccess'
    | 'onPaymentFail'
    | 'onLoaderChange'
    | 'email'
    | 'countryCode'
    | 'clientMetadata'
    | 'enableTax'
    | 'onTaxChange'
    | 'onTaxError'
  > & {
    apiClient: APIClient;
    mount?: Mount;
    invalidateSession?: () => void;
  }
): Promise<StripeCardForm> {
  const {
    stripe_public_key,
    amount,
    currency,
    order_id,
    is_link_enabled,
    amount_total,
  } = session.data;
  // Tax flow is driven by the tenant setting (session.tax_enabled); enableTax is a legacy override.
  const taxEnabled = session.data.tax_enabled ?? params.enableTax ?? false;

  const stripe = await getStripe(stripe_public_key);
  if (!stripe) throw new Error('Failed to load Stripe');

  // Remounting (e.g. picking another price) must replace the form, not stack a second one.
  params.mount?.checkAttachment();
  element.replaceChildren();

  const stripeElements = stripe.elements({
    mode: 'subscription',
    amount,
    currency,
    paymentMethodCreation: 'manual',
    paymentMethodTypes: is_link_enabled ? ['card', 'link'] : ['card'],
    appearance: params.appearance,
  });

  // Which location fields the org collects at checkout (Taxes → Settings). When neither is on, tax
  // follows the IP-derived location the backend already used for the session estimate.
  const showCountry = session.data.show_country_selector_field ?? false;
  const showPostal = session.data.show_postal_code_field ?? false;
  const collectLocation = showCountry || showPostal;

  const paymentElement = stripeElements.create('payment', {
    layout: 'tabs',
    wallets: {
      applePay: params.showWallets ? 'auto' : 'never',
      googlePay: params.showWallets ? 'auto' : 'never',
    },
    terms: { card: 'never' },
    fields: {
      billingDetails: {
        // Field visibility is owned by the org settings (Taxes → Settings) and is independent of
        // whether tax is enabled: show the country selector and/or postal code only when configured,
        // and always hide the rest of the address (supplied to createPaymentMethod below). Previously
        // the untaxed path fell back to Stripe's default billing (country + postal), showing those
        // fields even when the org had turned them off.
        address: {
          line1: 'never',
          line2: 'never',
          city: 'never',
          state: 'never',
          country: showCountry ? 'auto' : 'never',
          postalCode: showPostal ? 'auto' : 'never',
        },
      },
    },
    ...(session.data.detected_country_code && showCountry
      ? {
          defaultValues: {
            billingDetails: {
              address: { country: session.data.detected_country_code },
            },
          },
        }
      : {}),
  });

  // Address fields we hid (fields=never) must still be supplied to createPaymentMethod. Only country +
  // postal matter for tax; country is supplied when its selector is off, postal when its field is off.
  const hiddenBillingAddress: {
    line1: string;
    line2: string;
    city: string;
    state: string;
    country?: string;
    postal_code?: string;
  } = { line1: '', line2: '', city: '', state: '' };
  if (!showCountry)
    hiddenBillingAddress.country = session.data.detected_country_code ?? '';
  if (!showPostal) hiddenBillingAddress.postal_code = '';

  // Tax needs only the country + postal code. When the org collects location on the form we read it
  // from the Payment Element's change events as the buyer types, recalculate tax live (reported via
  // onTaxChange), and attach the calculation id to the charge. When it does not, tax follows the
  // IP-derived session estimate.
  let taxCalc: { id: string; country?: string; postal?: string } | undefined;
  let recalcSeq = 0;
  if (taxEnabled && session.data.tax_calculation_id) {
    taxCalc = {
      id: session.data.tax_calculation_id,
      country: session.data.detected_country_code ?? undefined,
      postal: undefined,
    };
  }
  let taxAddress: { country?: string; postalCode?: string } = {};
  let flushTaxRecalc = async (): Promise<void> => {};

  const runRecalc = async (): Promise<void> => {
    const country = taxAddress.country;
    const postal = taxAddress.postalCode;
    if (!country) {
      return;
    }
    const seq = ++recalcSeq;
    try {
      const tax = await params.apiClient.recalculateTax({
        orderId: order_id,
        clientToken: session.data.client_token,
        countryCode: country,
        postalCode: postal,
      });
      if (seq !== recalcSeq) return; // a newer recalc superseded this one
      taxCalc = { id: tax.tax_calculation_id, country, postal };
      params.onTaxChange?.({
        amountTotal: tax.amount_total,
        currency: tax.currency,
        ...resolveTaxDisplay(tax),
      });
    } catch (err) {
      if (seq !== recalcSeq) return;
      if (
        !(taxCalc && taxCalc.country === country && taxCalc.postal === postal)
      ) {
        taxCalc = undefined;
        params.onTaxError?.(err as Error);
      }
    }
  };

  params.mount?.checkAttachment();
  paymentElement.mount(element);

  if (taxEnabled && collectLocation) {
    taxAddress = { country: session.data.detected_country_code || undefined };
    let debounce: ReturnType<typeof setTimeout> | undefined;
    flushTaxRecalc = async () => {
      if (debounce) {
        clearTimeout(debounce);
        debounce = undefined;
      }
      await runRecalc();
    };
    paymentElement.on('change', event => {
      // Stripe exposes the entered billing address on the change event as the buyer types (camelCase,
      // not yet reflected in the installed @stripe/stripe-js types), so we recalculate tax live. The
      // country falls back to the detected one when only a postal field is shown.
      const address = (
        event.value as {
          billingDetails?: {
            address?: { country?: string; postalCode?: string };
          };
        }
      ).billingDetails?.address;
      taxAddress = {
        country:
          address?.country || session.data.detected_country_code || undefined,
        postalCode: address?.postalCode || undefined,
      };
      if (!taxAddress.country) return;
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(runRecalc, TAX_RECALC_DEBOUNCE_MS);
    });
  }

  // The form renders no tax lines; the host re-renders its own prices off onTaxChange. Report the
  // session estimate as the first calculation, then (when the org collects location) refine it
  // against the pre-filled country right away — later address edits keep firing it via the recalc.
  if (taxEnabled && amount_total != null) {
    params.onTaxChange?.({
      amountTotal: amount_total,
      currency,
      ...resolveTaxDisplay(session.data),
    });
  }
  if (taxEnabled && collectLocation) void runRecalc();

  try {
    await new Promise<void>((resolve, reject) => {
      paymentElement.once('ready', () => resolve());
      // 'loaderror' is a valid Stripe event but not yet in the @stripe/stripe-js types
      paymentElement.once('loaderror', e => reject(e.error));
    });

    params.mount?.checkAttachment();
    params.onRenderSuccess?.();
  } catch (error) {
    paymentElement.destroy?.();
    throw error;
  }

  return {
    submit: async () => {
      params.mount?.check();
      let settle: () => void;
      params.onLoaderChange?.(true);
      try {
        // Flush any pending debounce so the charge reflects the final entered country + postal code.
        if (taxEnabled && collectLocation) await flushTaxRecalc();

        params.mount?.check();
        const { error: submitError } = await stripeElements.submit();
        if (submitError) throw submitError;

        params.mount?.check();
        const { error, paymentMethod } = await stripe.createPaymentMethod({
          elements: stripeElements,
          // Supply the address fields we hid on the Payment Element (fields=never); Stripe requires
          // them here. We always hide line1/line2/city/state (and country/postal per the org
          // settings), so these must be supplied regardless of tax mode. Country/postal shown on the
          // element are filled by Stripe automatically.
          params: { billing_details: { address: hiddenBillingAddress } },
        });
        if (error) throw error;

        const finalCountry = taxEnabled
          ? ((collectLocation
              ? taxAddress.country
              : session.data.detected_country_code) ?? params.countryCode)
          : params.countryCode;
        const finalPostal =
          taxEnabled && collectLocation ? taxAddress.postalCode : undefined;
        const calcIdMatchesAddress =
          taxEnabled &&
          taxCalc &&
          taxCalc.country === finalCountry &&
          taxCalc.postal === finalPostal;

        const payment = {
          orderId: order_id,
          paymentMethodToken: paymentMethod.id,
          email: params.email,
          countryCode: finalCountry,
          postalCode: finalPostal,
          taxCalculationId: calcIdMatchesAddress ? taxCalc!.id : undefined,
          clientMetadata: params.clientMetadata,
        };
        settle = params.mount?.dispatch();
        const raw = await params.apiClient.createPayment(payment);
        const result = params.apiClient.processPaymentResponse(raw, settle);

        if (result.type === 'action_required') {
          const { error: actionError } = await stripe.handleNextAction({
            clientSecret: result.clientToken,
          });
          if (actionError) throw actionError;
        }

        if (result.type !== 'processing') settle?.();
        params.invalidateSession?.();
        params.onPaymentSuccess?.(paymentMethod, order_id);
      } catch (err) {
        const failure =
          !settle && params.mount && !params.mount.active
            ? new Error('Checkout no longer active')
            : err;
        params.onPaymentFail?.(toPaymentFailure(failure));
        throw failure;
      } finally {
        params.onLoaderChange?.(false);
      }
    },
  };
}
