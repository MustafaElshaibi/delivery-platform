/** English texts of orders for a later time (T-ORDER-011). `later.ar.ts` provides the same keys. */
export const laterEn = {
  window: (day: string, from: string, to: string) => `${day}, ${from}–${to}`,
  badge: 'For later',
  deliveryWindow: 'Delivery window',
  cancelUntil: 'Customer can cancel until',
  onlyLater: 'Later orders only',
  allowType: 'Orders for later',
  allowTypeIn: (market: string) => `Orders for later in ${market}`,

  attention: {
    title: 'Later orders needing attention',
    intro:
      'Times are the store city’s. Nothing is changed by itself: call the store, and cancel on the order page when it cannot be delivered.',
    problem: 'Problem',
    startBy: 'Start by',
    phone: 'Store phone',
    noPhone: 'No phone saved',
    truncated: 'Only some of these orders are listed.',
    issues: {
      UNANSWERED: 'The store has not answered',
      NOT_STARTED: 'Cooking has not started',
      NO_COURIER: 'No courier yet',
      STORE_UNAVAILABLE: 'The store is closed or paused for this window',
    } as Record<string, string>,
  },

  store: {
    open: 'Later orders',
    title: (name: string) => `Orders for later: ${name}`,
    readOnly: 'The store sets these in its portal.',
    state: 'Now',
    offered: 'Customers can choose a later time.',
    unavailable: {
      OFF_IN_MARKET: 'Not offered: switched off in the market (policy “Orders for later”).',
      STORE_TYPE_NOT_ALLOWED: 'Not offered: this kind of store is not allowed in the market.',
      STOCK_COUNTED: 'Not offered: a branch that counts stock cannot take later orders yet.',
      SWITCHED_OFF: 'Not offered: the store has not switched it on.',
      STORE_NOT_ACTIVE: 'Not offered now: the branch is not active.',
    } as Record<string, string>,
    enabled: 'Switched on by the store',
    on: 'Yes',
    off: 'No',
    notice: 'Shortest notice',
    perWindow: 'Orders per window',
    minutes: (n: number) => `${n} minutes`,
    marketValue: (value: string) => `${value} (the market's)`,
    close: 'Close',
  },
};

export type LaterMessages = typeof laterEn;
