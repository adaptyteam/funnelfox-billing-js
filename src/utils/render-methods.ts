import { PaymentMethod } from '../enums';

/** The methods to mount: those of `order` when it names any available one, otherwise every available method. */
export function methodsToRender(
  available: PaymentMethod[],
  order?: PaymentMethod[]
): PaymentMethod[] {
  if (!order) {
    return available;
  }
  const ordered = available.filter(method => order.includes(method));
  return ordered.length ? ordered : available;
}

/**
 * Mounts every method; one that fails (e.g. Apple Pay on a domain it is not verified for) is left out and the
 * others stay usable. Rejects only when no method could be mounted.
 */
export async function renderEachMethod(
  methods: PaymentMethod[],
  render: (method: PaymentMethod) => Promise<unknown> | undefined
): Promise<void> {
  const results = await Promise.allSettled(methods.map(render));
  const failures = results.filter(
    (result): result is PromiseRejectedResult => result.status === 'rejected'
  );
  if (failures.length > 0 && failures.length === results.length) {
    throw failures[0].reason;
  }
  for (const failure of failures) {
    // eslint-disable-next-line no-console
    console.warn('Payment method left out of the checkout:', failure.reason);
  }
}
