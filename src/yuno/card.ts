import type APIClient from '../api-client';
import type {
  CardInputElementsWithButton,
  CardInputSelectors,
  CheckoutTexts,
} from '../types';
import type { Mount } from '../mount';
import { isValidEmail } from '../utils/validation';
import { withTimeout } from '../utils/helpers';
import { acquire, type Transaction, type Descriptor, type Field } from './sdk';
import { Payment, submissionHash, type Pair } from './payment';

const fields = [
  ['pan', 'cardNumber', 'cardNumberPlaceholder'],
  ['expiration', 'expiryDate', 'expiryPlaceholder'],
  ['cvv', 'cvv', 'cvvPlaceholder'],
] as const;
type Hooks = {
  start(): void;
  paymentEmail(value: string): string | undefined;
  loading(active: boolean): void;
  invalid(name: keyof CardInputSelectors, error: string | null): void;
  pending(): void;
  paused(): void;
  finish(result: 'cancelled' | 'failed' | 'succeeded'): void;
  ready(): void;
  unavailable(): void;
};
type Phase =
  | 'mounting'
  | 'ready'
  | 'starting'
  | 'collecting'
  | 'hashing'
  | 'submitted'
  | 'paused'
  | 'spent'
  | 'destroyed';
const stopped = () => new Error('Card request no longer active');

export class Card {
  private phase: Phase = 'mounting';
  private sdk: ReturnType<typeof acquire>;
  private tx?: Transaction;
  private unmount?: Promise<boolean>;
  private disabled = false;
  private valid = new Set<Field>();
  private slots = new Map<Field, HTMLElement>();
  private loading = false;
  private timer?: ReturnType<typeof setTimeout>;
  private ack?: (ok: boolean) => void;
  private payment?: Payment;
  private changedEmail?: string;
  private continuation?: Promise<void>;
  private opening = false;

  constructor(
    private client: APIClient,
    private mount: Mount,
    private config: Descriptor,
    private order: string,
    private inputs: CardInputElementsWithButton,
    private email: string,
    private texts: CheckoutTexts,
    private hooks: Hooks
  ) {}

  private assertLive() {
    this.mount.check(this.inputs.button);
    if (
      this.phase === 'destroyed' ||
      this.phase === 'spent' ||
      !this.inputs.button.isConnected
    )
      throw stopped();
  }

  private assertPayable() {
    this.assertLive();
    if (this.disabled || this.valid.size !== fields.length) throw stopped();
    for (const [field, name] of fields) {
      const slot = this.slots.get(field);
      if (!slot || slot.parentElement !== this.inputs[name]) throw stopped();
      this.mount.check(slot);
    }
  }

  private releaseLoader() {
    if (!this.loading) return;
    this.loading = false;
    this.hooks.loading(false);
  }

  async initialize() {
    this.sdk = acquire(this.config.public_key);
    this.inputs.button.type = 'button';
    this.inputs.button.disabled = true;
    await this.setup();
    this.inputs.button.addEventListener('click', this.press);
  }

  private async setup() {
    const client = await this.sdk.client;
    this.assertLive();
    this.valid.clear();
    this.slots.clear();
    const generation: { tx?: Transaction } = {};
    const tx = client.transaction({
      checkoutSession: this.config.checkout_session,
      countryCode: this.config.country_code,
      language: 'en',
      showStatusScreen: false,
      onStatus: event => {
        if (!generation.tx || generation.tx !== this.tx) return;
        if (this.phase === 'submitted' || this.phase === 'paused') {
          const closed =
            event?.status === 'PENDING' && event.substatus === 'USER_CANCEL';
          // Yuno does not say which window a cancellation belongs to, but it removes the open one right after it, and
          // shows a reopened one only once continuePayment() has resolved. So a cancellation that comes earlier
          // repeats the previous one, and any later one leaves the buyer with no window. This assumes that Yuno does not
          // repeat an old cancellation after continuePayment() has resolved: it would look like a new one, but ignoring
          // it could lock the form with no window open.
          if (closed) {
            if (!this.opening) this.pause();
          } else void this.payment.check();
        } else if (this.phase === 'collecting' || this.phase === 'hashing') {
          const status =
            event?.status === 'INTERNAL_ERROR'
              ? event.message?.code
              : event?.status;
          if (
            [
              'FORM_INVALID',
              'COLLECT_FAILED',
              'USER_CANCEL',
              'ERROR',
              'DECLINED',
            ].includes(status) ||
            event?.status === 'INTERNAL_ERROR'
          )
            void this.reset(status === 'USER_CANCEL');
        }
      },
      createPayment: pair => {
        const response = this.deliver(generation.tx, pair);
        void response.catch(() => undefined);
        return response;
      },
    });
    generation.tx = tx;
    this.tx = tx;
    this.unmount = undefined;
    this.assertLive();
    const deadline = Date.now() + 30000;
    const api = await withTimeout(tx.secureFields(), 30000);
    for (const [field, name, placeholder] of fields) {
      this.assertLive();
      const target = this.inputs[name];
      const slot = document.createElement('div');
      slot.id = target.id + '-secure';
      target.replaceChildren(slot);
      slot.setAttribute('role', 'group');
      const label =
        this.texts[
          field === 'pan'
            ? 'cardNumber'
            : field === 'expiration'
              ? 'expiryAria'
              : 'cvvAria'
        ];
      slot.setAttribute('aria-label', label);
      this.slots.set(field, slot);
      const mounted = api.create({
        name: field,
        options: {
          label,
          placeholder: this.texts[placeholder],
          onChange: event => {
            if (this.tx !== tx || !event) return;
            const valid = event.isDirty && !event.error;
            if (valid) this.valid.add(field);
            else this.valid.delete(field);
            if (event.isDirty)
              this.hooks.invalid(
                name,
                valid ? null : 'Please check this field'
              );
          },
        },
      });
      this.assertLive();
      if (document.getElementById(slot.id) !== slot) throw stopped();
      await withTimeout(
        Promise.resolve(mounted.mount('#' + slot.id)),
        deadline - Date.now()
      );
    }
    this.assertLive();
    this.phase = 'ready';
    this.setDisabled(this.disabled);
  }

  setDisabled(value: boolean) {
    this.disabled = value;
    const editable = !value && this.phase === 'ready';
    this.inputs.button.disabled =
      value || (this.phase !== 'ready' && this.phase !== 'paused');
    this.inputs.cardholderName.disabled = !editable;
    if (this.inputs.emailAddress) this.inputs.emailAddress.disabled = !editable;
  }

  // Yuno cannot cancel a payment that waits for the bank, so the buyer can only return to it.
  private pause() {
    if (this.phase !== 'submitted') return;
    this.phase = 'paused';
    this.slots.forEach(slot => slot.setAttribute('inert', ''));
    this.setDisabled(this.disabled);
    this.releaseLoader();
    // A loader listener can destroy the checkout.
    if (this.phase !== 'paused') return;
    this.hooks.paused();
    void this.payment.check();
  }

  /** False when a loader listener has ended the wait. */
  private waitForBank(): boolean {
    this.phase = 'submitted';
    this.setDisabled(this.disabled);
    this.loading = true;
    this.hooks.loading(true);
    if (this.phase !== 'submitted') return false;
    void this.payment.resume();
    return true;
  }

  private async reopenChallenge() {
    // The press can come from a loader or status listener: let the others hear about the pause first.
    await Promise.resolve();
    if (this.phase !== 'paused' || this.disabled) return;
    this.opening = true;
    if (!this.waitForBank()) return;
    let continuation = this.continuation;
    try {
      if (!continuation) {
        continuation = this.tx.continuePayment().finally(() => {
          this.continuation = undefined;
        });
        this.continuation = continuation;
      }
      await withTimeout(continuation, 30000);
      this.opening = false;
    } catch {
      this.opening = false;
      this.pause();
      // A continuation that only timed out can still open its window, with the button already given back.
      void continuation?.then(
        () => {
          if (this.phase === 'paused') this.waitForBank();
        },
        () => undefined
      );
    }
  }

  private press = (event: Event) => {
    event.preventDefault();
    if (this.disabled) return;
    if (this.phase === 'paused') {
      void this.reopenChallenge();
      return;
    }
    if (this.phase !== 'ready') return;
    this.phase = 'starting';
    this.setDisabled(this.disabled);
    const tx = this.tx;
    const holderName = this.inputs.cardholderName.value.trim();
    const email = this.inputs.emailAddress?.value.trim() ?? this.email;
    const validEmail = isValidEmail(email);
    this.hooks.invalid(
      'cardholderName',
      holderName ? null : this.texts.cardholderNameRequired
    );
    if (this.tx === tx && this.inputs.emailAddress)
      this.hooks.invalid(
        'emailAddress',
        validEmail ? null : this.texts.emailInvalid
      );
    for (const [field, name] of fields) {
      if (this.tx !== tx || this.phase !== 'starting') return;
      if (!this.valid.has(field))
        this.hooks.invalid(name, 'Please check this field');
    }
    if (this.tx !== tx || this.phase !== 'starting') return;
    if (
      !holderName ||
      !validEmail ||
      this.disabled ||
      this.valid.size !== fields.length
    ) {
      this.phase = 'ready';
      this.setDisabled(this.disabled);
      return;
    }
    this.changedEmail = this.hooks.paymentEmail(email);
    try {
      this.assertPayable();
      this.hooks.start();
      this.assertPayable();
      this.loading = true;
      this.hooks.loading(true);
      this.assertPayable();
      this.phase = 'collecting';
      this.timer = setTimeout(() => void this.reset(false), 30000);
      void Promise.resolve(
        tx.start({
          paymentMethod: { type: 'CARD', data: { card: { holderName } } },
        })
      ).catch(() => {
        if (this.tx === tx) void this.reset(false);
      });
    } catch {
      void this.reset(false);
    }
  };

  private deliver(tx: Transaction, pair: Pair) {
    if (!tx || this.tx !== tx || this.phase !== 'collecting')
      return Promise.reject(stopped());
    this.phase = 'hashing';
    clearTimeout(this.timer);
    return new Promise<void>((resolve, reject) => {
      this.ack = ok => {
        this.ack = undefined;
        clearTimeout(this.timer);
        if (ok) resolve();
        else reject(stopped());
      };
      this.timer = setTimeout(() => {
        this.ack?.(false);
        if (this.phase === 'hashing') void this.reset(false);
      }, 30000);
      void this.submit(tx, pair).catch(() => {
        if (this.tx === tx) void this.reset(false);
      });
    });
  }

  private async submit(tx: Transaction, pair: Pair) {
    const snapshot = {
      token: pair.token,
      checkout_session: pair.checkout_session,
    };
    const hash = await submissionHash(snapshot);
    if (this.tx !== tx || this.phase !== 'hashing') return;
    const payment = new Payment(
      this.client,
      {
        order_id: this.order,
        yuno_attempt_id: this.config.attempt_id,
        yuno_checkout_proof: this.config.checkout_proof,
        yuno_submission_hash: hash,
      },
      () => this.ack?.(true),
      () => this.hooks.pending(),
      result => {
        this.phase = 'spent';
        this.ack?.(false);
        this.config = undefined;
        this.setDisabled(this.disabled);
        this.hooks.finish(result);
        this.releaseLoader();
        void this.retire();
      }
    );
    this.assertPayable();
    this.mount.dispatch();
    this.phase = 'submitted';
    this.payment = payment;
    this.config = undefined;
    payment.submit(snapshot, this.changedEmail);
  }

  check() {
    if (
      (this.phase !== 'submitted' && this.phase !== 'paused') ||
      !this.payment
    )
      throw new Error('No payment is waiting for confirmation');
    return this.payment.check();
  }

  private retire() {
    clearTimeout(this.timer);
    this.ack?.(false);
    const tx = this.tx;
    this.tx = undefined;
    this.unmount ??= withTimeout(
      Promise.resolve().then(() => tx?.unmount()),
      30000
    ).then(
      () => true,
      () => false
    );
    return this.unmount;
  }

  private async reset(cancelled: boolean) {
    if (
      this.phase !== 'starting' &&
      this.phase !== 'collecting' &&
      this.phase !== 'hashing'
    )
      return;
    this.phase = 'mounting';
    const retired = this.retire();
    this.hooks.finish(cancelled ? 'cancelled' : 'failed');
    this.releaseLoader();
    if (!this.config) return;
    try {
      if (!(await retired)) throw stopped();
      this.assertLive();
      await this.setup();
      this.assertLive();
      this.hooks.ready();
    } catch {
      if (this.config) {
        void this.retire();
        this.hooks.unavailable();
      }
    }
  }

  async destroy() {
    this.phase = 'destroyed';
    this.inputs.button.removeEventListener('click', this.press);
    this.config = undefined;
    this.payment?.stop();
    const retired = this.retire();
    // Let every loader listener receive the acquisition before a reentrant destroy releases it.
    await Promise.resolve();
    this.releaseLoader();
    const safe = await retired;
    if (safe) this.sdk?.release();
    return safe;
  }
}
