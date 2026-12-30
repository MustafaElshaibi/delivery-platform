/** Claims for wrong or missing items of this branch (T-PAYMENT-009). */
export const claimsEn = {
  tab: 'Item claims',
  intro:
    'Items customers reported as wrong or missing in delivered orders. Answer each one; the platform decides. Not answering does not stop the decision.',
  none: 'No claims.',
  loadMore: 'Load more',
  order: 'Order',
  kind: { WRONG: 'Wrong item', MISSING: 'Missing item' } as Record<string, string>,
  status: {
    OPEN: 'Open',
    REPLACEMENT_OFFERED: 'Replacement offered',
    REPLACEMENT_ACCEPTED: 'Replacement accepted: send it',
    PROPOSED: 'Being decided',
    DECIDED: 'Decided',
    REPLACED: 'Item replaced',
  } as Record<string, string>,
  note: 'Customer’s note',
  photo: 'Open the photo',
  answerBy: 'Answer by',
  yourAnswer: 'Your answer',
  response: {
    AGREE: 'We agree',
    DISAGREE: 'We disagree',
    UNSURE: 'We are not sure',
  } as Record<string, string>,
  answerNote: 'Note (optional)',
  send: 'Send answer',
  result: {
    STORE_AT_FAULT: 'Decided: the store is at fault',
    PLATFORM_AT_FAULT: 'Decided: the platform is at fault',
    NOT_PROVED: 'Decided: not proved',
    CAUSE_UNKNOWN: 'Decided: cause unknown',
  } as Record<string, string>,
  storeDebit: 'Taken from your settlement',
  replacement: {
    title: 'Send the item instead',
    help: 'Offer to send the item yourselves instead of a refund. The customer chooses. This can be offered once.',
    offer: 'Offer a replacement',
    note: 'Message (optional)',
    withdraw: 'Withdraw the offer',
    waiting: 'Offered, waiting for the customer',
    accepted: 'The customer accepted. Send the item.',
    declined: 'The customer declined.',
    DELIVERED: 'The item was delivered.',
    NOT_DELIVERED: 'The item was not delivered.',
    WITHDRAWN: 'The offer was withdrawn.',
  },
};

export const claimErrorsEn = {
  CLAIM_NOT_FOUND: 'This claim does not exist.',
  CLAIM_STATE_CONFLICT: 'The claim no longer allows this. Reload the page.',
  CLAIM_ALREADY_ANSWERED: 'This claim was already answered.',
  REPLACEMENT_ALREADY_OFFERED: 'A replacement was already offered.',
};
