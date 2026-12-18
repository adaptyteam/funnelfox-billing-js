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
  session, never at page load, and always from your own host:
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

  If the module does not load, `createCheckout` fails with `Failed to load Primer Checkout from <url>`; there is no
  fallback to a third-party CDN. The checkout-web v2 script is not loaded, except for one-click 3DS (see below).
  `getAvailablePaymentMethods` reads the method list from Primer Checkout too.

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
  no callback follows: the order stays pending and the checkout stays locked until `checkOrderStatus()` finds it
  settled. The legacy flow is unchanged and still reports a failure after 30 seconds.
- **Approval.** Primer holds a payment attempt for 90 seconds and refuses a new one until then. The SDK waits for
  `/v1/checkout/approve_payment` for 95 seconds, so an approval that answers late still pays, and the customer's next
  try is not refused by Primer. When the attempt ends unanswered (Primer gives up at 90 seconds, or the request
  times out), the customer sees "The payment could not be completed. Please try again.", and an answer that comes
  after that is ignored, so it cannot point the next attempt to its order.
- **Card form while the order settles.** After a success Primer hides the paid form. The SDK keeps the form's size
  and its loader in place until Billing settles the order, so the customer does not see an empty block.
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

Wallet buttons keep their 54 px height and 28 px radius and fill the width of their container. Primer reads the
Apple Pay button height from `--primer-space-medium` on the document element, so the SDK sets that token on `:root`
(Primer's 3DS dialog keeps its default). PayPal shows only the PayPal button: PayPal's card button is turned off
because cards go through the card form.

## Content Security Policy

Primer Checkout needs nothing on top of what checkout-web v2 needs (`sdk.primer.io`, Primer API, wallet providers):
the module comes from your own origin (see Loading above), so `script-src 'self'` covers it.

Primer Checkout also loads Apple's Apple Pay scripts from `https://applepay.cdn-apple.com`. They are needed only for
Apple Pay outside Safari, which the SDK does not offer, so blocking them only adds console errors.

## Browser support

Primer Checkout needs ES2020 browsers: Chrome and Edge 80+, Firefox 79+, Safari and iOS 14+.

## One-click 3DS

`silentPurchase({ handle3DS: true })` keeps running the 3DS challenge on checkout-web v2 for all orgs, including
orgs on Primer Checkout. Primer Checkout has no way to run 3DS for a payment our backend created. The v2 script is
loaded only when a challenge is needed. The decision and its evidence are in FFB-768.

## Known limitations

- The Apple Pay button size is checked in Chromium with a stubbed `ApplePaySession`, not yet on a device.
- Primer loads its translations (`chunks/en-GB.*.js` and the like) as a separate chunk. If that chunk fails to load,
  the field errors show Primer's message keys (`cardInvalid`, `expiryRequired`) instead of the text.
