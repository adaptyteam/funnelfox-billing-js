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
        if (this.phase === 'submitted') void this.payment.check();
        else if (this.phase === 'collecting' || this.phase === 'hashing') {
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
    this.inputs.button.disabled = value || this.phase !== 'ready';
    this.inputs.cardholderName.disabled = this.inputs.button.disabled;
    if (this.inputs.emailAddress)
      this.inputs.emailAddress.disabled = this.inputs.button.disabled;
  }

  private press = (event: Event) => {
    event.preventDefault();
    if (this.disabled || this.phase !== 'ready') return;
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
    if (this.phase !== 'submitted' || !this.payment)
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
