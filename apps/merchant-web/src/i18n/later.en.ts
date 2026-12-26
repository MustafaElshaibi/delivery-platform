/** English texts of orders for a later time (T-ORDER-011). `later.ar.ts` provides the same keys. */
export const laterEn = {
  badge: 'For later',
  window: (day: string, from: string, to: string) => `${day}, ${from}–${to}`,
  startBy: (time: string) => `Start by ${time}`,
  startNotYet: (time: string) =>
    `You can start after ${time}. Until then the customer can still cancel.`,
  upcomingTitle: (n: number) => `Upcoming (${n})`,
  upcomingIntro:
    'Accepted orders for later, the earliest first. Each returns to the board when you can start it.',

  start: {
    title: (n: number) =>
      n === 1 ? 'Time to start cooking an order' : `Time to start cooking ${n} orders`,
  },
  cancelled: {
    title: (n: number) =>
      n === 1 ? 'A later order was cancelled' : `${n} later orders were cancelled`,
    by: {
      CUSTOMER: 'The customer cancelled it. Do not prepare it.',
      SUPPORT: 'Support cancelled it. Do not prepare it, or stop if you have started.',
    },
    view: 'View order',
    dismiss: 'Dismiss',
    dismissLabel: (ref: string) => `Dismiss the alert about order ${ref}`,
    viewLabel: (ref: string) => `View cancelled order ${ref}`,
  },

  settings: {
    title: 'Orders for later',
    intro: (days: number, minutes: number) =>
      `Customers choose a delivery window of ${minutes} minutes, up to ${days} days ahead. You accept each order soon after it arrives.`,
    offered: 'Customers can choose a later time at this branch.',
    unavailable: {
      OFF_IN_MARKET: 'Orders for later are not offered in your market yet.',
      STORE_TYPE_NOT_ALLOWED:
        'Orders for later are not offered to this kind of store in your market yet.',
      STOCK_COUNTED:
        'A branch that counts stock cannot take orders for later yet. Customers can still order for now.',
      SWITCHED_OFF:
        'Switched off. Customers can only order for now until you switch it on and save.',
      STORE_NOT_ACTIVE:
        'Switched on, but the branch is not active, so customers are offered no later time now.',
    } as Record<string, string>,
    enabled: 'Accept orders for later',
    notice: 'Shortest notice (minutes)',
    noticeHint: (market: number) =>
      `Empty: the market's ${market} minutes. A longer notice gives you more time, up to 1440 (24 hours). It is never shorter than preparation and travel.`,
    noticeRange: 'A whole number from 1 to 1440',
    perWindow: 'Orders per window',
    perWindowHint: (market: number) =>
      `Empty: the market's ${market}. A full window is no longer offered.`,
    perWindowRange: 'A whole number from 1 to 500',
    save: 'Save later-order settings',
    saved: 'Later-order settings saved.',
    switchOff: 'Switch off',
    on: 'On',
    off: 'Off',
    minutes: (n: number) => `${n} minutes`,
    marketValue: (value: string) => `${value} (the market's)`,
  },

  affected: {
    title: (n: number) =>
      n === 1 ? '1 later order is affected' : `${n} later orders are affected`,
    notCancelled:
      'Nothing is cancelled by itself. You are still expected to deliver these orders. To cancel any of them, contact support.',
    unchecked:
      'We could not check for later orders. Nothing is cancelled by itself: look at your upcoming orders, and contact support to cancel any.',
    uncheckedTitle: 'Later orders could not be checked',
    addClosure: 'Add the closure anyway',
    pause: 'Pause anyway',
    back: 'Go back',
    support: 'Contact support',
  },
};

export type LaterMessages = typeof laterEn;
