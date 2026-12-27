import { DomainError, type ErrorDetail } from '../../../common/errors/domain-error.js';

/**
 * Merchant domain rules (T-MERCHANT-*, D-022, D-010, D-014). Framework-free.
 */

export type MerchantRoleValue = 'OWNER' | 'MANAGER' | 'STAFF';
export type MerchantStatusValue = 'PENDING_REVIEW' | 'ACTIVE' | 'SUSPENDED' | 'REJECTED';
export type StoreStatusValue = 'ACTIVE' | 'PAUSED' | 'CLOSED' | 'SUSPENDED';

/**
 * What a member may do, by merchant role. Call sites ask for a capability, never a role name
 * (AGENTS §6). Branch scope is checked separately.
 */
export type MerchantCapability =
  | 'merchant.view'
  | 'store.settings'
  | 'store.hours'
  | 'members.manage'
  | 'catalog.manage'
  | 'inventory.manage'
  | 'inventory.availability'
  | 'orders.handle'
  /** Read a branch's customer reviews (no customer details). */
  | 'reviews.view'
  | 'documents.manage'
  /** Read the merchant's own settlement statements. */
  | 'settlements.view'
  /** A branch's sales figures (T-MERCHANT-011); staff who only handle orders do not see them. */
  | 'sales.view'
  /** Nominate and end the merchant's own couriers (D-014, D-022). */
  | 'couriers.manage'
  /** The store's own offers: the store pays for them (ADR-0048). */
  | 'offers.manage';

const CAPABILITIES: Record<MerchantRoleValue, readonly MerchantCapability[]> = {
  OWNER: [
    'merchant.view',
    'store.settings',
    'store.hours',
    'members.manage',
    'catalog.manage',
    'inventory.manage',
    'inventory.availability',
    'orders.handle',
    'reviews.view',
    'documents.manage',
    'settlements.view',
    'sales.view',
    'couriers.manage',
    'offers.manage',
  ],
  MANAGER: [
    'merchant.view',
    'sales.view',
    'store.settings',
    'store.hours',
    'reviews.view',
    'catalog.manage',
    'inventory.manage',
    'inventory.availability',
    'orders.handle',
    'couriers.manage',
    'offers.manage',
  ],
  STAFF: ['merchant.view', 'inventory.availability', 'orders.handle'],
};

export function capabilitiesOf(role: MerchantRoleValue): readonly MerchantCapability[] {
  return CAPABILITIES[role];
}

export function hasCapability(role: MerchantRoleValue, capability: MerchantCapability): boolean {
  return CAPABILITIES[role].includes(capability);
}

/** What reaches other people: refused until the platform has approved the merchant. */
const OUTWARD: readonly MerchantCapability[] = ['members.manage', 'couriers.manage'];

/**
 * Member access by merchant status: setup is allowed while PENDING_REVIEW, but nothing outward
 * (inviting people, nominating couriers; opening a branch is refused by StoreService and public
 * uploads by the upload rule); SUSPENDED is read-only; REJECTED has no access.
 */
export function merchantAllows(
  status: MerchantStatusValue,
  write: boolean,
  capability?: MerchantCapability,
): boolean {
  if (status === 'REJECTED') return false;
  if (status === 'SUSPENDED') return !write;
  if (status === 'PENDING_REVIEW' && write && capability) return !OUTWARD.includes(capability);
  return true;
}

/** The capabilities a member can actually use now, for the portal's screens. */
export function usableCapabilities(
  role: MerchantRoleValue,
  status: MerchantStatusValue,
): readonly MerchantCapability[] {
  if (status !== 'PENDING_REVIEW') return capabilitiesOf(role);
  return capabilitiesOf(role).filter((c) => !OUTWARD.includes(c));
}

function invalid(code: string, message: string, details: ErrorDetail[] = []): DomainError {
  return new DomainError('INVALID_INPUT', code, message, details);
}

export function cleanText(value: string, field: string, min: number, max: number): string {
  const v = value.trim();
  if (v.length < min || v.length > max) {
    throw invalid('VALIDATION_FAILED', `${field} is not valid.`, [
      { field, issue: `${min}–${max} characters` },
    ]);
  }
  return v;
}

export function validatePrepTime(minutes: number): number {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240) {
    throw invalid('VALIDATION_FAILED', 'Preparation time is not valid.', [
      { field: 'prepTimeMinutes', issue: 'whole minutes, 1–240' },
    ]);
  }
  return minutes;
}

/** Minimum order as a decimal string of minor units (API money convention); null clears it. */
export function parseMinimumOrder(value: string | null): bigint | null {
  if (value === null) return null;
  if (!/^[0-9]{1,16}$/.test(value) || BigInt(value) > 1_000_000_000_000_000n) {
    throw invalid('VALIDATION_FAILED', 'Minimum order is not valid.', [
      { field: 'minimumOrderMinor', issue: 'minor units, 0–10^15' },
    ]);
  }
  return BigInt(value);
}

/**
 * The minimum items total a customer must reach: the platform's `order.minimum` is a floor, so a
 * branch may ask for more, never less (owner, D-011). The one rule of the quote, the order
 * revision and the store listing. Null: no minimum.
 */
export function effectiveMinimumOrder(
  branchMinor: bigint | null,
  floor: { amount: { amountMinor: string } } | null,
): bigint | null {
  const platform = floor ? BigInt(floor.amount.amountMinor) : null;
  return platform !== null && platform > (branchMinor ?? 0n) ? platform : branchMinor;
}

// ── Opening hours ────────────────────────────────────────────────────────────

export interface HoursInterval {
  /** 0 = Sunday … 6 = Saturday, in the store's (city's) time zone. */
  dayOfWeek: number;
  /** Minutes from local midnight. */
  opensMinute: number;
  /** 1–1440. closes <= opens means the interval runs past midnight into the next day. */
  closesMinute: number;
}

/** "HH:MM" → minutes. "24:00" is allowed as a closing time. */
export function parseTime(value: string, field: string, allowEndOfDay = false): number {
  const m = /^([01][0-9]|2[0-4]):([0-5][0-9])$/.exec(value);
  const minutes = m ? Number(m[1]) * 60 + Number(m[2]) : -1;
  if (!m || minutes > (allowEndOfDay ? 1440 : 1439)) {
    throw invalid('INVALID_HOURS', 'Opening hours are not valid.', [
      { field, issue: 'time must be HH:MM (24-hour)' },
    ]);
  }
  return minutes;
}

export function formatTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  return `${String(h).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Absolute minute-of-week ranges covered by an interval (overnight splits into two). */
export function weekRanges(i: HoursInterval): [number, number][] {
  const start = i.dayOfWeek * 1440 + i.opensMinute;
  if (i.closesMinute > i.opensMinute) return [[start, i.dayOfWeek * 1440 + i.closesMinute]];
  const nextDay = ((i.dayOfWeek + 1) % 7) * 1440;
  return [
    [start, i.dayOfWeek * 1440 + 1440],
    [nextDay, nextDay + i.closesMinute],
  ];
}

/** Validates a full weekly schedule: ranges, at most 4 intervals per day, no overlaps. */
export function validateSchedule(intervals: HoursInterval[]): HoursInterval[] {
  const fail = (issue: string) =>
    invalid('INVALID_HOURS', 'Opening hours are not valid.', [{ field: 'intervals', issue }]);
  if (intervals.length > 28) throw fail('at most 28 intervals per week');
  for (const i of intervals) {
    if (!Number.isInteger(i.dayOfWeek) || i.dayOfWeek < 0 || i.dayOfWeek > 6)
      throw fail('dayOfWeek must be 0–6');
    if (i.opensMinute < 0 || i.opensMinute > 1439 || i.closesMinute < 1 || i.closesMinute > 1440) {
      throw fail('times out of range');
    }
    if (i.closesMinute === i.opensMinute)
      throw fail('an interval cannot open and close at the same time');
  }
  for (let d = 0; d < 7; d += 1) {
    if (intervals.filter((i) => i.dayOfWeek === d).length > 4)
      throw fail('at most 4 intervals per day');
  }
  const ranges = intervals.flatMap(weekRanges).sort((a, b) => a[0] - b[0]);
  for (let k = 1; k < ranges.length; k += 1) {
    if (ranges[k]![0] < ranges[k - 1]![1]) throw fail('intervals overlap');
  }
  return intervals;
}

/** Local day of week and minute of day for `at` in an IANA time zone. */
export function localTime(at: Date, timeZone: string): { dayOfWeek: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return {
    dayOfWeek: days.indexOf(get('weekday')),
    minute: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

export type OpenReason =
  | 'OPEN'
  | 'MERCHANT_NOT_ACTIVE'
  | 'STORE_NOT_ACTIVE'
  | 'TEMPORARILY_CLOSED'
  | 'BUSY'
  | 'OUTSIDE_HOURS';

export interface OpenStatusInput {
  merchantStatus: MerchantStatusValue;
  storeStatus: StoreStatusValue;
  timeZone: string;
  hours: HoursInterval[];
  closures: { startsAt: Date; endsAt: Date }[];
  busyUntil: Date | null;
}

/** Whether a branch accepts new orders at `at`, with the first reason it does not. */
export function openStatus(
  input: OpenStatusInput,
  at: Date,
): { open: boolean; reason: OpenReason } {
  const closed = (reason: OpenReason) => ({ open: false, reason });
  if (input.merchantStatus !== 'ACTIVE') return closed('MERCHANT_NOT_ACTIVE');
  if (input.storeStatus !== 'ACTIVE') return closed('STORE_NOT_ACTIVE');
  const t = at.getTime();
  if (input.closures.some((c) => c.startsAt.getTime() <= t && t < c.endsAt.getTime())) {
    return closed('TEMPORARILY_CLOSED');
  }
  if (input.busyUntil && input.busyUntil.getTime() > t) return closed('BUSY');
  const { dayOfWeek, minute } = localTime(at, input.timeZone);
  const now = dayOfWeek * 1440 + minute;
  const open = input.hours.flatMap(weekRanges).some(([a, b]) => a <= now && now < b);
  return open ? { open: true, reason: 'OPEN' } : closed('OUTSIDE_HOURS');
}

const WEEK_MINUTES = 7 * 1440;

/** When a closed branch next takes orders, in its own zone's calendar and clock. */
export interface NextOpening {
  /** 0 = later today, 1 = tomorrow, and so on. */
  inDays: number;
  /** 0 = Sunday … 6 = Saturday. */
  dayOfWeek: number;
  time: string;
}

/** Further than this the card only says "closed". */
const NEXT_OPENING_MAX_DAYS = 6;

/**
 * The first moment after `at` at which {@link openStatus} says open: the start of a weekly
 * interval, or the end of a closure or of busy mode that falls inside one. Null when the branch
 * is open, or does not open within about a week.
 */
export function nextOpenInstant(input: OpenStatusInput, at: Date): Date | null {
  if (openStatus(input, at).open) return null;
  const now = at.getTime();
  const ends = [
    ...input.closures.map((c) => c.endsAt),
    ...(input.busyUntil ? [input.busyUntil] : []),
  ]
    .map((d) => d.getTime())
    .filter((t) => t > now);
  const candidates = [...ends];
  for (const base of [now, ...ends]) {
    const local = localTime(new Date(base), input.timeZone);
    const weekMinute = local.dayOfWeek * 1440 + local.minute;
    const whole = base - (base % 60_000);
    for (const interval of input.hours) {
      const start = interval.dayOfWeek * 1440 + interval.opensMinute;
      const wait = (start - weekMinute + WEEK_MINUTES) % WEEK_MINUTES || WEEK_MINUTES;
      candidates.push(whole + wait * 60_000);
    }
  }
  const next = candidates.sort((a, b) => a - b).find((t) => openStatus(input, new Date(t)).open);
  return next === undefined ? null : new Date(next);
}

/** {@link nextOpenInstant} as the card shows it. */
export function nextOpening(input: OpenStatusInput, at: Date): NextOpening | null {
  const instant = nextOpenInstant(input, at);
  if (!instant) return null;
  const next = instant.getTime();
  const now = at.getTime();
  const today = localTime(at, input.timeZone);
  const then = localTime(new Date(next), input.timeZone);
  const elapsed = Math.floor(next / 60_000) - Math.floor(now / 60_000);
  const inDays = Math.round((today.minute + elapsed - then.minute) / 1440);
  if (inDays > NEXT_OPENING_MAX_DAYS) return null;
  return { inDays, dayOfWeek: then.dayOfWeek, time: formatTime(then.minute) };
}
