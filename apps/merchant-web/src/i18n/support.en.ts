/** English texts of the support pages (T-SUPPORT-002). `support.ar.ts` mirrors them. */
export const supportEn = {
  link: 'Support',
  title: 'Support',
  intro:
    'The tickets you opened from this portal, and the replies from support. Opening a ticket does not change an order or a payment.',
  loadFailed: 'Could not load your tickets. Try again.',
  none: 'You have no support tickets.',
  loadMore: 'Show more',
  newTicket: 'New ticket',
  category: 'What is it about?',
  chooseCategory: 'Choose a category',
  subject: 'Subject',
  subjectRule: '3 to 140 characters.',
  message: 'Message',
  messageRule: 'Write a message of at most 4000 characters.',
  send: 'Send',
  aboutOrder: (ref: string) => `About order ${ref}`,
  removeOrder: 'Remove the order',
  askAboutOrder: 'Ask support about this order',
  number: (n: string) => `No. ${n}`,
  updated: (when: string) => `Last message ${when}`,
  back: 'All tickets',
  conversation: 'Conversation',
  you: 'You',
  support: 'Support',
  reply: 'Your reply',
  sendReply: 'Send reply',
  replyReopens: 'This ticket is resolved. Replying reopens it.',
  closed: 'This ticket is closed. Open a new one if you need help.',
  reopenExpired: 'It is too late to reopen this ticket. Open a new one.',
  categories: {
    ORDER: 'An order',
    DELIVERY: 'Delivery',
    PAYMENT: 'Payment',
    ACCOUNT: 'My account',
    MERCHANT: 'A store',
    COURIER: 'A courier',
    OTHER: 'Something else',
  } as Record<string, string>,
  statuses: {
    OPEN: 'Open',
    IN_PROGRESS: 'In progress',
    WAITING_REQUESTER: 'Waiting for your reply',
    RESOLVED: 'Resolved',
    CLOSED: 'Closed',
  } as Record<string, string>,
};

export const supportErrorsEn = {
  SUPPORT_HOURLY_LIMIT:
    'You sent many support requests in a short time. Please try again in an hour.',
  SUPPORT_TOO_MANY_OPEN_TICKETS:
    'You already have the most open tickets allowed. Reply to one of them.',
  SUPPORT_TICKET_NOT_FOUND: 'This ticket was not found.',
  SUPPORT_TICKET_CLOSED: 'This ticket is closed. Open a new one if you need help.',
  SUPPORT_TICKET_REOPEN_EXPIRED: 'It is too late to reopen this ticket. Open a new one.',
};
