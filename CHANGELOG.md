# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2024-09-29

### Added

- Initial release of @funnelfox/billing SDK
- Modern JavaScript SDK for subscription payments with Primer integration
- Event-driven checkout management with `createCheckout()` API
- Dynamic price updates with `checkout.updatePrice()`
- Comprehensive error handling with custom error classes
- Full JSDoc type coverage and TypeScript definitions
- Automatic retry logic and timeout handling
- Legacy method support for backward compatibility
- Complete documentation and interactive demo

### Features

- **Clean API Design**: Simple initialization and fluent checkout creation
- **Event System**: Success, error, and status-change event handlers
- **State Management**: Internal state tracking without global variables
- **Error Recovery**: Robust error handling with retry mechanisms
- **Browser Support**: Compatible with all modern browsers
- **Build System**: UMD, ES modules, and minified distributions

## [0.2.0] - 2025-11-11

### 🚀 Features

- Added default skin for rendering the default checkout experience

### ⚙️ Refactors / Internal Changes

- Migrated entire codebase from JavaScript to TypeScript for improved type safety and maintainability
- Switched from Primer.io Universal Checkout to Primer Headless Checkout
  - `createCheckout` now uses Primer Headless Checkout internally

### ⚠️ Breaking Changes

- The SDK’s `createCheckout` API has changed due to the move to Headless Checkout
- TypeScript definitions are now included and required for integrations

## [0.2.1] - 2025-11-21

- eslint and build fixes

## [0.3.0] - 2025-11-27

- bug fixes

## [0.3.1] - 2025-11-27

- fix errors displaying for payment methods

## [0.3.2] - 2025-11-28

- fix container rendering

## [0.3.3] - 2025-11-28

- add initialization loader

## [0.4.0] - 2025-12-1

- move checkout initialization to constructor
- add `onInitialized` callback to checkout config

## [0.4.2] - 2025-12-2

- move checkout initialization to constructor
- add `onInitialized` callback to checkout config

## [0.4.3] - 2025-12-4

- fix styles

## [0.4.4] - 2025-12-4

- fix apple pay border-radius

## [0.4.5] - 2025-12-22

- export enum PaymentMethod
- support for customizing the display order of payment methods in the default skin via the paymentMethodOrder configuration option
- fix default skin behavior: open first payment method in accordion

## [0.4.6] - 2025-01-03

- fix default skin: first method should be expanded on init

## [0.5.0-beta.1] - 2025-12-22

- add ability to render payment methods through `initMethod()`
- add `silentPurchase()` method

## [0.5.0-beta.2] - 2025-12-26

- fixed types export `Billing.initMethod`, `PaymentMethod`

## [0.5.0-beta.3] - 2025-01-06

- fixed types export
- increase default checkout initialization time
- hide card fields until renderSuccess
- cache clientSession for `initMethod`

## [0.5.0-beta.4] - 2025-01-08

- remove card elements on Payment Success
- fix cache clientSession for `initMethod`
- disable card fields & payment buttons on payment process

## [0.5.0] - 2025-01-12

- hide loader on default skin when methods available
- automatic dynamically loading Primer via script/CSS injection

## [0.5.1] - 2025-01-12

- fix paypal error by caching primer headless

## [0.5.2] - 2025-01-13

- fix destroying issues
- add option onPaymentStarted to initMethod

## [0.5.3] - 2025-01-13

- default skin clear own container

## [0.5.4] - 2025-01-16

- iniMethod create headless checkouts in order
- clientSession cache fix
- improve examples
- add option onAvaialbleMethods to initMethod

## [0.5.5] - 2025-01-19

- fix cardholder name input
- make initMethod callbacks optional

## [0.5.6] - 2025-01-21

- fix default skin apple pay and google pay labels color
- add X-SDK-Version header to requests

## [0.5.7] - 2025-01-27

- add stripe radar session
- render image on error for analytics
- add ability to pass metadata on updateClientSession
- display error badge if createCheckout fails

## [0.5.8] - 2025-01-29

- default styles for wallet buttons created with initMethod

## [0.5.9] - 2025-02-03

- add paymentFlow default option for paypal

## [0.6.0] - 2025-02-10

- add getAvailablePaymentMethods
- fix render image on error for initMethod

## [0.6.1] - 2025-02-23

- fix of lose of prefer vault option after getAvailableMethods

## [0.6.2] - 2025-02-23

- prevent primer payment request after checkout destroy
- change google pay icon in default skin
- add Primer types

## [0.6.3] - 2025-02-23

- add apple pay email props by deature flag
- fix PURCHASE_CANCELLED event

## [0.6.4] - 2025-04-10

- add email option to card checkout
- add card fields visibility config from createSession
- fix Apple Pay billing settings merging

## [0.6.7] - 2025-04-20

- fix submitting and validating email field

## [0.7.0] - 2026-04-20

- Added country selector and postal code support for card checkout with backend-driven visibility overrides.

## [0.7.1] - 2026-04-28

- Added Airwallex Risk Library fingerprint

## [0.8.0] - 2026-05-15

- Added щptional SDK unhandled error telemetry, enabled via `sdk_telemetry_enabled` from `createClientSession`
- Fixed `updatePrice` now refreshes the Primer client session correctly
- Payment method buttons are disabled while the client session is refreshing

## [0.8.1] - 2026-06-08

- Update docs

## [0.9.0] - 2026-07-17

- Added Stripe direct integration: `Billing.stripe.createCardForm`, `Billing.stripe.purchaseWallet` (Apple Pay / Google Pay), `Billing.stripe.getAvailableWallet`, `Billing.stripe.getAvailablePaymentMethods`
- Added dynamic tax support for Primer and Stripe flows: session tax estimate on mount, live recalculation on country/postal change, `onTaxChange`/`onTaxError` callbacks, tax summary in the card skin (shown only when tax is added on top and non-zero)
- Added `apple_pay_recurring_payment_request` and `is_link_enabled` session options support for Stripe wallets
- Stripe 3DS is now completed with `handleNextAction` (fixes free-trial SetupIntent flows)
- Session creation extracted into a shared cached service; failed session responses are no longer cached forever, and paid orders are evicted after purchase so a repeat purchase creates a fresh order
- Fixed the Apple Pay sheet not opening in Safari: `getAvailableWallet` now prewarms the payment sheet so `purchaseWallet` can open it directly in the click handler
- Fixed `purchaseWallet` hanging forever when a 3DS challenge failed
- Fixed tax recalculation races and stale tax calculations being attached to payments for a different address

## [0.9.1] - 2026-07-28

- Tax lines are no longer rendered by the SDK; the host re-renders its own prices from `onTaxChange`
- Stripe card form honors the org's country selector and postal code visibility regardless of tax

## [0.9.2] - 2026-10-08

- `Billing.initMethod` now accepts `onTaxChange` / `onTaxError` / `onTaxPending`, reporting the session tax estimate on mount and every country/postal recalculation
- `Billing.stripe.purchaseWallet` now accepts `onTaxChange`, reporting the tax the wallet sheet authorizes
- `TaxInfo` now carries `taxBehavior` (`'inclusive' | 'exclusive'`, `undefined` when unknown) from the session/recalculation `tax_behavior`, so hosts can pick the right disclaimer without comparing amounts themselves; `taxAmount` is now the tax to show the buyer and reports `tax_inclusive_amount` for inclusive pricing
- Primer card fields report validation errors like Stripe Elements instead of only after the first submit: an incomplete value is shown once the buyer leaves the field and hidden again while they retype it, an impossible card number is shown while typing, and empty fields wait for submit
- Card form error text is styled like Stripe Elements: `#df1b41`, 15px, 8px below the field

## [0.10.0] - 2026-10-16

- Payment failures carry the billing decline code: errors passed to `onPaymentFail` (and `APIError` for a failed checkout) now have `declineCode` and `declineCodeSource` (`'primer' | 'stripe' | 'adyen'`), so funnels can tell "insufficient funds" apart from a generic failure. Stripe 3DS (`handleNextAction`) card declines are mapped client-side with the same uppercase codes the backend uses

## [0.10.1] - 2026-10-16

- `TaxInfo` now carries `taxRate` (the provider's percentage, e.g. `21` or `8.875`) and `taxBreakdown` (per-jurisdiction `amount`, `percentage`, `inclusive`, `taxType`, `country`, `subdivision`, `taxabilityReason`) from the session/recalculation `tax_breakdown`, so hosts can show the exact rate instead of deriving it from rounded minor units (21% NL VAT no longer shows as 20.94%). Both are omitted when the backend sends no breakdown

## [0.11.0] - 2026-10-21

- Added support for all Apple Pay button types (`applePay.buttonType`), including `'continue'`, via the SDK's own `ApplePayButtonType` union. The legacy 7 values render through Primer as before; newer values cannot be rendered by WebKit through Primer v2's CSS approach, so the SDK overlays Apple's official `<apple-pay-button>` element over the hidden Primer button and forwards clicks; the payment flow stays fully Primer-driven. Falls back to Primer's own button if Apple's SDK script fails to load. (PRD-1426)

## [0.12.0] - 2026-10-23

- The Apple Pay button now defaults to `'continue'` ("Continue with Apple Pay") instead of Primer's `plain`, in both the default skin and custom skins. Pass `applePay.buttonType` to keep another type, e.g. `'plain'` for the previous look
- `applePay` options passed to `createCheckout` now take priority over the default skin's, so `buttonStyle` and `buttonType` are no longer replaced by the skin defaults

## [0.13.0] - 2026-10-28

- `silentPurchase()` gains an opt-in detailed mode: pass `handle3DS: true` and it runs the Primer 3DS challenge when the bank asks for one (the one-click response carries an `action_required_token`), calls `resume_payment`, and resolves with a `OneClickResult` (`outcome`, `orderId`, `threeDSChallenged`, decline fields, `error`, `failedRequest`) instead of a boolean. Outcomes: `succeeded`, `declined`, `3ds_failed`, `3ds_abandoned`, `error`, `processing`, `already_purchased`. In this mode the promise rejects only with `ValidationError` on empty `orgId`/`baseUrl`/`priceId`/`externalId`
- Detailed mode hooks: `onThreeDSStart({ orderId })` fires once before the challenge, `onThreeDSEnd({ result })` fires exactly once afterwards with `passed`, `failed`, `abandoned` or `error`. `threeDSTimeoutMs` (default 10 minutes) gives up on an unanswered challenge (`3ds_abandoned`); if it runs out before the challenge is shown, the result is `error` (with `failedRequest: 'create_client_session'` when that request was still pending)
- In detailed mode `one_click` and `resume_payment` are sent exactly once: no retries and no client timeout. Keep the purchase button disabled until the promise resolves; a second call for the same customer while one is running resolves `error` without a request
- New optional CIT options `initiationType`, `citCardNetworks` and `citGooglePayPanOnly`, sent as `initiation_type`, `cit_card_networks` and `cit_google_pay_pan_only` only when set, in both modes
- Legacy `silentPurchase()` (no `handle3DS`) is unchanged: same request body, same `true`/`false` results, same retries and errors, and it never runs 3DS. With `initiationType: 'cit'` it logs a warning, because CIT can trigger a 3DS challenge that only detailed mode handles
- To show the challenge, detailed mode opens one extra checkout session for the customer and price point (`create_client_session`). Each challenged one-click therefore creates one additional order in `session_created` status, which counts as a checkout session in session-based conversion metrics. Purchases without a challenge are not affected

## [0.13.1] - 2026-10-29

- Card form: the Expiration date and Security code columns share grid rows and are always the same width, so their inputs stay on one line when one label wraps on a narrow checkout, and an error under one input no longer shrinks the other column. Before, the columns were sized by their content, and a wrapped "Expiration date" label or a CVV error pushed the expiry input down. (FFB-586)

## [0.13.2] - 2026-11-02

- `silentPurchase({ handle3DS: true })` no longer reports frictionless 3DS as a challenge. With processor 3DS Primer opens the processor's 3DS page in an overlay and cannot tell a frictionless check from a challenge, so the overlay now stays invisible for the first 6 seconds of the 3DS step. A check that finishes in that time (frictionless checks took 4-5 s on the Primer sandbox) shows nothing, fires no `onThreeDSStart`/`onThreeDSEnd` and resolves with `threeDSChallenged: false`; a decline from `resume_payment` after it is `declined`, not `3ds_failed`. A Primer error in that time still resolves `3ds_failed`, and Primer's close error `3ds_abandoned`, with `threeDSChallenged: false`. `threeDSTimeoutMs` restarts when the overlay is shown, so a value below 6 seconds no longer turns every 3DS into `error`. Otherwise the overlay is shown, `onThreeDSStart` fires at that moment and `threeDSChallenged` is `true`. A real challenge therefore appears up to 6 seconds after the 3DS step starts, and a failure before the overlay is shown (e.g. `create_client_session`) no longer fires the hooks. (FFB-758)
- In detailed mode each call sends a random UUID v4 as `idempotency_key` with `one_click` and retries it with the same key on a network error, a 25-second timeout, an empty or unparseable response, HTTP 5xx and 400 `idempotency_key_in_progress`: up to 3 retries after 1, 2 and 4 seconds. Other 4xx responses and 429 are not retried, and `resume_payment` is still sent exactly once. When the retries run out the first charge may have gone through, so the result is `outcome: 'processing'` with `orderId: null`, `error` and `failedRequest: 'one_click'`: do not start a new payment on it. Without `crypto` in the browser no key is sent and `one_click` is sent once, as before. The retry is safe only against a backend that supports the key (FFB-757); an older backend ignores the field. Legacy `silentPurchase()` is unchanged. (FFB-758)
- The error classes (`FunnefoxSDKError`, `ValidationError`, `APIError`, `PrimerError`, `CheckoutError`, `ConfigurationError`, `NetworkError`) are declared as classes in the TypeScript definitions, so `error instanceof PrimerError` type-checks. They were already exported at runtime. (FFB-758)
- `silentPurchase({ handle3DS: true })` reports a 3DS challenge at most once per call. If Primer reported a successful tokenization twice, the second one started another reveal timer and `onThreeDSStart` fired twice; it is now refused with `handleFailure()`, as a tokenization after the run settled already was. (FUN-1594)
- Apple Pay: a second tap while the payment sheet is opening is ignored, so one purchase no longer reports two starts. (FFB-631)

## [0.14.0] - 2026-11-12

- New `Billing.mountWalletUpsell(container, options)`: a one-click upsell for buyers who paid with Apple Pay or Google Pay, confirmed in the wallet sheet and charged with that fresh wallet payment as a customer-initiated payment. Call it when the upsell screen loads; it prepares the wallet session (`one_click_wallet_session`), checks that the device can show the buyer's wallet and mounts Primer's native button. Mount results `mounted`, `not_wallet`, `wallet_unavailable`, `error`; `onResult` once per attempt with the `silentPurchase({ handle3DS: true })` outcomes plus `cancelled` (sheet closed, nothing charged, the button stays active). 3DS, idempotency keys and retries as in `silentPurchase({ handle3DS: true })`. The SDK ignores double taps, keeps the session alive until the tap and retries once on an invalid session when the amount is unchanged. Needs the backend with `one_click_wallet_session` (pay-backend FFB-836). (FFB-829)
- `citGooglePayPanOnly` is deprecated and no longer sent: the backend ignores it, and a saved Google Pay token is never charged as CIT. Use `mountWalletUpsell` for wallet buyers. (FFB-829)

## [0.15.0] - 2026-11-26

- `Billing.initMethod` returns `InitializedPaymentMethod`: the handle now has `updatePrice(newPriceId, clientMetadata?, displayLocale?)`, which moves the mounted method to another price point without remounting (delegates to `CheckoutInstance.updatePrice`). (PAY-527)
- `initMethod` and `CheckoutConfig` take an optional `sessionScope`, which becomes part of the client session cache key. Methods mounted with the same price point and customer share one session and one order unless their `sessionScope` differs; `updatePrice` on one of them moves that shared order. Pass a distinct `sessionScope` per method handle that can change price independently, or call `updatePrice` on every handle that shares the scope. (PAY-527)
- `updatePrice` calls run one after another in call order per order, across every handle that shares it, so after rapid plan switches the order ends on the last requested price and each handle's `priceId` matches it. A failed call does not block the next one. (PAY-527)
- `onTaxPending` fires only when a tax recalculation will actually run (an order and a country are known); a scheduled recalculation that is dropped because the country was cleared re-emits the last tax info instead of leaving the host pending. (PAY-527)
- `updatePrice` and `destroy` drop only this checkout's cached client session instead of the whole cache, so checkouts with another `sessionScope` keep theirs. (PAY-527)
- `TaxInfo` now carries `updateTotalInFunnel` from the session and recalculation `update_total_in_funnel`, in every `onTaxChange` (Primer, Stripe card form, wallet). It tells the host whether the funnel shows prices with tax (`amountTotal`) or the base price; the SDK passes Billing's value as is and omits it when Billing does not send it. (PAY-465)
- `displayCurrency` / `displayCountry` options in `createCheckout`, `initMethod`, `createClientSession` and the Stripe forms: Billing charges the currency the page showed when the price point offers it. `silentPurchase` and `mountWalletUpsell` take `displayCurrency`, `updatePrice` takes a `displayLocale` argument. Malformed codes are dropped with a warning. (FFB-805)
- A 429 with `Retry-After` now waits that long (up to 10 s) before retrying; other errors keep the 1 s / 2 s backoff. `APIError.retryAfterMs` carries the wait. (FFB-883)
- Card form: the country select takes the label's color instead of iOS system blue. (FFB-868)
- Primer Web SDK 2.59.10 (was 2.57.3): Apple Pay and Google Pay sheets no longer show IDR and RSD amounts 100x too high. The charged amount was not affected. (FFB-996)

## [0.16.0] - 2026-11-30

- New `Billing.createMethodGroup(options)` for several payment methods of one checkout (for example card, Apple Pay, Google Pay and PayPal next to one plan picker). It takes the `initMethod` options without the per-method callbacks and returns a group with `initMethod(method, element, options)` (per-method callbacks and button options: `style`, `card`, `applePay`, `googlePay`, `paypal`), `updatePrice(priceId, clientMetadata?, displayLocale?)` and `destroy()`. Methods mounted through the group share one client session and one order; each keeps its own Primer instance and its own payment callbacks. A plan switch sends one `update_client_session` and one `recalculate_tax` for the whole group instead of one per method, with the address entered in the card form (else the detected country), and every method gets `onTaxChange` / `onTaxError`. `updatePrice` on any handle of the group does the same as `group.updatePrice`; a repeated call for the price the group is already on sends nothing. A recalculation started for a previous price is not reported. `Billing.initMethod` is unchanged. (PAY-527)

## [0.17.0] - 2026-12-02

- Payment failures carry the Billing order id: `APIError.orderId` is set from `create_payment` / `resume_payment` responses with `checkout_status` `failed` or `cancelled`, and errors passed to `onPaymentFail` have `orderId`. A retry after a decline runs on a new Billing order, so the failure reports the order of that attempt; `getStatus().orderId` is unchanged. A failed 3DS resume reports the order being resumed when the response has none. (PAY-575)
- `onPaymentStarted` gets a second argument `{ orderId }`: the checkout's current Billing order, as in `getStatus().orderId` (on a retry after a decline, Billing creates the new order during the payment, and the failure or success reports it). Listeners that take only the payment method keep working. (PAY-575)

## [0.17.1] - 2026-12-02

- Stripe.js is no longer downloaded when the SDK is imported: it loads only once a client session returns a Stripe key. Checkouts and funnels without Stripe stop requesting `js.stripe.com` and opening Stripe's `m.stripe.network` frame (~258 kB on every page). On Stripe checkouts the script now starts loading after the client session instead of with the page. (FFB-647)
- One-click 3DS: when `threeDSTimeoutMs` runs out on a native Primer 3DS challenge (`3DS_AUTHENTICATION`), the bank window now closes together with the switch to the fallback. Before, it stayed on top of the page with no way to close it, and only a reload helped. (FFB-864)

## [0.18.0] - 2026-12-04

- New entry `@funnelfox/billing/cdn` with the same exports and types as `@funnelfox/billing`: it loads the SDK from `https://cdn.fnlfx.com/funnelfox-billing/<major>/index.js`, so minor and patch releases reach apps that use it without a package bump once the **Switch CDN version** workflow points `<major>/` to them. Under Node (SSR) it resolves to the bundled SDK. The root entry is unchanged. Every release is also uploaded to `funnelfox-billing/<version>/` on the CDN. (PAY-582)
- `TaxInfo` now carries `recurringAmountTotal` and `recurringTaxAmount` from Billing's `recurring_amount_total` and `recurring_tax_amount`, in every `onTaxChange` (Primer, Stripe card form, wallet, method group): the regular charge after any trial or intro with tax on top, and that tax. Billing reports them for trial plans too, where `amountTotal` is the first payment (0 for a free trial), so the host can show a trial plan's regular price with tax. Omitted when Billing does not send them. (PAY-465)

## [0.19.0] - 2026-12-17

- Checkout templates: `createCheckout({ template: 'express' | 'wallet-first' | 'tiles', theme })` with theme tokens (accent colour, light/dark, radius, amount on the pay button). Classic stays as it is. (FFB-1279)
- `texts` and `locale` options: every text of the built-in checkout and the card form can be replaced (English by default), and `locale` formats the amount on the pay button, names countries in the country list and is passed to Primer. `initMethod` and `createMethodGroup` take both for the card form. Both work on checkout-web v2 and on Primer Checkout sessions, where the hosted card inputs get the placeholders and aria labels. Without them nothing changes. (FFB-1279)
- `createCheckout` takes the `initMethod` payment callbacks (`onPaymentStarted`, `onPaymentFail`, `onPaymentCancel`, `onLoaderChange`, `onMethodsAvailable`, `onRenderError`), and their events are in the `on()` types. (FFB-1279)
- `CheckoutInstance.setDisabled(disabled)` blocks and unblocks every payment method of a `createCheckout` checkout. (FFB-1279)
- `checkout.setTexts(texts)` replaces texts of a template checkout while it is shown, e.g. a pay button text with a price that changed; keys left out keep their value. (FFB-1279)
- `renderCheckoutTemplatePreview` draws a template without a session or Primer, for builders; its wallet stand-ins show the text of the Apple Pay and Google Pay button type the checkout gets (`applePay`, `googlePay`). Tiles show the logo of each payment method. (FFB-1279)
- Checkout runs on Primer Checkout (`@primer-io/primer-js`) when the client session says `primer_sdk: 'checkout'`; other sessions keep checkout-web v2. Same `createCheckout` / `Billing.initMethod` calls, callbacks and events. Details: [docs/primer-checkout.md](./docs/primer-checkout.md)
  - Primer Checkout (`@primer-io/primer-js` 1.13.2, a new pinned dependency) is imported only for a `checkout` session and always from the integrator's host: bundlers serve it as a lazy chunk, and the `<script>` build loads it from `dist/primer-js/` next to the SDK file, so the whole `dist/` folder has to be served; `@funnelfox/billing/cdn` loads it from `primer-js-1.13.2/` next to the SDK on the CDN. No third-party CDN and no CSP change. A failed load ends in `Failed to load Primer Checkout from <url>` (FFB-775)
  - One hidden `<primer-checkout>` per client session; payment methods render through `<primer-provider>` in their containers
  - The payment attempt is approved through `/v1/checkout/approve_payment`; Primer creates the payment and runs 3DS. Success syncs the order through `/v1/checkout/order_status` first, failures read the decline from it (`declineCode`, `declineCodeSource`)
  - The card skin keeps its markup and own fields; number, expiry and CVV are Primer Checkout inputs styled by CSS tokens. Wallet buttons keep 54 px height and 28 px radius; PayPal's card button is turned off
- `createCheckout` no longer loads checkout-web v2 before the session: each Primer SDK is loaded once the session tells which one is used
- One-click 3DS (`silentPurchase({ handle3DS: true })`) keeps running on checkout-web v2 for every org (FFB-768)
- `getAvailablePaymentMethods` on a Primer Checkout org reads the methods from Primer Checkout and no longer loads checkout-web v2
- Primer Checkout: Apple Pay only where the browser has it natively (Safari, iOS), as with checkout-web v2, so Chrome keeps Google Pay
- `createCheckout` with custom `cardSelectors` and `paymentButtonSelectors` works again on both Primer SDKs. Since 0.3.3 the initialization loader replaced the container's content before the selectors were resolved, so the integrator's inputs were gone and the checkout threw "Required card input elements not found in container". The loader is now laid over the integrator's markup. On Primer Checkout only the closest common parent of the card fields and the submit button moves into `<primer-card-form>`, so wallet buttons next to the form stay where they are. (FFB-777)
- `create_payment` carries an `idempotency_key`, one per Pay press and the same on every resend of it, so a resend of a payment that is still processing gets the first answer back instead of cancelling it and failing on the spent token. Needs a backend that knows the key. (FFB-735)
- Legacy `silentPurchase()` (without `handle3DS`) sends an `idempotency_key` with `one_click`, one per call and the same on every retry of that call, so a slow charge that went through is not charged again when the SDK resends it. Browsers without `crypto` keep sending no key. (FFB-523)
- The amount on the pay button of the checkout templates is converted by ISO 4217 minor units, the units Billing sends, instead of the digits the browser's `Intl` shows. HUF, IDR, COP, PKR and a few other currencies showed 100 times the price there, IQD 1,000 times; the charge was always right. (FFB-1179)
- `one_click` with an idempotency key is also retried, with the same key, on `409` with the error code `idempotency_key_in_progress` or `lock_busy`: the backend now answers a request that is still being processed or a busy user lock with 409 instead of 400 or 500. The `400 idempotency_key_in_progress` retry stays for older backends. If every attempt got `lock_busy`, `silentPurchase({ handle3DS: true })` and the wallet upsell end as `error`, not `processing`, since the backend refused each one. (FFB-1169)
- `Retry-After` is honoured on `409` as well as `429` (same 10 s cap), and between `one_click` retries it only lengthens the usual 1/2/4 s pause. (FFB-1169)
- `mountWalletUpsell` takes `citCardNetworks`, sent with `one_click_wallet_session` as `cit_card_networks` only when set. Billing then mounts the wallet button only for a wallet whose card network is in the list; any other wallet gets `not_wallet`, so the upsell falls back to `silentPurchase`. The list only decides which wallets get the button and is independent of `silentPurchase`'s `citCardNetworks`, which on orgs with CIT by button asks for CIT: set them separately. Needs the backend with the network filter in `one_click_wallet_session`. (PAY-609)

## [0.19.1] - 2026-12-17

- One-click 3DS: a native challenge Primer opens in a 3DS scene left on the page by an earlier checkout (the paywall's) now counts as this run's challenge, so a failed challenge on an upsell ends as `3ds_failed` and the funnel opens its fallback form instead of getting `declined`. A timeout hides the bank window in that scene without removing the other checkout's root. (FFB-1117)

## [0.19.2] - 2026-12-17

- A payment method that fails to mount (e.g. Apple Pay on a domain it is not verified for) is left out of the built-in checkout and logged; the other methods stay usable. The checkout fails to load only when no method could be mounted. Before, one failed method replaced the whole checkout with the load error. (FFB-1279)
- The built-in checkout mounts only the methods of `paymentMethodOrder` (all available ones when it names none of them), so a method left out of the order no longer gets a hidden button. (FFB-1279)
- Checkout templates: the "Pay with card" button of `wallet-first` has the field background, so it stays readable in dark mode on a light page. (FFB-1279)

## [0.19.3] - 2026-12-18

- Checkout template preview (`renderCheckoutTemplatePreview`): the Apple Pay, Google Pay and PayPal stand-ins show the wallet wordmark after the words of the button type, like the real buttons, instead of plain text. The live checkout is unchanged. (FFB-1299)

## [0.19.4] - 2026-12-28

- Card payments on checkout-web v2 keep the loader on and the form disabled while 3DS runs, until Billing confirms the result or the shopper closes the 3DS window. Before, the loader went off as soon as Billing asked for 3DS, and the open form let the shopper press Continue again, which could cancel the payment in progress. (FFB-1343)
- Legacy checkout-web v2 checks Billing for up to 30 seconds on `processing` or after 30 seconds of silent 3DS. Primer's page-wide `THREE_DS_AUTH_FAILED` rejection only starts that check early for payments waiting on 3DS; it never fails or unlocks a payment on its own, so one checkout's 3DS failure cannot release another. If unresolved, the spinner stops and `onPending` / `onPaymentPending` reports the locked order. Use `checkOrderStatus()` rather than paying again. A host with no pending handler keeps the loader and the SDK keeps checking every 10 seconds for up to 3 minutes before the loader goes off (locks kept). A lost `resume_payment` answer goes to the same Billing check instead of failing the payment. So does a lost `create_payment` answer (every retry failed with a network error, timeout or 5xx): a payment that went through succeeds, and one Billing still reports as processing after 30 seconds fails with the error, on the same order, so paying again cannot charge twice. Billing cancellation returns `failed`; a recognized challenge close unlocks quietly. Primer Checkout's 15-minute monitoring is unchanged. (FFB-1343)
- One payment at a time on checkout-web v2: while a method pays, 3DS included, every other checkout on the page with the same order, client session or buyer (`customer.externalId`) is disabled — within one `createMethodGroup`, across separate groups (e.g. a funnel's card and wallets) and for bare `initMethod` — so Apple Pay or Google Pay can no longer cancel a card payment in progress. The status stays `processing` while the payment is sent, instead of going back to `ready`, and `updatePrice()` is refused until Billing answers, 3DS included. (FFB-1343)

## [Unreleased]

- A Primer Checkout session no longer fails when the Primer Checkout module is missing next to a self-hosted SDK script. The `<script>` build loads the copy of its release from the FunnelFox CDN; when that fails too, in the other builds, or after 20 seconds, the checkout runs on checkout-web v2 with the same session, without iDEAL, until the page is reloaded. Both cases log a console warning and send one load report (`outcome=fallback`). A buyer who has just come back from a bank's page still gets the load error, so the payment is not made twice. A failed script or stylesheet no longer blocks the next attempt to load it. Loading checkout-web v2 is given up on after 30 seconds, for every org, so a connection that hangs ends in an error and the next attempt loads it again. Destroying a method group while Primer Checkout is loading now rejects its pending `initMethod` calls with a `CheckoutError` instead of rendering a dead button. Releases reach the CDN before npm. (FFB-1323)
- On checkout-web v2, for every checkout and not only the fallback one, checkouts that share a client session (same price point and customer, `sessionScope` not set) no longer share one Primer headless checkout: each shows its own buttons and gets the callbacks of its own payments. Before, the second one could become ready without buttons. A checkout-web v2 stylesheet that failed to load is requested again by the next checkout, also when the script itself had loaded. So a stylesheet that can never load (blocked by CSP `style-src` or an ad blocker) now fails every checkout-web v2 checkout, wallet upsell and one-click 3DS, unless Primer is already loaded on the page, each after up to 30 seconds if the request hangs; before, only the first one failed. Allow `https://sdk.primer.io` in `style-src`. (FFB-1323)
- iDEAL (`ADYEN_IDEAL`) through Primer, on checkout-web v2 and on Primer Checkout. The built-in skins and templates have a container for it; with `paymentButtonSelectors` it is offered only when `ideal` is passed, so existing integrations do not change. New text `payWithIdeal`, also taken from the `texts` of `initMethod` and `createMethodGroup`. A method the session does not offer rejects `initMethod` with the new `PaymentMethodUnavailableError` (a `PrimerError`), without a crash report. A pending tax recalculation lands before the payment, as for cards, and a click Primer fails to start ends with `purchase-failure`. The template preview draws it as the iDEAL button. (FFB-1210)
- Primer Checkout now offers iDEAL: it gets a return URL (new option `returnUrl`, by default the page address without its hash), without which Primer dropped iDEAL and other redirect methods from the list. A buyer Primer sends to the bank's page in the whole tab (mobile, in-app browsers) comes back to that URL; the checkout created there finishes the payment and reports the order the buyer paid instead of starting over; in a method group the iDEAL method does it, and the other methods cannot start a payment until that order settles. Closing the bank's popup after the payment started ends like on checkout-web v2: a short order check, then `success`, the decline, or `purchase-failure` with `paymentNotCompleted` instead of `purchase-cancelled`. Primer refuses any further payment in a session whose payment waits at the bank, so before `paymentNotCompleted` the checkout moves to a new client session (a new order) in place, and the buyer pays again with any method on the same page. The return resumes only the payment its saved order sent to the bank, the saved order is dropped only by the attempt that saved it, a pending order keeps the return for the next reload until it settles, and a payment Primer cancels while resuming is settled from Billing right away. After a paid return the other methods of this page's session take no payment. The browser's Back button on the bank's page is handled like a closed popup when it restores the checkout page as it was. If Billing does not answer after the popup was closed, the order is reported as pending instead of not completed. One iDEAL payment at a time goes to the bank from a page: with several independent checkouts on it, iDEAL of the others is refused with `purchase-failure` until that attempt ends and Primer can no longer leave for the bank. A payment started while the previous one of the same method is still being checked is refused too. `returnUrl` also works in `Billing.initMethod` and `createMethodGroup`. When Billing refuses an iDEAL payment, the bank window Primer has already opened and its dialog over the page are closed. (FFB-1322)
- iDEAL on checkout-web v2: closing the bank's popup without paying ends the attempt with `purchase-failure` and the new text `paymentNotCompleted`, after a short order check (5 polls, 2 s apart) so a payment finished just before the close is reported as `success` and a declined one with its decline. The checkout and the other methods of its group stay locked until the check ends; a return through the bank's page during the check wins over it, and one after it is ignored. While the buyer is at the bank `onPending` is held back for about 3.5 minutes and the loader stays on. The buyer can pay again only with Billing's `redirect_payment_retry` on for the org. (FFB-1260)
