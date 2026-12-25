import {
  normalizeDisplayCountry,
  normalizeDisplayCurrency,
} from './utils/display-locale';
import type { SessionParams } from './shared/services/session-service';
import { DEFAULTS } from './constants';

type Ref<T> = { deref(): T | undefined };
const Weak =
  typeof globalThis !== 'undefined' &&
  (
    globalThis as typeof globalThis & {
      WeakRef?: new <T extends object>(value: T) => Ref<T>;
    }
  ).WeakRef;
const mounts = new Set<Ref<Mount>>();
const attached = new WeakMap<Element, Set<Mount>>();

function selection(p: SessionParams) {
  return [
    p.orgId,
    (p.baseUrl || DEFAULTS.BASE_URL).replace(/\/$/, ''),
    p.region || DEFAULTS.REGION,
    p.externalId,
    p.email,
    p.priceId,
    p.countryCode,
    normalizeDisplayCurrency(p.displayCurrency),
    normalizeDisplayCountry(p.displayCountry),
  ];
}

export class Mount {
  private roots: Element[];
  private previous = new Set<Element>();
  private content?: Node[];
  private stripe = false;
  private ref?: Ref<Mount>;
  private intent: ReturnType<typeof selection>;
  private initiallyConnected: Element[];
  private revoked = false;
  private onRetire?: () => void;
  protectedRoot = false;
  private outstanding = 0;

  get dispatched() {
    return this.outstanding > 0;
  }

  constructor(roots: Element[], params: SessionParams, capable = false) {
    this.roots = [...new Set(roots)];
    this.initiallyConnected = this.roots.filter(node => node.isConnected);
    this.intent = selection(params);
    if (!Weak) return;
    const overlaps = this.overlaps();
    for (const owner of overlaps) {
      if (!owner.protectedRoot) continue;
      if (
        !owner.dispatched &&
        (roots[0] !== owner.roots[0] ||
          owner.intent.some((value, i) => value !== this.intent[i]))
      ) {
        owner.revoke();
      }
      throw new Error('Checkout container in use');
    }
    if (capable && overlaps.every(owner => owner.removed())) {
      this.protectedRoot = true;
      for (const owner of overlaps) owner.revoke();
    }
    this.ref = new Weak(this);
    mounts.add(this.ref);
    for (const root of this.roots) this.attach(root);
  }

  private attach(root: Element) {
    if (!attached.has(root)) attached.set(root, new Set());
    attached.get(root).add(this);
    for (let node = root.parentElement; node; node = node.parentElement)
      this.previous.add(node);
  }

  move(from: Element | null, to: Element) {
    attached.get(from)?.delete(this);
    this.roots = [
      ...new Set([to, ...this.roots.filter(root => root !== from)]),
    ];
    this.initiallyConnected = [
      ...this.initiallyConnected.filter(root => root !== from),
      to,
    ];
    this.attach(to);
  }

  private overlaps() {
    const matches: Mount[] = [];
    for (const ref of mounts) {
      const owner = ref.deref();
      if (!owner) mounts.delete(ref);
      else if (
        owner !== this &&
        this.roots.some(root =>
          owner.roots.some(
            node =>
              root.contains(node) ||
              node.contains(root) ||
              (!node.isConnected && owner.previous.has(root))
          )
        )
      )
        matches.push(owner);
    }
    return matches;
  }

  private removed() {
    return (
      !this.protectedRoot &&
      !this.dispatched &&
      this.content?.length &&
      !this.content.some(
        node => node.isConnected && this.roots.some(root => root.contains(node))
      )
    );
  }

  mounted(provider: 'primer' | 'stripe' = 'primer') {
    this.checkAttachment();
    this.content = [];
    for (const root of this.roots)
      this.content.push(...Array.from(root.childNodes));
    if (provider === 'stripe') {
      this.stripe = true;
      // Stripe forms have no destroy handle. Only a successful remount retires an idle form.
      for (const owner of this.overlaps())
        if (owner.stripe && owner.removed()) owner.revoke();
    }
  }

  watch(retire: () => void) {
    this.onRetire = retire;
  }

  private revoke() {
    if (this.revoked) return;
    this.revoked = true;
    this.onRetire?.();
    if (!this.protectedRoot) this.release();
  }

  private get detached() {
    return this.initiallyConnected.some(node => !node.isConnected);
  }

  checkAttachment() {
    this.check();
    if (this.detached) throw new Error('Checkout container replaced');
  }

  get active() {
    return (
      !this.revoked &&
      !(this.stripe && this.detached) &&
      (!this.protectedRoot || this.roots[0].isConnected) &&
      !this.overlaps().some(owner => owner.protectedRoot)
    );
  }

  check(target?: Element) {
    if (!this.active || (target && !this.roots[0].contains(target)))
      throw new Error('Checkout no longer active');
  }

  dispatch() {
    this.check();
    this.outstanding++;
    let settled = false;
    return () => {
      if (!settled) this.outstanding--;
      settled = true;
    };
  }

  release() {
    this.revoked = true;
    this.onRetire = undefined;
    mounts.delete(this.ref);
    for (const root of this.roots) attached.get(root)?.delete(this);
  }
}
