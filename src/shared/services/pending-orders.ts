// Orders whose payment Billing has not settled yet. A method group renders one checkout instance per method, all
// paying the same order, so a pending payment of one must hold back the others too.
const pendingOrders = new Set<string>();

export function markOrderPending(orderId: string): void {
  pendingOrders.add(orderId);
}

export function clearOrderPending(orderId: string): void {
  pendingOrders.delete(orderId);
}

export function isOrderPending(orderId: string | null | undefined): boolean {
  return !!orderId && pendingOrders.has(orderId);
}
