import { describe, expect, it } from 'vitest';
import { toneOf } from '../../src/lib/status-tone';

describe('status colours', () => {
  it('marks what waits for a person, what failed and what is settled', () => {
    expect(['PENDING_REVIEW', 'PROPOSED', 'PLACED', 'APPLIED'].map(toneOf)).toEqual(
      Array(4).fill('warn'),
    );
    expect(['FAILED', 'REJECTED', 'PAYOUT_UNKNOWN', 'OVERDUE'].map(toneOf)).toEqual(
      Array(4).fill('bad'),
    );
    expect(['ACTIVE', 'PAID', 'COMPLETED'].map(toneOf)).toEqual(Array(3).fill('good'));
  });

  it('leaves ended and unknown statuses without a colour', () => {
    expect(['ENDED', 'CLOSED', 'SOMETHING_NEW'].map(toneOf)).toEqual(Array(3).fill('plain'));
  });
});
