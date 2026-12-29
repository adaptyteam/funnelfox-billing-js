# Primer Checkout

Primer ships new features (Apple Pay outside Safari, a separate result for a shopper cancel, better handling of poor
connections) only in its new web SDK, Primer Checkout (`@primer-io/primer-js`). The SDK runs a checkout on either
Primer SDK. The FunnelFox billing backend decides which one per org, so integrations keep their code.

## How a session picks the Primer SDK

`create_client_session` returns `primer_sdk`:

| `primer_sdk`       | Primer SDK in the browser          | Who creates the payment                                |
| ------------------ | ---------------------------------- | ------------------------------------------------------ |
| `legacy` (default) | checkout-web v2, Headless Checkout | our backend, from the payment method token             |
| `checkout`         | Primer Checkout                    | Primer, after our backend approves the payment attempt |

The value is an org setting that the FunnelFox team switches. Nothing to configure in the integration.

## What changes for an integration

Nothing, if you use `createCheckout` with the default skin or `Billing.initMethod`. Same calls, same callbacks and
events, same card skin and wallet buttons.

Under the hood, on a `checkout` session:

- **Loading.** Primer Checkout (`@primer-io/primer-js`, pinned to one version) is imported on the first `checkout`
  session, never at page load, and from your own host:
  - with a bundler (the ESM and CommonJS builds), the SDK imports the `@primer-io/primer-js` package, a dependency of
    `@funnelfox/billing`, so your bundler serves it as a lazy chunk next to your other assets;
  - with the `<script>` build (`funnelfox-billing.js` / `.min.js`), the package ships it in `dist/primer-js/` and the
    SDK imports `primer-js/primer-loader.js` relative to its own script URL. Serve the whole `dist/` folder, not only
    the SDK file. The SDK must be loaded with `<script src>`: without a script URL it cannot locate the module. If
    the script comes from a public CDN such as unpkg, the module comes from the same CDN path, so pin the SDK
    version in the URL instead of `@latest`; the server must send CORS headers for module scripts.
  - with `@funnelfox/billing/cdn` (funnels), the SDK runs from the FunnelFox CDN, and the CDN build ships it in
    `primer-js-<version>/` next to its chunks (e.g. `primer-js-1.13.2/`): the SDK imports its `primer-loader.js`
    relative to its own chunk URL. The folder name carries the Primer Checkout version, so switching the CDN to
    another SDK release never overwrites the Primer Checkout that pages already running the SDK load.

  The checkout-web v2 script is not loaded, except for one-click 3DS (see below) and the fallback below.
  `getAvailablePaymentMethods` reads the method list from Primer Checkout too.

- **When the module does not load.** A page that hosts only the SDK file still sells:
  1. the `<script>` build imports the copy of the same release from the FunnelFox CDN (`https://cdn.fnlfx.com`), as soon
     as the import from your host fails;
  2. if that fails too, or in the other builds, or when the module has not loaded in 20 seconds, the checkout runs on
     checkout-web v2 with the same session. iDEAL is not offered there. The page stays on v2 until it is reloaded.

  Webpack skips step 1 when it bundles `funnelfox-billing.min.js` again (it cannot follow the runtime import); import the
  package instead, so it uses the ESM build.

  Both cases log a console warning with the URL on your host that failed and send one load report with `outcome=fallback` and `code`
  `PRIMER_JS_CDN`, `PRIMER_JS_LEGACY` or `PRIMER_JS_LEGACY_TIMEOUT`. They are a safety net: fix the hosting when you see
  them. `createCheckout` fails with `Failed to load Primer Checkout from <url>` when checkout-web v2 does not load
  either, and when the buyer has just come back from a bank's page (iDEAL): only Primer Checkout can finish that payment,
  and another checkout could charge the buyer twice. The 20 seconds do not apply to that buyer, a slow module is waited
  for. checkout-web v2 itself is given up on after 30 seconds. A new `createCheckout` or `initMethod` call tries again.

- **One checkout per session.** Primer Checkout supports one `<primer-checkout>` per page. The SDK appends one
  hidden `<primer-checkout>` to `document.body` per client session, and every payment method renders inside a
  `<primer-provider>` in the container you passed. Several `initMethod` calls for the same session share it.
- **Payment.** The SDK sends Primer's approval request to `/v1/checkout/approve_payment`; Primer then creates the
  payment and runs 3DS itself. On success the SDK syncs the order through `/v1/checkout/order_status` and reports
  success only once Billing confirms the order as succeeded, so the purchase already exists when your callback runs.
  While Billing still reports the order as processing, the SDK asks again for up to 30 seconds. If the order is
  still not settled, the SDK does not call `onPaymentSuccess`: it calls `onPaymentPending` (`onPending` in
  `createCheckout`) with `{ orderId }`, keeps the loader on and refuses a new payment attempt, because the payment
  can still go through. It keeps checking the order every 10 seconds for up to 15 minutes; when the order settles,
  `onPaymentSuccess` gets `status: 'succeeded'` or `onPaymentFail` gets the decline, exactly once. A host that does
  not listen to the pending callback just sees a longer loader. If the order is still not settled after 15 minutes,
  `onPaymentFail` gets "Payment is still processing" and the checkout stays locked. The legacy flow is unchanged and
  still reports a failure after 30 seconds.
- **Failures.** Primer Checkout gives the browser only a generic failure. The SDK reads the decline from
  `/v1/checkout/order_status`, so `onPaymentFail` errors keep `declineCode` and `declineCodeSource`. When Primer had
  already created the payment, its failure is not final on its own: the SDK waits for Billing to settle the order as
  after a success, so `onPaymentFail` comes only for a decline Billing confirms, and an order Billing still processes
  goes the pending way above.
- **Cancel.** A closed wallet sheet is reported as a cancel (`onPaymentCancel`, `purchase-cancelled`), as before.
- **Custom `cardSelectors`.** The SDK validates the cardholder name and postal code itself, and only the fields
  you point it to. When the payment needs one of them (the name when `card.cardholderName.required`, the postal code
  when Billing asks for it for the shopper's country) and `cardSelectors` has no field for it, the payment does not
  start and `onError` / `onPaymentFail` get a `ConfigurationError` naming the field. Add the field to your markup.

## Visible differences

The card skin keeps its markup, labels and its own fields (cardholder name, email, country, postal code). Card number,
expiry date and CVV are Primer Checkout inputs styled through Primer's CSS tokens:

- the field error text under number, expiry and CVV is rendered by Primer (same color and size as the skin's);
- the field border turns red on an error;
- the card number field shows the card network icon. It is also where Primer offers the network choice for
  co-badged cards;
- the CVV is always required.

Apple Pay is offered only where the browser supports it natively (Safari, iOS), as with checkout-web v2, and there
it replaces Google Pay, as before. Primer Checkout could also offer Apple Pay in other browsers through a QR code to an
iPhone; that would hide Google Pay for every Chrome shopper, so it stays off.

Wallet buttons keep their 54 px height and 28 px radius. PayPal shows only the PayPal button: PayPal's card button
is turned off because cards go through the card form.

## Content Security Policy

Primer Checkout needs nothing on top of what checkout-web v2 needs (`sdk.primer.io`, Primer API, wallet providers):
the module comes from your own origin (see Loading above), so `script-src 'self'` covers it. The CDN fallback of the
`<script>` build needs `https://cdn.fnlfx.com` in `script-src`; without it a missing module goes straight to checkout-web v2.

Primer Checkout also loads Apple's Apple Pay scripts from `https://applepay.cdn-apple.com`. They are needed only for
Apple Pay outside Safari, which the SDK does not offer, so blocking them only adds console errors.

## Browser support

Primer Checkout needs ES2020 browsers: Chrome and Edge 80+, Firefox 79+, Safari and iOS 14+.

## One-click 3DS

`silentPurchase({ handle3DS: true })` keeps running the 3DS challenge on checkout-web v2 for all orgs, including
orgs on Primer Checkout. Primer Checkout has no way to run 3DS for a payment our backend created. The v2 script is
loaded only when a challenge is needed. The decision and its evidence are in FFB-768.

## Known limitations

- Apple Pay button height and corner radius cannot be set on Primer Checkout. The height follows the same token as
  the other wallets; it is not verified on a device yet.
