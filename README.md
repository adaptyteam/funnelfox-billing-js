# @funnelfox/billing

A modern TypeScript SDK for subscription payments with Primer Headless Checkout integration.

## Features

- 🚀 **Modern API**: Clean, Promise-based interface with event-driven architecture
- 🔄 **Dynamic Pricing**: Update prices without page reload
- 🛡️ **Type-Safe**: Complete TypeScript definitions and type safety
- 🎯 **Event-Driven**: Handle success, errors, and status changes with ease
- 🔧 **Robust**: Built-in error handling, retries, and validation
- 📦 **Lightweight**: Minimal dependencies, browser-optimized
- 🎨 **Headless Checkout**: Full control over checkout UI with Primer Headless Checkout
- 💳 **Stripe Integration**: Native Stripe Elements card form and Apple Pay / Google Pay wallets
- 🧩 **Checkout Templates**: Classic, Express, Wallet first and Tiles layouts with theme tokens, see [Checkout Templates](#checkout-templates)
- 🌍 **Local Currencies**: Show and charge a price point's local price for the buyer's country, see [Local Currencies](#local-currencies)
- ⚡ **One-Click Upsells**: Charge a saved card or re-authenticate a wallet after the first purchase

## Installation

### Via CDN

```html
<!-- Include Primer Headless Checkout SDK first -->
<script src="https://sdk.primer.io/web/v2.59.10/Primer.min.js"></script>
<link rel="stylesheet" href="https://sdk.primer.io/web/v2.59.10/Checkout.css" />

<!-- Include Funnelfox Billing SDK -->
<script src="https://unpkg.com/@funnelfox/billing@0.17.1/dist/funnelfox-billing.min.js"></script>
```

Pin the version in the URL, never `@latest`. On orgs that run Primer Checkout, the script build loads it lazily from
`primer-js/` next to the SDK file, so the SDK and `primer-js/` must come from the same release; `@latest` could resolve
them to different releases.

To host the script build yourself, copy the whole `dist/` folder of one release: `funnelfox-billing.min.js` (or
`funnelfox-billing.js`) together with the `primer-js/` folder beside it, under the same path. Load the SDK with a
`<script src>` tag, since it finds `primer-js/` relative to its own URL, and serve `primer-js/` with CORS headers if
it lives on another origin than the page. If `primer-js/` is missing, the SDK loads it from the FunnelFox CDN, and
falls back to Primer checkout-web v2 when that is blocked, with a console warning in both cases. See [docs/primer-checkout.md](docs/primer-checkout.md).

### Via NPM

```bash
npm install @funnelfox/billing @primer-io/checkout-web
```

If you are developing locally, install dev tooling for TypeScript builds/tests:

```bash
npm i -D @rollup/plugin-typescript ts-jest @types/jest
```

Then build:

```bash
npm run build
```

## Quick Start

```javascript
import { Billing } from '@funnelfox/billing';

await Billing.createCheckout({
  orgId: 'your-org-id',
  priceId: 'price_123',
  customer: {
    externalId: 'user_456',
    email: 'user@example.com',
  },
  container: '#checkout-container',
});
```

## API Reference

### `configure(config)`

Configure global SDK settings.

```javascript
import { configure } from '@funnelfox/billing';

configure({
  orgId: 'your-org-id', // Required
  baseUrl: 'https://custom.api', // Optional, defaults to https://billing.funnelfox.com
  region: 'us-east-1', // Optional, defaults to 'default'
});
```

**Parameters:**

- `config.orgId` (string, required) - Your organization identifier
- `config.baseUrl` (string, optional) - Custom API URL
- `config.region` (string, optional) - Region, defaults to 'default'

---

### `createCheckout(options)`

Creates a new checkout instance.

```javascript
const checkout = await createCheckout({
  // Required
  orgId: 'your-org-id',
  priceId: 'price_123',
  customer: {
    externalId: 'user_456',
    email: 'user@example.com', // Optional if you collect it in the card form
    countryCode: 'US', // Optional
  },
  container: '#checkout-container',
  clientMetadata: { source: 'web' },
  card: {
    emailAddress: {
      visible: true,
      template: '{{email}}',
    },
  },
  cardSelectors: {
    // Custom card input selectors (optional, defaults to auto-generated)
    cardNumber: '#cardNumberInput',
    expiryDate: '#expiryInput',
    cvv: '#cvvInput',
    cardholderName: '#cardHolderInput',
    emailAddress: '#emailAddressInput',
    button: '#submitButton',
  },
  paypalButtonContainer: '#paypalButton', // Optional
  googlePayButtonContainer: '#googlePayButton', // Optional
  applePayButtonContainer: '#applePayButton', // Optional
  paymentMethodOrder: ['PAYMENT_CARD', 'PAYPAL', 'GOOGLE_PAY', 'APPLE_PAY'], // Optional

  // Callbacks (alternative to events)
  onSuccess: result => {
    /* ... */
  },
  onError: error => {
    /* ... */
  },
  onStatusChange: (state, oldState) => {
    /* ... */
  },
});
```

**Parameters:**

- `options.priceId` (string, required) - Price identifier
- `options.customer` (object, required)
  - `customer.externalId` (string, required) - Your user identifier
  - `customer.email` (string, optional) - Customer email
  - `customer.countryCode` (string, optional) - ISO country code
- `options.displayCurrency` (string, optional) - ISO 4217 currency the page showed the price in (from Billing's `price_points/resolve`). Billing charges it when the price point offers it, otherwise the price point's own currency. Also accepted by `initMethod`, `createClientSession`, the Stripe forms, and (currency only) `silentPurchase` and `mountWalletUpsell`, which sends it with both the wallet session and the charge.
- `options.displayCountry` (string, optional) - ISO 3166-1 alpha-2 country the page resolved that currency for.
- `options.container` (string, required) - CSS selector for checkout container
- `options.card.emailAddress.visible` (boolean, optional) - Shows an email field in the card form. Disabled by default.
- `options.card.emailAddress.template` (string, optional) - Wraps the entered email before it is sent with payment, for example `{{email}}`.

**Container Styling Requirements (Default Skin):**

When using the default skin, the container element must have the following CSS properties for proper display of the loading indicator:

```css
#checkout-container {
  position: relative;
  min-height: 200px; /* Adjust based on your layout */
}
```

- `position: relative` - Required because the loading overlay uses `position: absolute` to cover the container
- `min-height` - Required to ensure the loader is visible during initialization. Recommended minimum is `200px`

**Additional Parameters:**

- `options.orgId` (string, optional) - Org ID (if not configured globally)
- `options.clientMetadata` (object, optional) - Custom metadata
- `options.cardSelectors` (object, optional) - Custom card input selectors (defaults to auto-generated)
- `options.paypalButtonContainer` (string, optional) - Container selector for PayPal button
- `options.googlePayButtonContainer` (string, optional) - Container selector for Google Pay button
- `options.applePayButtonContainer` (string, optional) - Container selector for Apple Pay button
- `options.paymentMethodOrder` (array, optional) - Custom order for payment methods. Available values: `'PAYMENT_CARD'`, `'PAYPAL'`, `'GOOGLE_PAY'`, `'APPLE_PAY'`. Defaults to `['PAYMENT_CARD', 'PAYPAL', 'GOOGLE_PAY', 'APPLE_PAY']`
- `options.template` (string, optional) - Layout of the built-in checkout: `'classic'` (default, unchanged), `'express'`, `'wallet-first'` or `'tiles'`. See [Checkout Templates](#checkout-templates)
- `options.theme` (object, optional) - `{ accentColor, mode: 'light' | 'dark', borderRadius, showAmount }` for the non-classic templates. Ignored by `'classic'`
- `options.texts` (object, optional) - Texts of the built-in checkout and the card form, each one optional (English by default). See [Texts and language](#texts-and-language)
- `options.locale` (string, optional) - BCP 47 language such as `'de'` or `'pt-BR'`: formats the amount on the pay button, names countries in the country list and is passed to Primer for its own texts
- `options.onPaymentStarted`, `options.onPaymentFail`, `options.onPaymentCancel`, `options.onLoaderChange`, `options.onMethodsAvailable`, `options.onRenderError` (functions, optional) - Same as in `initMethod`; also available as the events below
- `options.onInitialized` (function, optional) - Initialized callback
- `options.onSuccess` (function, optional) - Success callback
- `options.onPending` (function, optional) - Called with `{ orderId }` when Billing has not confirmed the outcome. For `initMethod`, use `onPaymentPending`.
- `options.onError` (function, optional) - Error callback
- `options.onStatusChange` (function, optional) - State change callback

**Returns:** `Promise<CheckoutInstance>`

#### Checking a pending payment

**Do not ask the shopper to pay again.** The original order can still succeed. Keep its ID and offer a status check, not another submission. Destroying the checkout stops observation, not the charge.

- **Legacy checkout-web v2:** Billing `processing` starts status checks immediately. A silent 3DS challenge starts them after 30 seconds. The SDK makes up to 15 reads, 2 seconds apart, with a 5-second limit per read and 30 seconds overall. If unresolved, the loader stops and the pending callback fires once. Payment methods in the same group and price changes stay locked. Automatic checks stop; a late callback can still resume the outstanding challenge, including on retries. A recognized close allows retry without an error. Primer v2 normally returns one result per challenge and does not always include a payment ID.
- **Primer Checkout:** when Primer reports success before Billing confirms it, the loader stays on and automatic monitoring continues for 15 minutes after the pending notification.

```javascript
// In the pending UI, use the checkout or the paying initMethod handle.
async function checkAgain(checkout) {
  const status = await checkout.checkOrderStatus();
  if (status === 'processing') return 'Still awaiting confirmation';
  // The normal success or failure callback also receives the outcome.
  return status; // 'succeeded' or 'failed' (including Billing cancellation)
}
```

The call rejects outside pending. On v2, concurrent checks share one status-only request. An unavailable or inconclusive answer returns `processing`.

---

### `createClientSession(params)`

Create a client session manually (for advanced integrations).

```javascript
import { createClientSession } from '@funnelfox/billing';

const session = await createClientSession({
  priceId: 'price_123',
  externalId: 'user_456',
  email: 'user@example.com', // Optional
  orgId: 'your-org-id', // Optional if configured
});

console.log(session.clientToken); // Use with Primer Headless Checkout
console.log(session.orderId);
```

**Returns:** `Promise<{ clientToken: string, orderId: string, type: string }>`

---

### CheckoutInstance

#### Properties

- `id` (string) - Unique checkout identifier
- `state` (string) - Current state: `initializing`, `ready`, `processing`, `completed`, `error`
- `orderId` (string) - Order identifier (available after initialization)
- `isDestroyed` (boolean) - Whether checkout has been destroyed

#### Events

##### `'success'`

Emitted when payment completes successfully.

```javascript
checkout.on('success', result => {
  console.log('Order ID:', result.orderId);
  console.log('Status:', result.status); // 'succeeded'
  console.log('Transaction:', result.transactionId);
});
```

##### `'error'`

Emitted when payment fails or encounters an error.

```javascript
checkout.on('error', error => {
  console.error('Error:', error.message);
  console.error('Code:', error.code);
  console.error('Request ID:', error.requestId); // For support
});
```

##### `'status-change'`

Emitted when checkout state changes.

```javascript
checkout.on('status-change', (newState, oldState) => {
  console.log(`${oldState} → ${newState}`);
  // States: initializing, ready, processing, action_required, completed, error
});
```

##### `'destroy'`

Emitted when checkout is destroyed.

```javascript
checkout.on('destroy', () => {
  console.log('Checkout cleaned up');
});
```

##### Payment events

`'start-purchase'` `(method, { orderId })`, `'purchase-failure'` `(error)`, `'purchase-cancelled'` `()`, `'loader-change'` `(isLoading)`, `'methods-available'` `(methods)` and `'method-render-error'` `(method)`: the same moments as the `onPaymentStarted`, `onPaymentFail`, `onPaymentCancel`, `onLoaderChange`, `onMethodsAvailable` and `onRenderError` callbacks.

#### Methods

##### `updatePrice(priceId, clientMetadata?, displayLocale?)`

Updates the checkout to use a different price.

```javascript
await checkout.updatePrice('price_yearly');
```

When the page shows the new price in another currency than the checkout was opened with, pass it
as `displayLocale`, otherwise the checkout keeps charging the currency it was opened in:

```javascript
await checkout.updatePrice('price_yearly', undefined, {
  displayCurrency: 'EUR',
  displayCountry: 'DE',
});
```

**Note:** Cannot update price while payment is processing.

##### `setDisabled(disabled)`

Blocks (`true`) or unblocks every payment method of the checkout, for example while your page moves it to another price. The checkout's own loader does not unblock what you blocked.

##### `getStatus()`

Returns current checkout status.

```javascript
const status = checkout.getStatus();
console.log(status.id); // Checkout ID
console.log(status.state); // Current state
console.log(status.orderId); // Order ID
console.log(status.priceId); // Current price ID
console.log(status.isDestroyed); // Cleanup status
```

##### `destroy()`

Destroys the checkout instance and cleans up resources.

```javascript
await checkout.destroy();
```

##### `isReady()`

Check if checkout is ready for payment.

```javascript
if (checkout.isReady()) {
  console.log('Ready to accept payment');
}
```

##### `isProcessing()`

Check if payment is being processed.

```javascript
if (checkout.isProcessing()) {
  console.log('Payment in progress...');
}
```

---

## Complete Example

```html
<!DOCTYPE html>
<html>
  <head>
    <title>Funnelfox Checkout</title>
    <script src="https://sdk.primer.io/web/v2.59.10/Primer.min.js"></script>
    <link
      rel="stylesheet"
      href="https://sdk.primer.io/web/v2.59.10/Checkout.css"
    />
    <script src="https://unpkg.com/@funnelfox/billing@0.17.1/dist/funnelfox-billing.min.js"></script>
  </head>
  <body>
    <div id="price-selector">
      <button onclick="selectPrice('price_monthly')">Monthly - $9.99</button>
      <button onclick="selectPrice('price_yearly')">Yearly - $99.99</button>
    </div>

    <div id="checkout-container"></div>

    <script>
      let currentCheckout = null;

      // Configure SDK once
      Billing.configure({
        orgId: 'your-org-id',
      });

      async function selectPrice(priceId) {
        try {
          if (currentCheckout && currentCheckout.isReady()) {
            // Update existing checkout
            await currentCheckout.updatePrice(priceId);
          } else {
            // Destroy old checkout if exists
            if (currentCheckout) {
              await currentCheckout.destroy();
            }

            // Create new checkout
            currentCheckout = await Billing.createCheckout({
              priceId: priceId,
              customer: {
                externalId: generateUserId(),
                email: getUserEmail(),
              },
              container: '#checkout-container',
            });

            // Handle success
            currentCheckout.on('success', result => {
              alert('Payment successful!');
              window.location.href = '/success?order=' + result.orderId;
            });

            // Handle errors
            currentCheckout.on('error', error => {
              alert('Payment failed: ' + error.message);
            });

            // Track state changes
            currentCheckout.on('status-change', state => {
              console.log('Checkout state:', state);
            });
          }
        } catch (error) {
          console.error('Checkout error:', error);
          alert('Failed to initialize checkout');
        }
      }

      function generateUserId() {
        return 'user_' + Math.random().toString(36).substr(2, 9);
      }

      function getUserEmail() {
        return 'user@example.com'; // Get from your auth system
      }
    </script>
  </body>
</html>
```

## Error Handling

The SDK provides specific error classes for different scenarios:

```javascript
import {
  ValidationError,
  APIError,
  PrimerError,
  CheckoutError,
  NetworkError,
} from '@funnelfox/billing';

try {
  const checkout = await createCheckout(config);
} catch (error) {
  if (error instanceof ValidationError) {
    // Invalid input
    console.log('Field:', error.field);
    console.log('Value:', error.value);
    console.log('Message:', error.message);
  } else if (error instanceof APIError) {
    // API error
    console.log('Status:', error.statusCode);
    console.log('Error Code:', error.errorCode); // e.g., 'double_purchase'
    console.log('Error Type:', error.errorType); // e.g., 'api_exception'
    console.log('Request ID:', error.requestId); // For support
    console.log('Decline Code:', error.declineCode); // e.g., 'INSUFFICIENT_FUNDS', set on failed payments
    console.log('Decline Source:', error.declineCodeSource); // 'primer' | 'stripe' | 'adyen', when the provider reports one
    console.log('Order ID:', error.orderId); // Billing order of the failed or cancelled payment
    console.log('Message:', error.message);
  } else if (error instanceof PrimerError) {
    // Primer SDK error
    console.log('Primer error:', error.message);
    console.log('Original:', error.primerError);
  } else if (error instanceof CheckoutError) {
    // Checkout lifecycle error
    console.log('Phase:', error.phase);
    console.log('Message:', error.message);
  } else if (error instanceof NetworkError) {
    // Network/connectivity error
    console.log('Network error:', error.message);
    console.log('Original:', error.originalError);
  }
}
```

### Common Error Codes

- `double_purchase` - User already has an active subscription
- `invalid_price` - Price ID not found
- `invalid_customer` - Customer data validation failed
- `payment_failed` - Payment processing failed

## TypeScript Support

The SDK includes comprehensive TypeScript definitions:

```typescript
import {
  configure,
  createCheckout,
  CheckoutInstance,
  PaymentResult,
  CheckoutConfig,
  PaymentMethod,
} from '@funnelfox/billing';

// Configure
configure({
  orgId: 'your-org-id',
});

// Create checkout with type safety
const checkout: CheckoutInstance = await createCheckout({
  priceId: 'price_123',
  customer: {
    externalId: 'user_456',
    email: 'user@example.com',
    countryCode: 'US',
  },
  container: '#checkout',
  clientMetadata: {
    source: 'web',
    campaign: 'summer-sale',
  },
  paymentMethodOrder: [
    PaymentMethod.PAYPAL,
    PaymentMethod.PAYMENT_CARD,
    PaymentMethod.GOOGLE_PAY,
    PaymentMethod.APPLE_PAY,
  ],
});

// Type-safe event handlers
checkout.on('success', (result: PaymentResult) => {
  console.log('Order:', result.orderId);
  console.log('Status:', result.status);
  console.log('Transaction:', result.transactionId);
});
```

## Advanced Usage

### Using Callbacks Instead of Events

```javascript
const checkout = await createCheckout({
  priceId: 'price_123',
  customer: {
    externalId: 'user_456',
    email: 'user@example.com',
  },
  container: '#checkout',

  // Callback style (alternative to .on() events)
  onSuccess: result => {
    console.log('Success!', result.orderId);
  },
  onError: error => {
    console.error('Error!', error.message);
  },
  onStatusChange: (newState, oldState) => {
    console.log(`${oldState} → ${newState}`);
  },
});
```

### Custom Card Input Selectors

By default, the SDK automatically generates card input elements. You can provide custom selectors if you want to use your own HTML structure:

```javascript
const checkout = await createCheckout({
  priceId: 'price_123',
  customer: {
    externalId: 'user_456',
    email: 'user@example.com',
  },
  container: '#checkout',

  // Custom card input selectors
  cardSelectors: {
    cardNumber: '#my-card-number',
    expiryDate: '#my-expiry',
    cvv: '#my-cvv',
    cardholderName: '#my-cardholder',
    emailAddress: '#my-email',
    button: '#my-submit-button',
  },

  // Custom payment method button containers
  paypalButtonContainer: '#my-paypal-button',
  googlePayButtonContainer: '#my-google-pay-button',
  applePayButtonContainer: '#my-apple-pay-button',
});
```

### Custom Payment Method Order

You can customize the order in which payment methods are displayed to your customers:

```javascript
const checkout = await createCheckout({
  priceId: 'price_123',
  customer: {
    externalId: 'user_456',
    email: 'user@example.com',
  },
  container: '#checkout',

  // Customize payment method order
  paymentMethodOrder: ['PAYPAL', 'GOOGLE_PAY', 'APPLE_PAY', 'PAYMENT_CARD'],
});
```

**Available payment methods:**

- `'PAYMENT_CARD'` - Credit/debit card payment
- `'PAYPAL'` - PayPal payment
- `'GOOGLE_PAY'` - Google Pay payment
- `'APPLE_PAY'` - Apple Pay payment
- `'ADYEN_IDEAL'` - iDEAL (see [iDEAL](#ideal))

By default, payment methods are shown in the order: Card, PayPal, Google Pay, Apple Pay. You can reorder them to match your business priorities or regional preferences.

### iDEAL

iDEAL is offered when the org's Primer checkout has `ADYEN_IDEAL` for the session (Adyen processor, EUR). The built-in checkout shows it on its own; with `paymentButtonSelectors` pass an `ideal` container, otherwise iDEAL stays hidden so an existing page does not change when Primer starts offering it. Its text is `texts.payWithIdeal`. `Billing.initMethod` and `createMethodGroup().initMethod` for iDEAL a session does not offer reject with `PaymentMethodUnavailableError` (a `PrimerError`) and send no crash report, so the host can leave the method out quietly. A click that Primer fails to start (for example the bank's page cannot be opened) ends with `purchase-failure`.

On desktop the button opens the bank's page in a popup. What the host hears after the buyer pays depends on the flow:

- **checkout-web v2**: when the buyer comes back through the bank's page, the SDK resumes the payment with Billing and reports what Billing answers, usually `success` right away. If Billing still reports the payment as processing, `purchase-completed` fires and the state returns to `ready` right away, so that event is not the final outcome here: the attempt ends after 30 s with `purchase-failure` ("Payment is still processing"), as for any other method on this flow, and the order settles later by webhook.
- **Primer Checkout**: the outcome comes from our order, as for the other methods: `success`, or `onPending` while Billing has not confirmed it (see `checkOrderStatus()`).

A buyer who closes the bank's popup without paying gets `purchase-failure` with `texts.paymentNotCompleted` after the SDK asks Billing about the order for about 8 s (a payment finished just before the close ends as `success`, a declined one with its decline), and can pay again with any method. This holds on both flows. Until the check ends every method of the order stays locked. On checkout-web v2 the loader stays on while the buyer is at the bank, and `onPending` fires only after about 3.5 minutes without an outcome. There the retry needs `redirect_payment_retry` on in Billing for the org; without it Billing answers 409 while the first payment is still waiting at the bank. On Primer Checkout the session of that payment is locked by Primer, so the checkout first moves to a new client session with a new order, in place: `orderId` in later events is the new order's. If that move fails, the next payment is stopped to repeat it and ends with the same `purchase-failure`, and the buyer pays on the click after it. If Billing answers none of the checks, Primer Checkout does not call the order unpaid: `onPending` fires, the methods stay blocked and the SDK keeps asking (see `checkOrderStatus()`); checkout-web v2 still reports it as not completed.

Without a popup the bank's page replaces the checkout page:

- **checkout-web v2**: only when the browser blocks the popup (common in in-app browsers such as Instagram or TikTok). The SDK passes no return URL, so after paying there the buyer stays on Primer's "Please wait" page instead of coming back to the checkout, and only Billing's webhook settles the payment. Check those browsers before sending their traffic to a checkout with iDEAL.
- **Primer Checkout**: always on mobile and in in-app browsers, and on desktop when the popup is blocked. Primer brings the buyer back to `returnUrl` (by default the checkout page without its hash) with a `clientToken` query parameter. That page has to create the checkout again, as on the first visit (with `initMethod`, the iDEAL method has to be rendered): the SDK then finishes the payment with Primer and reports the order the buyer paid with `success`, `onPending` or `purchase-failure`, while the loader is shown and the session's other methods refuse to start a payment (with `initMethod` from the moment the iDEAL method is rendered, so render it first or together with the others). After `success` they stay blocked until the checkout is created again: the buyer has paid, while this page's session is a new one. Once the order settles (`success` or a failure) the SDK removes the parameter from the address before it calls the host, so neither a reload nor a checkout created in that callback repeats it; an order still pending keeps it, and a reload resumes the payment again until it settles, also through `checkOrderStatus`. After a failure the checkout keeps its new session and the buyer can pay again. When the browser's Back button on the bank's page restores the checkout page as it was, the SDK treats it like a closed popup: it asks Billing and the buyer can pay again. A buyer who comes back without the parameter to a page loaded anew gets a fresh checkout, and only Billing's webhook settles the payment they left. The order to finish is kept in `sessionStorage` of the tab for an hour (after that the return is dropped, a pending order included), and only for the payment it sent to the bank: a return token of another payment (checked against the payment id primer-js keeps in the same tab) is dropped and its order is left to Billing's webhook. `sessionStorage` is per origin, so `returnUrl` has to be on the same origin (scheme, host and port) as the page that started the payment; a return to another origin shows a fresh checkout. A page without it (the buyer came back in another browser, for example Safari after paying from an in-app browser, or storage is disabled) shows a fresh checkout and drops the parameter; Billing's webhook still settles the payment, but the page does not learn the outcome. Primer receives the return URL with its query, so pass `returnUrl` (an option of `createCheckout`, `Billing.initMethod` and `createMethodGroup`; separate `Billing.initMethod` calls of one session share the options of the first method rendered, so give it to every call) when the query holds data Primer should not get. A `clientToken` parameter already in it is removed. With several independent checkouts on one page only one iDEAL payment at a time can be at the bank: iDEAL of the others ends with `purchase-failure` ("The previous payment is still processing") until that attempt ends.

The SDK offers iDEAL whenever Primer does, recurring price points included: which sessions get it is the org's Primer checkout configuration. Renewals and one-click upsells after an iDEAL payment are charged through the SEPA Direct Debit mandate it creates, so the Adyen store needs SEPA Direct Debit enabled.

### Local Currencies

A price point can carry local prices: fixed amounts in other currencies, set in the Billing dashboard (Price
point, Local prices). The buyer's country decides which one the page shows, and the checkout charges in the
currency the page showed (exclusive tax is added on top, and a free trial's card check differs from the price). The feature is an org setting that the FunnelFox team turns on; without it every call
below answers with the price point's own currency, so the same code works either way.

**1. Get the prices for the buyer's country.** `POST {baseUrl}/{orgId}/v1/price_points/resolve` is public
(no key, CORS) and is meant to be called from the buyer's browser:

```javascript
const response = await fetch(
  'https://billing.funnelfox.com/your-org-id/v1/price_points/resolve',
  {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pp_idents: ['price_monthly', 'price_yearly'], // up to 50
      country_code: 'DE', // the buyer's country as your page knows it
    }),
  }
);
const { data } = await response.json();
// data.prices: [{ pp_ident, currency_code: 'EUR', is_default: false, reason: 'map',
//                 lifetime_price, intro_paid_trial_price, next_price }]  (amounts as decimal strings)
// data.page_currency_code: 'EUR' when every plan resolved to one currency, null otherwise
```

- Without `country_code` and `currency_code` every price is the default one; the request's own location is never
  used.
- `currency_code` in the request asks for a specific currency instead (for example an upsell page quoting the
  currency the buyer already paid in).
- The plans of one call are kept in one currency: when they can't all show the same local currency and share
  a default currency, they all show the default. When their defaults differ, each plan keeps its own currency
  and `page_currency_code` is `null`; then charge each plan in its own `currency_code`.
- Show the default price you already have if the call fails. Cache by org, price points and country, for a short
  time: a stale page shows an old amount.
- Amounts here are decimal strings (`'9.99'`), while `onTaxChange` reports ISO 4217 minor units (`999`). HUF and
  IDR have 2 minor units although they are priced in whole numbers.

**2. Open the checkout in that currency.** Pass what the page showed:

```javascript
const checkout = await createCheckout({
  priceId: 'price_monthly',
  customer: { externalId: 'user_456', email: 'user@example.com' },
  container: '#checkout',
  displayCurrency: 'EUR', // data.prices[i].currency_code
  displayCountry: 'DE', // the country you resolved for
});
```

`initMethod`, `createMethodGroup` and `createClientSession` take the same two options; `silentPurchase` and
`mountWalletUpsell` take `displayCurrency`.

**3. Switch plans with the currency.** When the buyer picks another plan, pass its currency to `updatePrice`
(see [`updatePrice`](#updatepricepriceid-clientmetadata-displaylocale)); without it the checkout keeps the
currency it was opened in.

What to expect:

- A currency the price point doesn't offer is charged in its own currency everywhere (an upsell first tries the
  buyer's purchase currency). A currency the payment provider refuses for the account falls back to the price point's
  own currency only when the checkout opens and on its first payment. On Primer, `updatePrice` into a refused currency
  fails; a one-click upsell in a refused currency fails like any provider error.
- With taxes on, `onTaxChange` reports the amounts in the charged currency.
- A subscription keeps renewing in the currency it was bought in, also when the local prices change later.
- Some currencies need the payment provider to enable them on the account first (Primer gates, for example,
  INR, IDR, VND, HUF, CLP). Ask the FunnelFox team before selling in them.

### Checkout Templates

The built-in checkout (used when you don't pass `cardSelectors` / `paymentButtonSelectors`) comes in four layouts:

| `template`            | Layout                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `'classic'` (default) | Accordion of radio cards, one per payment method. Omitting `template` gives exactly this, unchanged.                           |
| `'express'`           | Wallet buttons on top, an "or pay with card" divider, the card form always open below.                                         |
| `'wallet-first'`      | Like `'express'`, but the card form is collapsed behind a "Pay with card" toggle. Opens by itself when no wallet is available. |
| `'tiles'`             | Payment methods as a row of tiles; the selected method's card form or wallet button shows below.                               |

The device wallet works as before: Apple Pay where it's available, otherwise Google Pay. `paymentMethodOrder` sets the order of wallets (and of tiles); methods left out of it are hidden, but Primer still loads them (for example the PayPal script).

Non-classic templates take theme tokens. They style the template's own markup and Primer's hosted card fields:

```javascript
const checkout = await createCheckout({
  priceId: 'price_123',
  customer: { externalId: 'user_456', email: 'user@example.com' },
  container: '#checkout',
  template: 'express',
  theme: {
    accentColor: '#ff6a13', // pay button, selected tile, focus ring
    mode: 'dark', // 'light' (default) or 'dark'
    borderRadius: 16, // px, 0–28, default 12
    showAmount: true, // pay button reads "Pay $9.99" instead of "Continue" (default false)
  },
});
```

Use `mode: 'dark'` on a dark page: the template keeps the page background and switches text, fields and buttons to light-on-dark. Give `accentColor` as hex (`#rgb` or `#rrggbb`): the button text picks black or white for contrast from it, and any other value falls back to the default accent with a console warning. `theme` is ignored when `template` is `'classic'` or omitted. Your `paypal` / `googlePay` / `applePay` options still win over the template's button defaults.

Templates apply to `createCheckout` only; `initMethod` and `createMethodGroup` render single methods and are not affected. With `showAmount`, the button shows the amount only while the client session knows it (an amount and a currency in the session, the `updatePrice` response, or the latest tax recalculation); otherwise, and while a price update is in flight, it reads "Continue".

### Texts and language

Every text the built-in checkout and the card form show can be replaced with `texts`; leave a key out to keep its English default. `{amount}` and `{country}` are filled in by the SDK. `initMethod` and `createMethodGroup` take the same `texts` and `locale` for the card form.

```javascript
const checkout = await createCheckout({
  // ...
  template: 'express',
  theme: { showAmount: true },
  locale: 'de',
  texts: {
    submit: 'Weiter',
    payAmount: '{amount} bezahlen',
    orPayWithCard: 'oder mit Karte bezahlen',
    cardNumber: 'Kartennummer',
    postalCodeRequired: 'Bitte Postleitzahl eingeben',
  },
});
```

| Key                                           | Default                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------- |
| `submit`                                      | Continue                                                                        |
| `payAmount`                                   | Pay {amount}                                                                    |
| `orPayWithCard` / `or`                        | or pay with card / or (wallet-first)                                            |
| `payWithCard`                                 | Pay with card                                                                   |
| `secure`                                      | Secure, encrypted payment                                                       |
| `paymentMethod`                               | Payment method (tiles, for screen readers)                                      |
| `methodCard`                                  | Card (tiles)                                                                    |
| `payWithIdeal`                                | Pay with iDEAL                                                                  |
| `success`                                     | Payment completed successfully                                                  |
| `paymentNotCompleted`                         | The payment was not completed. Please try again. (bank's page closed, iDEAL)    |
| `cardNumber`, `cardNumberPlaceholder`         | Card number, 1234 1234 1234 1234                                                |
| `expiry`, `expiryPlaceholder`, `expiryAria`   | Expiration date, MM/YY, Expiry date                                             |
| `cvv`, `cvvPlaceholder`, `cvvAria`            | Security code, 123, CVV                                                         |
| `cardholderName`, `cardholderNamePlaceholder` | Cardholder name, Full name on card                                              |
| `email`, `emailPlaceholder`                   | Email, Email                                                                    |
| `country`, `selectCountry`                    | Country, Select country                                                         |
| `detectedCountry`, `countryUnavailable`       | Detected country: {country}, Country unavailable                                |
| `postalCode`, `postalCodePlaceholder`         | Zip code, 12345                                                                 |
| `emailInvalid`, `postalCodeRequired`          | Please enter a valid email address, Please enter a postal code                  |
| `cardholderNameRequired`                      | Name on card is required (Primer Checkout sessions; on classic Primer words it) |

On a template checkout `checkout.setTexts({ submit: 'Pay €9.99' })` changes texts while it is shown, for example when the price on the button changes; keys left out keep their value. Both Primer SDKs take `texts` and `locale`: on a Primer Checkout session the hosted card inputs get the placeholders and aria labels, and `locale` is passed to Primer Checkout. Texts are shown as plain text, never as HTML. Errors that come from Primer or the payment processor (a declined card, an invalid card number) are Primer's own; `locale` sets their language where Primer has it.

### Template preview

`renderCheckoutTemplatePreview(container, { template, methods, theme, texts, locale, card })` draws a template the way the checkout shows it, without a client session, Primer or any request. Card fields and wallet buttons are drawn stand-ins and nothing can be clicked. It resolves to a function that removes the preview. Meant for builders that let someone pick a template.

### Using `initMethod` for Single Payment Methods

For scenarios where you want to render a single payment method with full control over placement and callbacks:

```javascript
import { Billing, PaymentMethod } from '@funnelfox/billing';

const container = document.getElementById('payment-container');

const paymentMethod = await Billing.initMethod(
  PaymentMethod.PAYMENT_CARD, // or PAYPAL, GOOGLE_PAY, APPLE_PAY
  container,
  {
    // Required
    orgId: 'your-org-id',
    priceId: 'price_123',
    externalId: 'user_456',
    email: 'user@example.com',

    // Optional - API configuration
    baseUrl: 'https://custom.api', // Optional, defaults to https://billing.funnelfox.com
    meta: { source: 'web' }, // Optional metadata

    // Optional - Primer configuration (for customizing payment method behavior)
    style: {
      /* Primer style options */
    },
    card: {
      /* Primer card options */
    },
    applePay: {
      /* Primer Apple Pay options */
    },
    paypal: {
      /* Primer PayPal options */
    },
    googlePay: {
      /* Primer Google Pay options */
    },

    // Callbacks
    onRenderSuccess: () => {
      console.log('Payment method rendered successfully');
    },
    onRenderError: method => {
      console.error('Failed to render:', method);
    },
    onLoaderChange: isLoading => {
      console.log('Loading state:', isLoading);
    },
    onPaymentStarted: (method, { orderId }) => {
      console.log('Payment started with:', method, 'order:', orderId);
    },
    onPaymentSuccess: () => {
      console.log('Payment completed successfully!');
    },
    onPaymentFail: error => {
      console.error('Payment failed:', error.message);
      console.log('Decline code:', error.declineCode); // e.g., 'INSUFFICIENT_FUNDS', when the provider reports one
      console.log('Decline source:', error.declineCodeSource); // 'primer' | 'stripe' | 'adyen'
      console.log('Order ID:', error.orderId); // Billing order of the failed attempt
    },
    onPaymentCancel: () => {
      console.log('Payment was cancelled');
    },
    onErrorMessageChange: message => {
      console.log('Error message:', message);
    },
    onMethodsAvailable: methods => {
      console.log('Available methods:', methods);
    },
  }
);

// Control the payment method
paymentMethod.setDisabled(true); // Disable the payment method
paymentMethod.setDisabled(false); // Enable it

// For card payments, you can trigger submit programmatically
if (paymentMethod.submit) {
  await paymentMethod.submit();
}

// Clean up when done
await paymentMethod.destroy();
```

**Parameters:**

- `method` (PaymentMethod, required) - Payment method to initialize: `PAYMENT_CARD`, `PAYPAL`, `GOOGLE_PAY`, or `APPLE_PAY`
- `element` (HTMLElement, required) - DOM element where the payment method will be rendered
- `options` (InitMethodOptions, required):
  - `orgId` (string, required) - Your organization identifier
  - `priceId` (string, required) - Price identifier
  - `externalId` (string, required) - Your user identifier
  - `email` (string, optional) - Customer email
  - `baseUrl` (string, optional) - Custom API URL
  - `meta` (object, optional) - Custom metadata
  - `style`, `card`, `applePay`, `paypal`, `googlePay` (optional) - Primer SDK configuration options
  - Callbacks (all optional): `onRenderSuccess`, `onRenderError`, `onLoaderChange`, `onPaymentStarted`, `onPaymentSuccess`, `onPaymentPending`, `onPaymentFail`, `onPaymentCancel`, `onErrorMessageChange`, `onMethodsAvailable`

**Returns:** `Promise<PaymentMethodInterface>` with methods:

- `setDisabled(disabled: boolean)` - Enable/disable the payment method
- `submit()` - Trigger form submission (available for card payments)
- `destroy()` - Clean up and remove the payment method

---

### Manual Session Creation

For advanced integrations where you want to control the Primer Headless Checkout directly:

```javascript
import { createClientSession } from '@funnelfox/billing';
import { Primer } from '@primer-io/checkout-web';

// Step 1: Create session
const session = await createClientSession({
  priceId: 'price_123',
  externalId: 'user_456',
  email: 'user@example.com',
  orgId: 'your-org-id',
});

// Step 2: Use with Primer Headless Checkout directly
const headlessCheckout = await Primer.createHeadless(session.clientToken, {
  paymentHandling: 'MANUAL',
  apiVersion: '2.4',
  onTokenizeSuccess: async (paymentMethodTokenData, handler) => {
    // Your custom payment logic...
    // Call your payment API with paymentMethodTokenData.token
    handler.handleSuccess();
  },
});

await headlessCheckout.start();
```

## One-Click Upsell With Wallet Re-Authentication

### `Billing.mountWalletUpsell(container, options)`

A saved Apple Pay / Google Pay token must not be charged as a customer-initiated payment (Primer), so a buyer who paid with a wallet confirms the upsell in the wallet sheet again, and the upsell is charged with that fresh wallet payment. Call `mountWalletUpsell` when the upsell screen loads, not on tap: Apple Pay opens its sheet only from the tap itself, so the SDK prepares everything in advance and mounts Primer's native wallet button into `container`.

```javascript
const mount = await Billing.mountWalletUpsell(container, {
  orgId: 'your-org-id',
  priceId: 'upsell_price',
  externalId: 'user_456',
  displayCurrency: 'EUR', // optional: the currency the upsell page showed
  citCardNetworks: ['VISA'], // optional: mount only for wallets with these card networks
  clientMetadata: { ff_billing_reason: 'upsell' },
  style: {
    buttonType: 'plain',
    buttonColor: 'black',
    height: 54,
    borderRadius: 28,
  },
  onStart: () => {},
  onThreeDSStart: ({ orderId }) => {},
  onThreeDSEnd: ({ result }) => {},
  onResult: result => {
    // result.outcome: 'succeeded' | 'declined' | '3ds_failed' | '3ds_abandoned'
    //   | 'error' | 'processing' | 'already_purchased' | 'cancelled'
  },
});

if (mount.mounted) {
  // The wallet button is shown: hide your own upsell button.
  // mount.setDisabled(true | false), mount.destroy() when the screen goes away.
} else if (mount.reason === 'not_wallet' || mount.reason === 'error') {
  // Keep your own button and use Billing.silentPurchase({ handle3DS: true }).
} else if (mount.reason === 'wallet_unavailable') {
  // The buyer's wallet cannot be shown on this device: open the full checkout on tap.
}
```

Mount result:

- `mounted: true` with `wallet` (`APPLE_PAY` or `GOOGLE_PAY`): the native button is shown.
- `not_wallet`: the buyer's saved method is not a Primer wallet, or `citCardNetworks` is set and the wallet's card network is not in it.
- `wallet_unavailable`: the device cannot show the buyer's wallet. The other wallet is never offered instead.
- `error` with `error`: a request failed (network, 5xx, `double_purchase`, `invalid_price`, `merchant_config_error`, rate limit) or the button could not be rendered.
- The promise rejects only with `ValidationError`. With `mounted: false` nothing is left in `container`.

`onResult` is called exactly once per attempt, with the same fields as `silentPurchase({ handle3DS: true })` plus the outcome `cancelled`: the buyer closed the wallet sheet and nothing was charged. After `cancelled` the button stays active and can be tapped again; after any other outcome it is disabled for good. 3DS, retries with an idempotency key and the meaning of each outcome are those of `silentPurchase({ handle3DS: true })`; `processing` carries the order id the charge was reserved under.

Handled by the SDK:

- A second tap while an attempt runs is ignored, for both wallets, and so is a `silentPurchase({ handle3DS: true })` for the same buyer.
- The wallet session is prepared again before it expires and when the tab becomes visible with little time left. A tap on a session about to expire is ignored and the button is replaced, so the next tap works.
- When the backend reports the wallet session as no longer valid (nothing charged), the SDK prepares a new one and retries once with the same wallet payment, but only if the amount is unchanged. Otherwise, and when the wallet payment itself is rejected, the result is `error`.
- If the session cannot be prepared again while the button is shown, `onResult` gets an `error` without a tap and the button is disabled.

`citCardNetworks` (optional) is sent with every wallet session request as `cit_card_networks` whenever it is passed, `[]` included; left out, the field is not sent. Billing then prepares the session only for a wallet whose card network is in the list; for any other wallet the mount ends with `not_wallet`. `[]` means no filter: every wallet gets the button, as when the option is left out. A network Billing does not know (a typo such as `MASTER_CARD`) fails its validation, and the mount ends with `error`, not `not_wallet`. Here the list only decides which wallets get the button; it is not the `citCardNetworks` of `silentPurchase`, which on orgs with CIT by button asks for a CIT charge for those networks. Set the two lists independently: passing the wallet list to `silentPurchase` as well would make one-clicks on those networks CIT on such orgs.

Style: `buttonType` `plain` | `buy` | `pay` | `continue` (a type the wallet does not have becomes `plain`; Apple Pay `continue` is drawn with Apple's `<apple-pay-button>`), `buttonColor` `black` | `white` | `white-outline` (Google Pay shows `white-outline` as `white`), `height` and `borderRadius` in px (default 54 and 28).

Apple Pay needs the page's domain to be verified for Apple Pay in Primer, as for the checkout.

## Stripe Integration

The `Billing.stripe` namespace provides a Stripe-native checkout experience — no Primer dependency required. It supports card payments via Stripe Elements and native wallet payments (Apple Pay / Google Pay) via the Payment Request API.

> **Note:** `@primer-io/checkout-web` is **not** required for Stripe integration. Only `@funnelfox/billing` and a Stripe-enabled price in your Funnelfox account are needed.

---

### `Billing.stripe.createCardForm(element, params)`

Mounts a Stripe Elements payment form into a DOM element. Returns a `{ submit() }` handle — you control when payment is triggered (e.g. on your own button click).

```javascript
const element = document.getElementById('card-form');

const cardForm = await Billing.stripe.createCardForm(element, {
  // Required
  priceId: 'price_123',
  externalId: 'user_456',

  // Optional
  orgId: 'your-org-id',
  email: 'user@example.com',
  countryCode: 'US',
  showWallets: false, // show Apple Pay / Google Pay inside the form
  appearance: {
    // Stripe Elements appearance API
    theme: 'stripe',
  },

  // Callbacks
  onRenderSuccess: () => {
    document.getElementById('pay-button').disabled = false;
  },
  onLoaderChange: loading => {
    document.getElementById('pay-button').disabled = loading;
  },
  onPaymentSuccess: (paymentMethod, orderId) => {
    window.location.href = '/success?order=' + orderId;
  },
  onPaymentFail: error => {
    console.error('Payment failed:', error.message);
  },
});

// Wire up your own submit button
document.getElementById('pay-button').addEventListener('click', async () => {
  await cardForm.submit();
});
```

**Key parameters:**

| Parameter        | Type     | Description                                                                       |
| ---------------- | -------- | --------------------------------------------------------------------------------- |
| `priceId`        | string   | Price identifier                                                                  |
| `externalId`     | string   | Your user identifier                                                              |
| `email`          | string?  | Customer email                                                                    |
| `orgId`          | string?  | Org ID (if not globally configured)                                               |
| `showWallets`    | boolean? | Show Apple Pay / Google Pay inside the Stripe form                                |
| `appearance`     | object?  | [Stripe Elements Appearance API](https://stripe.com/docs/elements/appearance-api) |
| `clientMetadata` | object?  | Custom metadata attached to the order                                             |

**Returns:** `Promise<{ submit: () => Promise<void> }>`

---

### `Billing.stripe.getAvailableWallet(params)`

Checks whether Apple Pay or Google Pay is available on the current device and browser. Use this to conditionally show a wallet button before attempting payment.

```javascript
const wallet = await Billing.stripe.getAvailableWallet({
  priceId: 'price_123',
  externalId: 'user_456',
});

if (wallet === 'APPLE_PAY') {
  document.getElementById('apple-pay-btn').style.display = 'block';
} else if (wallet === 'GOOGLE_PAY') {
  document.getElementById('google-pay-btn').style.display = 'block';
} else {
  // No wallet available — show card form only
}
```

**Returns:** `Promise<'APPLE_PAY' | 'GOOGLE_PAY' | null>`

Call `Billing.stripe.getAvailableWallet(...)` while rendering the page (it decides whether to show the wallet button anyway). Besides detecting availability it prewarms the payment sheet, so `purchaseWallet(...)` inside the click handler can open it immediately — Safari cancels Apple Pay sheets that open after long async work in the click handler. Pass the same `priceId`/`externalId`/`email`/`countryCode` to both calls: they share one checkout session, and mismatched params create a second session and skip the prewarmed sheet.

---

### `Billing.stripe.purchaseWallet(params)`

Triggers the native Apple Pay or Google Pay payment sheet. Call this on button click after confirming a wallet is available via `getAvailableWallet`.

```javascript
document.getElementById('wallet-btn').addEventListener('click', async () => {
  await Billing.stripe.purchaseWallet({
    priceId: 'price_123',
    externalId: 'user_456',
    totalLabel: 'Premium Plan', // Label shown in the payment sheet

    onPaymentSuccess: (paymentMethod, orderId) => {
      window.location.href = '/success?order=' + orderId;
    },
    onPaymentFail: error => {
      console.error('Wallet payment failed:', error.message);
    },
    onPaymentCancel: () => {
      console.log('User cancelled');
    },
    onLoaderChange: loading => {
      document.getElementById('wallet-btn').disabled = loading;
    },
  });
});
```

**Key parameters:**

| Parameter        | Type    | Description                                         |
| ---------------- | ------- | --------------------------------------------------- |
| `priceId`        | string  | Price identifier                                    |
| `externalId`     | string  | Your user identifier                                |
| `totalLabel`     | string? | Label shown next to the amount in the payment sheet |
| `email`          | string? | Customer email                                      |
| `clientMetadata` | object? | Custom metadata attached to the order               |

---

### `Billing.stripe.getAvailablePaymentMethods(params)`

Returns all Stripe payment methods available for the current device. Always includes `PAYMENT_CARD`; also includes a wallet method if one is detected.

```javascript
const methods = await Billing.stripe.getAvailablePaymentMethods({
  priceId: 'price_123',
  externalId: 'user_456',
});

// methods: ['PAYMENT_CARD', 'APPLE_PAY'] or ['PAYMENT_CARD'] etc.
console.log('Available:', methods);
```

**Returns:** `Promise<PaymentMethod[]>` — always contains `PAYMENT_CARD`, optionally `APPLE_PAY` or `GOOGLE_PAY`

---

### Combined Example: Wallet Detection + Card Form Fallback

The recommended pattern — show a wallet button when available, always show the card form as fallback:

```javascript
import { Billing } from '@funnelfox/billing';

Billing.configure({ orgId: 'your-org-id' });

const params = {
  priceId: 'price_123',
  externalId: 'user_456',
  email: 'user@example.com',
};

async function initCheckout() {
  // 1. Check for wallet availability
  const wallet = await Billing.stripe.getAvailableWallet(params);

  if (wallet) {
    const walletBtn = document.getElementById('wallet-btn');
    walletBtn.textContent =
      wallet === 'APPLE_PAY' ? 'Pay with Apple Pay' : 'Pay with Google Pay';
    walletBtn.style.display = 'block';

    walletBtn.addEventListener('click', () => {
      Billing.stripe.purchaseWallet({
        ...params,
        totalLabel: 'Premium Plan',
        onPaymentSuccess: (_, orderId) => {
          window.location.href = '/success?order=' + orderId;
        },
        onPaymentFail: err => alert(err.message),
        onPaymentCancel: () => console.log('Cancelled'),
      });
    });
  }

  // 2. Always mount card form as fallback
  const cardForm = await Billing.stripe.createCardForm(
    document.getElementById('card-form'),
    {
      ...params,
      onPaymentSuccess: (_, orderId) => {
        window.location.href = '/success?order=' + orderId;
      },
      onPaymentFail: err => alert(err.message),
      onLoaderChange: loading => {
        document.getElementById('pay-btn').disabled = loading;
      },
    }
  );

  document.getElementById('pay-btn').addEventListener('click', () => {
    cardForm.submit();
  });
}

initCheckout();
```

---

## Primer Checkout

Orgs can run on Primer's new web SDK, Primer Checkout, instead of checkout-web v2. The billing backend switches it per
org and reports it in the client session, so `createCheckout` and `Billing.initMethod` integrations need no change.
What differs under the hood, the visible differences, CSP and browser requirements are in
[docs/primer-checkout.md](./docs/primer-checkout.md).

---

## Browser Support

- Chrome 60+
- Firefox 55+
- Safari 12+
- Edge 79+

## Examples

See the [examples directory](./examples/) for more complete examples:

- [Basic Checkout](./examples/basic/) - Simple checkout integration

## License

MIT © Funnelfox
