import { POLICIES } from '../../configuration/domain/policy-registry.js';
import {
  instantOf,
  latestCutoff,
  latestDueCutoff,
  type Schedule,
  type ScheduleRevision,
} from './schedule.js';

const at = (iso: string) => new Date(iso);
const wall = (iso: string) => Date.parse(`${iso}Z`);
const weekly: Schedule = {
  frequency: 'WEEKLY',
  weekday: 6, // Saturday
  cutoffLocalTime: '00:00',
  timeZone: 'Asia/Aden',
  generationDelayMinutes: 60,
};

describe('cutoffs (settlement-lifecycle §4.6)', () => {
  it('anchors a weekly schedule on its ISO weekday in the policy zone', () => {
    // 2035-01-06 is a Saturday; midnight in Aden (+03:00) is 21:00 UTC the day before.
    const cutoff = '2035-01-05T21:00:00.000Z';
    expect(latestCutoff(weekly, at('2035-01-05T21:00:00Z'))?.toISOString()).toBe(cutoff);
    expect(latestCutoff(weekly, at('2035-01-12T20:59:59Z'))?.toISOString()).toBe(cutoff);
    expect(latestCutoff(weekly, at('2035-01-05T20:59:59Z'))?.toISOString()).toBe(
      '2034-12-29T21:00:00.000Z',
    );
    expect(latestCutoff({ ...weekly, weekday: 7 }, at('2035-01-10T00:00:00Z'))?.toISOString()).toBe(
      '2035-01-06T21:00:00.000Z',
    );
  });

  it('anchors a monthly schedule on its day, across months and years', () => {
    const monthly: Schedule = { ...weekly, frequency: 'MONTHLY', dayOfMonth: 28 };
    expect(latestCutoff(monthly, at('2035-01-10T00:00:00Z'))?.toISOString()).toBe(
      '2034-12-27T21:00:00.000Z',
    );
    expect(latestCutoff(monthly, at('2035-03-01T00:00:00Z'))?.toISOString()).toBe(
      '2035-02-27T21:00:00.000Z',
    );
  });

  it('runs daily at the local time; MANUAL has no cutoff', () => {
    const daily: Schedule = { ...weekly, frequency: 'DAILY', cutoffLocalTime: '23:30' };
    expect(latestCutoff(daily, at('2035-01-06T12:00:00Z'))?.toISOString()).toBe(
      '2035-01-05T20:30:00.000Z',
    );
    expect(latestCutoff({ ...weekly, frequency: 'MANUAL' }, at('2035-01-06T12:00:00Z'))).toBeNull();
  });

  it('DST gap: a missing wall time becomes the first valid instant after it', () => {
    // Europe/London jumps from 01:00 to 02:00 on 2027-03-28: 01:30 does not exist.
    expect(new Date(instantOf(wall('2027-03-28T01:30:00'), 'Europe/London')).toISOString()).toBe(
      '2027-03-28T01:00:00.000Z',
    );
    const daily: Schedule = {
      ...weekly,
      frequency: 'DAILY',
      cutoffLocalTime: '01:30',
      timeZone: 'Europe/London',
    };
    expect(latestCutoff(daily, at('2027-03-28T01:00:00Z'))?.toISOString()).toBe(
      '2027-03-28T01:00:00.000Z',
    );
    expect(latestCutoff(daily, at('2027-03-28T00:59:59Z'))?.toISOString()).toBe(
      '2027-03-27T01:30:00.000Z',
    );
  });

  it('DST fall back: a repeated wall time is its first occurrence', () => {
    // 01:30 happens at 00:30Z (BST) and again at 01:30Z (GMT) on 2027-10-31.
    expect(new Date(instantOf(wall('2027-10-31T01:30:00'), 'Europe/London')).toISOString()).toBe(
      '2027-10-31T00:30:00.000Z',
    );
  });
});

describe('the due cutoff', () => {
  const revision = (
    revisionId: string,
    effectiveAt: string,
    value: Schedule | null,
    rank = 1,
    number = 1,
  ): ScheduleRevision => ({
    revisionId,
    effectiveAt: at(effectiveAt),
    value,
    rank,
    revision: number,
  });
  const daily: Schedule = { ...weekly, frequency: 'DAILY', generationDelayMinutes: 0 };
  const first = revision('weekly', '2034-01-01T00:00:00Z', weekly);
  const due = (revisions: ScheduleRevision[], now: string) => {
    const found = latestDueCutoff(revisions, at(now));
    return found && [found.revisionId, found.cutoffAt.toISOString()];
  };

  it('waits for the generation delay', () => {
    expect(due([first], '2035-01-05T21:59:00Z')).toEqual(['weekly', '2034-12-29T21:00:00.000Z']);
    expect(due([first], '2035-01-05T22:00:00Z')).toEqual(['weekly', '2035-01-05T21:00:00.000Z']);
  });

  it('applies a change from effectiveFrom, never to earlier cutoffs', () => {
    const second = revision('daily', '2035-01-08T12:00:00Z', daily, 1, 2);
    // Before it takes effect the weekly schedule stands.
    expect(due([first, second], '2035-01-08T11:00:00Z')).toEqual([
      'weekly',
      '2035-01-05T21:00:00.000Z',
    ]);
    // In effect, but its first cutoff has not come: still the weekly one, not Sunday's daily.
    expect(due([first, second], '2035-01-08T20:00:00Z')).toEqual([
      'weekly',
      '2035-01-05T21:00:00.000Z',
    ]);
    expect(due([first, second], '2035-01-09T00:00:00Z')).toEqual([
      'daily',
      '2035-01-08T21:00:00.000Z',
    ]);
  });

  it('a new schedule makes no cutoff from before it existed', () => {
    const late = revision('late', '2035-01-07T00:00:00Z', weekly);
    expect(due([late], '2035-01-12T00:00:00Z')).toBeNull();
    expect(due([late], '2035-01-13T00:00:00Z')).toEqual(['late', '2035-01-12T21:00:00.000Z']);
    expect(due([], '2035-01-13T00:00:00Z')).toBeNull();
  });

  it('prefers the market override and falls back when it is removed', () => {
    const platform = revision('platform', '2034-01-01T00:00:00Z', daily, 1);
    const market = revision('market', '2034-02-01T00:00:00Z', weekly, 2);
    expect(due([platform, market], '2035-01-08T00:00:00Z')).toEqual([
      'market',
      '2035-01-05T21:00:00.000Z',
    ]);
    const removed = revision('removed', '2035-01-07T00:00:00Z', null, 2, 2);
    expect(due([platform, market, removed], '2035-01-08T00:00:00Z')).toEqual([
      'platform',
      '2035-01-07T21:00:00.000Z',
    ]);
  });
});

describe('the schedule policy', () => {
  const schema = POLICIES['settlement.merchant_schedule'].schema;
  const valid = { ...weekly, minimumPayoutMinor: '0' };

  it('accepts a complete schedule and has no default', () => {
    expect(schema.safeParse(valid).success).toBe(true);
    expect(POLICIES['settlement.courier_schedule'].defaultValue).toBeNull();
    expect(POLICIES['settlement.courier_schedule'].schedulable).toBe(true);
  });

  it.each([
    ['no time zone', { ...valid, timeZone: undefined }],
    ['an offset, not a zone', { ...valid, timeZone: '+03:00' }],
    ['an unknown zone', { ...valid, timeZone: 'Mars/Olympus' }],
    ['weekly without a weekday', { ...valid, weekday: undefined }],
    ['monthly without a day', { ...valid, frequency: 'MONTHLY' }],
    ['day 29', { ...valid, frequency: 'MONTHLY', dayOfMonth: 29 }],
    ['time 24:00', { ...valid, cutoffLocalTime: '24:00' }],
    ['a delay over a day', { ...valid, generationDelayMinutes: 1441 }],
    ['a negative minimum', { ...valid, minimumPayoutMinor: '-1' }],
  ])('refuses %s', (_name, value) => {
    expect(schema.safeParse(value).success).toBe(false);
  });
});
