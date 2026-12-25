/**
 * English texts of courier hand-ins by order (T-SETTLEMENT-009). `cash-hand-ins.ar.ts` provides
 * every key.
 */
export const cashHandInErrorsEn = {
  HANDOVER_AMOUNT_MISMATCH:
    'The amount is not what is still open on the ticked orders. Check the amount and the orders.',
  CASH_ORDER_ALREADY_COVERED:
    'Someone recorded one of these orders meanwhile. The list was reloaded: check it again.',
  CASH_ORDER_NOT_ELIGIBLE: "One of the orders is not this courier's cash. Reload the page.",
  HANDOVER_SELF_RECORD: 'Someone other than the courier must record their cash.',
  HAND_IN_NOT_FOUND: 'This hand-in does not exist.',
  HAND_IN_NOT_DISPUTED: 'Only a disputed hand-in is reviewed.',
  HAND_IN_ALREADY_REVIEWED: 'This dispute was already reviewed. It was reloaded.',
};

export const cashHandInsEn = {
  title: 'Hand in by order',
  intro:
    'Tick the orders the courier is handing in now. The total is the sum of what is still open on them.',
  selectAll: 'Select all',
  order: 'Order',
  delivered: 'Delivered',
  collected: 'Collected',
  open: 'Still open',
  selectOrder: (order: string) => `Hand in order ${order}`,
  noOpen: 'Nothing is waiting to be handed in.',
  more: (shown: number, all: number) => `Showing the oldest ${shown} of ${all} orders.`,
  total: 'Total of the ticked orders',
  lessLabel: (currency: string) => `Brought less than the total (${currency}, optional)`,
  lessHint:
    'Only when the courier brought part of the newest ticked order. The rest of it stays open.',
  note: 'Note (optional)',
  record: 'Record hand-in',
  chooseOrders: 'Tick at least one order.',
  badAmount: 'Enter an amount above zero and not above the total.',
  recorded: 'The hand-in was recorded.',
  openReceipt: 'Open the receipt',
  history: 'Hand-ins',
  none: 'None recorded.',
  orders: (n: number) => `${n} ${n === 1 ? 'order' : 'orders'}`,
  confirmed: 'Confirmed by the courier',
  disputed: 'Disputed by the courier',
  disputedClaim: (amount: string) => `Disputed: the courier says ${amount}`,
  waiting: "Waiting for the courier's answer",
  notAsked: 'Recorded before couriers were asked',
  reviewed: 'Reviewed',
  receipt: {
    title: 'Cash receipt',
    number: 'Receipt number',
    date: 'Date',
    courier: 'Courier',
    receivedBy: 'Received by',
    total: 'Total received',
    covered: 'On this receipt',
    courierSignature: "Courier's signature",
    receiverSignature: "Receiver's signature",
    answer: "Courier's answer",
    courierNote: "Courier's note",
    financeNote: 'Finance note (not printed)',
    reviewNote: (who: string, note: string) => `Reviewed by ${who}: ${note}`,
    print: 'Print',
    back: "Back to the courier's cash",
  },
  attention: {
    title: 'Hand-ins to check',
    intro: (hours: number) =>
      `Disputed hand-ins, and hand-ins the courier has not answered for more than ${hours} h.`,
    none: 'Nothing to check.',
    note: 'What did you find?',
    markReviewed: 'Mark reviewed',
    reviewHint: 'This changes no money. A real error is corrected with a ledger adjustment.',
    ownRecord: 'You recorded this hand-in: someone else must review it.',
  },
};
