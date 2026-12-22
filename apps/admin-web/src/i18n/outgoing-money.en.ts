/** Texts of the hold on outgoing money (ADR-0043). `outgoing-money.ar.ts` provides every key. */
export const outgoingErrorsEn = {
  OUTGOING_HOLD_ALREADY_ACTIVE: 'Outgoing money is already held by hand.',
  OUTGOING_NOT_HELD: 'Outgoing money is not held: there is nothing to release.',
  OUTGOING_RELEASE_PENDING: 'A release already waits for a second person.',
  OUTGOING_NO_PENDING_RELEASE: 'This release is no longer waiting. The page was reloaded.',
  OUTGOING_IDENTITY_CHANGED:
    'The database changed since the release was proposed. Compare again and propose anew.',
  OUTGOING_STATE_UNDETERMINABLE: 'The database cannot be identified, so nothing can be released.',
};

export const outgoingEn = {
  tab: 'Outgoing money',
  title: 'Money sent out through providers',
  intro:
    'Refunds and payouts sent by a payment provider stop while this is held. Customer payments are not affected.',
  held: 'Held: no new refund or payout is sent to a provider.',
  open: 'Open: refunds and payouts are sent as usual.',
  banner: 'Outgoing refunds and payouts are held.',
  bannerLink: 'See why',
  causes: {
    DATABASE_IDENTITY_UNCONFIRMED: 'Nobody has confirmed this database yet.',
    DATABASE_IDENTITY_CHANGED:
      'The database is not the one that was confirmed: it may have been restored. Compare with the providers before releasing.',
    MANUAL_HOLD: 'A person placed a hold.',
    STATE_UNDETERMINABLE: 'The state cannot be read, so it stays held.',
  },
  currentDatabase: 'This database',
  confirmedDatabase: 'Confirmed database',
  refundsWaiting: 'Refunds waiting',
  payoutsWaiting: 'Payouts waiting',
  holdTitle: 'Stop outgoing money',
  holdHelp: 'One person is enough. Calls already on the way finish and are recorded.',
  reason: 'Why (3 characters or more)',
  holdSubmit: 'Stop now',
  releaseTitle: 'Release',
  releaseHelp:
    'Compare the provider reports with the refunds and payouts here first. A second person then approves.',
  evidence: 'What was compared, the date range and the result (20 characters or more)',
  propose: 'Propose release',
  pending: 'A release waits for a second person',
  proposedBy: 'Proposed by',
  approve: 'Approve and release',
  note: 'Why it is rejected',
  reject: 'Reject',
  ownProposal: 'You proposed this release. A different person must decide on it.',
  noPermission: 'Releasing needs the release permission (Finance).',
  history: 'History',
  noHistory: 'Nothing has been held or released yet.',
  holdKind: { MANUAL: 'Hold by hand', DATABASE_IDENTITY: 'Database not confirmed' },
  decision: { APPROVED: 'Released', REJECTED: 'Rejected', SUPERSEDED: 'Cancelled' },
  waitingDecision: 'Waiting',
};
