// Orders whose payment is being settled. A method group renders one checkout instance per method, all paying the
// same order, so while one of them settles a payment the others must not start a second one.
const blockedOrders = new Set<string>();

export function blockOrder(orderId: string): void {
  blockedOrders.add(orderId);
}

export function unblockOrder(orderId: string): void {
  blockedOrders.delete(orderId);
}

export function isOrderBlocked(orderId: string | null | undefined): boolean {
  return !!orderId && blockedOrders.has(orderId);
}
