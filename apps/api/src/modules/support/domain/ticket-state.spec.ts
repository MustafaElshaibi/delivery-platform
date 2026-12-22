import { DomainError } from '../../../common/errors/domain-error.js';
import {
  checkStaffTransition,
  nextStaffStatuses,
  reopenDeadline,
  statusAfterRequesterReply,
  TICKET_STATUSES,
  ticketText,
  type TicketStatus,
} from './ticket-state.js';

const code = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainError) return error.code;
    throw error;
  }
  return 'OK';
};

const staff = (from: TicketStatus, to: TicketStatus, hasRequester = true) =>
  code(() =>
    checkStaffTransition({
      from,
      to,
      hasRequester,
      reason: 'a reason',
      resolutionNote: 'fixed it',
    }),
  );

describe('support ticket state machine', () => {
  const allowed = new Set([
    'OPEN>IN_PROGRESS',
    'OPEN>WAITING_REQUESTER',
    'OPEN>RESOLVED',
    'IN_PROGRESS>WAITING_REQUESTER',
    'IN_PROGRESS>RESOLVED',
    'WAITING_REQUESTER>IN_PROGRESS',
    'WAITING_REQUESTER>RESOLVED',
    'RESOLVED>OPEN',
    'RESOLVED>CLOSED',
  ]);

  it.each(TICKET_STATUSES)('staff steps from %s are exactly the listed ones', (from) => {
    for (const to of TICKET_STATUSES) {
      const expected = allowed.has(`${from}>${to}`)
        ? 'OK'
        : from === 'CLOSED'
          ? 'SUPPORT_TICKET_CLOSED'
          : 'SUPPORT_TICKET_TRANSITION_NOT_ALLOWED';
      expect([to, staff(from, to)]).toEqual([to, expected]);
    }
  });

  it('resolving needs a note and reopening needs a reason', () => {
    expect(
      code(() => checkStaffTransition({ from: 'OPEN', to: 'RESOLVED', hasRequester: true })),
    ).toBe('VALIDATION_FAILED');
    expect(
      code(() => checkStaffTransition({ from: 'RESOLVED', to: 'OPEN', hasRequester: true })),
    ).toBe('VALIDATION_FAILED');
    expect(
      checkStaffTransition({
        from: 'OPEN',
        to: 'RESOLVED',
        hasRequester: true,
        resolutionNote: '  Refunded through the order page  ',
      }),
    ).toEqual({ reason: null, resolutionNote: 'Refunded through the order page' });
  });

  it('nobody is waited for on a ticket without a requester', () => {
    expect(staff('OPEN', 'WAITING_REQUESTER', false)).toBe('SUPPORT_NO_REQUESTER');
    expect(nextStaffStatuses('OPEN', false)).toEqual(['IN_PROGRESS', 'RESOLVED']);
    expect(nextStaffStatuses('CLOSED', true)).toEqual([]);
  });

  it("a requester's reply brings a waiting ticket back and reopens a resolved one in time", () => {
    const resolvedAt = new Date('2027-01-01T00:00:00Z');
    const before = new Date(reopenDeadline(resolvedAt, 7).getTime() - 1);
    const at = reopenDeadline(resolvedAt, 7);
    expect(statusAfterRequesterReply('OPEN', null, before, 7)).toBe('OPEN');
    expect(statusAfterRequesterReply('IN_PROGRESS', null, before, 7)).toBe('IN_PROGRESS');
    expect(statusAfterRequesterReply('WAITING_REQUESTER', null, before, 7)).toBe('IN_PROGRESS');
    expect(statusAfterRequesterReply('RESOLVED', resolvedAt, before, 7)).toBe('OPEN');
    expect(code(() => statusAfterRequesterReply('RESOLVED', resolvedAt, at, 7))).toBe(
      'SUPPORT_TICKET_REOPEN_EXPIRED',
    );
    expect(code(() => statusAfterRequesterReply('CLOSED', resolvedAt, before, 7))).toBe(
      'SUPPORT_TICKET_CLOSED',
    );
  });

  it('text is trimmed and counted in characters, and NUL is refused', () => {
    expect(ticketText('  abc  ', 'subject', 3, 3)).toBe('abc');
    expect(ticketText('😀😀😀', 'subject', 3, 3)).toBe('😀😀😀');
    expect(code(() => ticketText('   ', 'body', 1, 10))).toBe('VALIDATION_FAILED');
    expect(code(() => ticketText('a\u0000b', 'body', 1, 10))).toBe('VALIDATION_FAILED');
    expect(code(() => ticketText('abcd', 'body', 1, 3))).toBe('VALIDATION_FAILED');
  });
});
