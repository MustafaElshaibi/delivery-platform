import { z } from 'zod';
import { DomainError } from '../../../common/errors/domain-error.js';
import { REPORT_NAMES } from '../../../platform/documents/report-names.js';
import { mapProvidersSchema, NO_MAP_PROVIDERS } from './map-providers.js';

/**
 * Business policies managed from the Admin Dashboard (DC-001, ADR-0012). Each key is defined once
 * here: its schema (units and cross-field rules), the scopes it may be overridden at, the
 * permission needed to change it, its default and when a change applies (DC-004). Values that
 * must agree with each other live in one key, so an override always replaces a consistent whole.
 * Pure: no NestJS, Prisma or I/O.
 */

export const POLICY_SCOPES = [
  'PLATFORM',
  'COUNTRY',
  'MARKET',
  'REGION',
  'CITY',
  'SERVICE_AREA',
  'MERCHANT',
  'STORE',
  'COURIER',
] as const;
export type PolicyScope = (typeof POLICY_SCOPES)[number];

/**
 * Most specific first (ADR-0028): a courier override beats a branch one, and so on down to the
 * platform. SERVICE_AREA is the delivery zone of the destination.
 */
export const SCOPE_PRECEDENCE: readonly PolicyScope[] = [...POLICY_SCOPES].reverse();

/**
 * subject_id of a COUNTRY row: countries are keyed by their ISO code, so the id is derived from
 * its two letters (the database CHECK derives it the same way).
 */
export function countrySubjectId(code: string): string {
  const hex = [...code].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  return `00000000-0000-0000-0000-00000000${hex}`;
}

/** subject_id of PLATFORM rows. */
export const PLATFORM_SUBJECT = '00000000-0000-0000-0000-000000000000';

export type PolicyFamily =
  'dispatch' | 'orders' | 'customers' | 'couriers' | 'merchants' | 'platform';
export type PolicyPermission =
  | 'policies.operations.manage'
  | 'policies.finance.manage'
  | 'payments.providers.manage'
  | 'branding.manage'
  | 'maps.manage'
  | 'retention.manage';
export type FieldUnit =
  'meters' | 'seconds' | 'minutes' | 'hours' | 'days' | 'count' | 'minor_units' | 'flag' | 'none';

/** How the dashboard renders one field (the schema stays the authority). */
export interface FieldSpec {
  name: string;
  label: string;
  unit: FieldUnit;
  /** text, url, color, file (a stored file id) and choice are edited on dedicated pages only. */
  kind: 'int' | 'int_list' | 'money' | 'bool' | 'text' | 'url' | 'color' | 'file' | 'choice';
  /** choice only. */
  options?: readonly string[];
  /** file only: the purpose a referenced file must have (it must be READY and public). */
  filePurpose?: 'BRANDING_ASSET';
  /** file only: the types it may have, where not every type of the purpose will do. */
  fileTypes?: readonly string[];
  min?: number;
  max?: number;
  /** May be left empty: the value then has no such field. */
  optional?: boolean;
  /** int_list only: number of entries. */
  minItems?: number;
  maxItems?: number;
}

export interface PolicyDefinition<T> {
  key: string;
  family: PolicyFamily;
  title: string;
  description: string;
  scopes: readonly PolicyScope[];
  permission: PolicyPermission;
  schema: z.ZodType<T>;
  fields: readonly FieldSpec[];
  /** Used only when no revision exists at all; null = no approved default. */
  defaultValue: T | null;
  /** What a change affects (DC-004). */
  appliesTo: string;
  /** Changes can be dated in the future (T-CONFIG-004): financial policies only. */
  schedulable?: boolean;
  /** A dedicated dashboard page edits this policy instead of the generic Policies page. */
  editor?: 'branding' | 'maps' | 'settlement' | 'reports';
}

const int = (min: number, max: number) => z.number().int().min(min).max(max);

/** Money in minor units of the subject market's currency (digit string: BIGINT-safe). */
const money = z
  .object({
    amountMinor: z.string().regex(/^(0|[1-9][0-9]{0,15})$/, 'whole minor units, at most 16 digits'),
    currency: z.string().regex(/^[A-Z]{3}$/, 'ISO 4217 code'),
  })
  .strict()
  // Only meaningful (and only safe for BigInt) once the digits check passed.
  .refine(
    (m) => !/^[0-9]+$/.test(m.amountMinor) || BigInt(m.amountMinor) <= 10n ** 15n,
    'at most 10^15 minor units',
  );

const dispatchRadii = z
  .object({ stepsMeters: z.array(int(100, 50_000)).min(1).max(5) })
  .strict()
  .refine(
    (v) => v.stepsMeters.every((m, i) => i === 0 || m > v.stepsMeters[i - 1]!),
    'each radius must be larger than the previous one',
  );

const dispatchTiming = z
  .object({
    leadTimeMinutes: int(0, 120),
    offerTtlSeconds: int(15, 300),
    locationMaxAgeSeconds: int(15, 1800),
  })
  .strict();

const dispatchEscalation = z
  .object({ afterOffers: int(1, 50), afterMinutes: int(1, 120) })
  .strict();

const customerCashOrders = z
  .object({
    newActiveOrders: int(1, 10),
    establishedActiveOrders: int(1, 10),
    establishedAfterCompletedOrders: int(1, 1000),
    minAccountAgeDays: int(0, 3650),
  })
  .strict()
  .refine(
    (v) => v.establishedActiveOrders >= v.newActiveOrders,
    'established customers cannot get fewer active orders than new ones',
  );

const positiveMoney = money.refine((m) => m.amountMinor !== '0', 'more than zero');

/**
 * D-021 value limit for one cash order. Both amounts are optional and the owner's to set: an empty
 * value means no limit. Established customers never get a lower limit than new ones, so a limit
 * for them alone (new customers unlimited) is refused.
 */
const customerCashValueLimit = z
  .object({
    newMaxPayable: positiveMoney.optional(),
    establishedMaxPayable: positiveMoney.optional(),
  })
  .strict()
  .refine((v) => !v.establishedMaxPayable || v.newMaxPayable, {
    path: ['newMaxPayable'],
    message: 'required when established customers have a limit',
  })
  .refine(
    (v) =>
      !v.establishedMaxPayable ||
      !v.newMaxPayable ||
      (v.establishedMaxPayable.currency === v.newMaxPayable.currency &&
        BigInt(v.establishedMaxPayable.amountMinor) >= BigInt(v.newMaxPayable.amountMinor)),
    {
      path: ['establishedMaxPayable'],
      message: 'established customers cannot get a lower limit than new ones',
    },
  );

/** D-021 frequency limit: at most `maxOrders` cash orders in any `windowHours`; empty = none. */
const customerCashFrequencyLimit = z
  .object({ maxOrders: int(1, 1000).optional(), windowHours: int(1, 720).optional() })
  .strict()
  .refine((v) => (v.maxOrders === undefined) === (v.windowHours === undefined), {
    path: ['windowHours'],
    message: 'set both the number of orders and the hours, or neither',
  });

/**
 * ADR-0048 (D-071): what stores may offer and what a platform code may cost. Every part is the
 * owner's to set; a missing part refuses that feature. Parts that belong together come in pairs.
 */
const promotionLimits = z
  .object({
    maxOfferRateBps: int(1, 10_000).optional(),
    maxOfferDays: int(1, 366).optional(),
    maxOfferAmount: positiveMoney.optional(),
    maxCodeBudget: positiveMoney.optional(),
    ownApprovalMaxBudget: positiveMoney.optional(),
  })
  .strict()
  .refine((v) => (v.maxOfferRateBps === undefined) === (v.maxOfferDays === undefined), {
    path: ['maxOfferDays'],
    message: 'set both the highest percentage and the longest period, or neither',
  })
  .refine((v) => !v.maxOfferAmount || v.maxOfferDays !== undefined, {
    path: ['maxOfferAmount'],
    message: 'store offers also need the highest percentage and the longest period',
  })
  .refine((v) => !v.maxCodeBudget === !v.ownApprovalMaxBudget, {
    path: ['ownApprovalMaxBudget'],
    message: 'set both code amounts, or neither',
  })
  .refine(
    (v) =>
      !v.maxCodeBudget ||
      !v.ownApprovalMaxBudget ||
      (v.maxCodeBudget.currency === v.ownApprovalMaxBudget.currency &&
        BigInt(v.ownApprovalMaxBudget.amountMinor) <= BigInt(v.maxCodeBudget.amountMinor)),
    { path: ['ownApprovalMaxBudget'], message: 'not above the highest budget of one code' },
  );

const reviewRules = z
  .object({
    enabled: z.boolean(),
    windowDays: int(1, 90),
    editWindowHours: int(0, 168),
    publicComments: z.boolean(),
    minCountForAverage: int(1, 1000),
  })
  .strict();

const supportTickets = z
  .object({ maxOpenPerRequester: int(1, 50), reopenWindowDays: int(1, 90) })
  .strict();

const isIanaZone = (zone: string): boolean => {
  // Intl also accepts fixed offsets ("+03:00"), which are not zones with a calendar of changes.
  if (!/^[A-Za-z]/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/** When settlement statements are built (settlement-lifecycle §4.6, §8.1; D-037). */
const settlementSchedule = z
  .object({
    frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'MANUAL']),
    weekday: int(1, 7).optional(),
    dayOfMonth: int(1, 28).optional(),
    cutoffLocalTime: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'HH:mm'),
    timeZone: z.string().max(64).refine(isIanaZone, 'an IANA time zone'),
    generationDelayMinutes: int(0, 1440),
    minimumPayoutMinor: z
      .string()
      .regex(/^(0|[1-9][0-9]{0,14})$/, 'whole minor units, at most 15 digits')
      .optional(),
    /** D-074l: days after the week closes before a statement may be paid; missing = no waiting. */
    payoutWaitDays: int(0, 60).optional(),
  })
  .strict()
  .refine((v) => v.frequency !== 'WEEKLY' || v.weekday !== undefined, {
    path: ['weekday'],
    message: 'required for a weekly schedule (1 = Monday … 7 = Sunday)',
  })
  .refine((v) => v.frequency !== 'MONTHLY' || v.dayOfMonth !== undefined, {
    path: ['dayOfMonth'],
    message: 'required for a monthly schedule',
  });

const settlementScheduleFields: readonly FieldSpec[] = [
  {
    name: 'frequency',
    label: 'Frequency',
    unit: 'none',
    kind: 'choice',
    options: ['DAILY', 'WEEKLY', 'MONTHLY', 'MANUAL'],
  },
  { name: 'weekday', label: 'Weekday (1 = Monday)', unit: 'none', kind: 'int', min: 1, max: 7 },
  { name: 'dayOfMonth', label: 'Day of month', unit: 'none', kind: 'int', min: 1, max: 28 },
  { name: 'cutoffLocalTime', label: 'Cutoff time (HH:mm)', unit: 'none', kind: 'text' },
  { name: 'timeZone', label: 'Time zone', unit: 'none', kind: 'text' },
  {
    name: 'generationDelayMinutes',
    label: 'Build after the cutoff',
    unit: 'minutes',
    kind: 'int',
    min: 0,
    max: 1440,
  },
  { name: 'minimumPayoutMinor', label: 'Minimum payout', unit: 'minor_units', kind: 'text' },
  {
    name: 'payoutWaitDays',
    label: 'Wait before paying a statement',
    unit: 'days',
    kind: 'int',
    min: 0,
    max: 60,
    optional: true,
  },
];

const settlementSchedulePolicy = (key: string, family: PolicyFamily, title: string) =>
  define({
    key,
    family,
    title,
    description:
      'When statements are built from the ledger. Without a schedule a market has manual runs only (D-037); nothing is seeded. The minimum payout applies to payouts, not to statements. A waiting time holds the payout of a statement until that many days after its period ends (D-074l).',
    scopes: ['PLATFORM', 'MARKET'],
    permission: 'policies.finance.manage',
    schedulable: true,
    editor: 'settlement',
    schema: settlementSchedule,
    fields: settlementScheduleFields,
    defaultValue: null,
    appliesTo: 'Cutoffs from the moment the change takes effect. Runs already created keep theirs.',
  });

const settlementPayouts = z
  .object({
    methods: z
      .array(z.enum(['BANK_TRANSFER', 'CASH', 'PROVIDER']))
      .max(3)
      // PROVIDER is allowed here but a payout is only prepared through a configured provider, never
      // in production (D-041: only after an official API is verified).
      .refine((v) => new Set(v).size === v.length, 'each method once'),
    proposalExpiryHours: int(1, 720),
    /** D-041: the platform bears payout fees. */
    feeBearer: z.literal('PLATFORM'),
    maxSinglePayoutMinor: z
      .string()
      .regex(/^[1-9][0-9]{0,14}$/, 'whole minor units, at most 15 digits')
      .optional(),
  })
  .strict();
/**
 * What `ledger.adjustments` may enable. Mirrors ENABLEABLE_KINDS of ledger/domain/adjustment.ts (a
 * test keeps them equal). A pay reduction and a merchant write-off are not listed: the first waits
 * for an approved reduction rule (D-011), the second has no approved account.
 */
const ENABLEABLE_ADJUSTMENTS = [
  'COMMISSION_UNDERCHARGED',
  'COMMISSION_OVERCHARGED',
  'MERCHANT_GOODWILL_CREDIT',
  'COURIER_GOODWILL_CREDIT',
  'COURIER_RECEIVABLE_RECOVERY',
  'REVERSAL',
] as const;
const ledgerAdjustments = z
  .object({
    proposalExpiryHours: int(1, 720),
    enabledTemplates: z
      .array(z.enum(ENABLEABLE_ADJUSTMENTS))
      .max(ENABLEABLE_ADJUSTMENTS.length)
      .refine((v) => new Set(v).size === v.length, 'each template once'),
  })
  .strict();
/** D-038 (approved): courier debt is never deducted automatically; this only allows a per-case adjustment. */
const settlementCourierReceivableOffset = z.object({ enabled: z.boolean() }).strict();
const onlineStoreCourier = z.object({ enabled: z.boolean() }).strict();
// R7 added the cadence and the not-found rules; every new field has a default so a revision saved
// with only notFoundMinAgeSeconds (R6) still reads. The values are the payment ones proposed in
// D-033 (development values, nothing here approves a business rule).
const settlementReconciliation = z
  .object({
    notFoundMinAgeSeconds: int(86_400, 2_592_000),
    firstDelaySeconds: int(10, 3600).default(60),
    multiplierBps: int(15_000, 40_000).default(20_000),
    maxDelaySeconds: int(300, 86_400).default(3600),
    escalateAfterChecks: int(1, 50).default(8),
    escalateAfterSeconds: int(300, 604_800).default(21_600),
    processingStaleSeconds: int(300, 604_800).default(3600),
    notFoundConfirmations: int(2, 10).default(3),
    sweepSeconds: int(10, 600).default(30),
    providerTimeoutSeconds: int(1, 120).default(15),
  })
  .strict();

/**
 * Office and courier cash postings (T-SETTLEMENT-008, D-173a to D-173h). Every flow is off until
 * Finance switches it on for a market; in production they also need the deployment gate.
 */
const officeCash = z
  .object({
    bankDeposits: z.boolean(),
    officeCounts: z.boolean(),
    debtRepayments: z.boolean(),
    shortagePayments: z.boolean(),
    extraCash: z.boolean(),
    companyTransfers: z.boolean(),
    bankCharges: z.boolean(),
    // The bank is not chosen (D-074e): a setting, never a name in the code.
    bankName: z.string().trim().min(2).max(100).optional(),
  })
  .strict();

const orderAcceptance = z
  .object({ timeoutMinutes: int(2, 120), reminderMinutes: int(1, 60) })
  .strict()
  .refine((v) => v.reminderMinutes < v.timeoutMinutes, 'the reminder must come before the timeout');

const orderArrival = z
  .object({
    enabled: z.boolean(),
    minutesPerKm: int(1, 30),
    handoverMinutes: int(0, 60),
    // Whole fives, as the range starts on one; ten leaves room above the estimate.
    rangeMinutes: int(10, 60).refine((m) => m % 5 === 0, 'must be a multiple of 5'),
  })
  .strict();

const orderScheduled = z
  .object({
    enabled: z.boolean(),
    daysAhead: int(1, 14),
    // Windows start on the store's clock, counted from midnight, so they must divide a day.
    windowMinutes: int(15, 240).refine((m) => 1440 % m === 0, 'must divide a day evenly'),
    minNoticeMinutes: int(30, 1440),
    answerMinutes: int(5, 240),
    minAnswerMinutes: int(1, 60),
    travelAllowanceMinutes: int(0, 240),
    cancelDeadlineMinutes: int(0, 1440),
    completedOrdersForCash: int(1, 1000),
    newOpenOrders: int(1, 10),
    establishedOpenOrders: int(1, 10),
    defaultOrdersPerWindow: int(1, 500),
  })
  .strict()
  .refine(
    (v) => v.establishedOpenOrders >= v.newOpenOrders,
    'established customers may not have fewer open orders than new ones',
  )
  .refine(
    (v) => v.minAnswerMinutes <= v.answerMinutes,
    'the shortest answer time cannot exceed the answer time',
  );

const retentionPeriod = z.object({ days: int(7, 3650) }).strict();
const shortRetentionPeriod = z.object({ days: int(1, 30) }).strict();
// The database refuses to purge audit rows younger than 365 days.
const auditRetentionPeriod = z.object({ days: int(365, 3650) }).strict();
const checkoutQuote = z.object({ validityMinutes: int(1, 60) }).strict();
const merchantInvitation = z.object({ validityHours: int(1, 168) }).strict();
const dispatchStoreLeg = z.object({ maxOffers: int(1, 50), maxMinutes: int(1, 120) }).strict();
const merchantCourierNomination = z.object({ validityDays: int(1, 30) }).strict();
const deliveryUnreachable = z
  .object({ minContactAttempts: int(0, 10), waitMinutes: int(0, 60) })
  .strict();
// Privacy bounds stay in code (plan §16.3): a position is never shown when older than 10 minutes.
const deliveryContact = z
  .object({ showName: z.boolean(), call: z.boolean(), chat: z.boolean() })
  .strict();
const deliveryTracking = z
  .object({
    enabled: z.boolean(),
    visibleFrom: z.enum(['PICKED_UP', 'EN_ROUTE']),
    maxAgeSeconds: int(15, 600),
    minIntervalSeconds: int(5, 300),
    decimals: int(3, 5),
  })
  .strict()
  .refine((v) => v.minIntervalSeconds < v.maxAgeSeconds, {
    message: 'Updates must come more often than a position expires.',
    path: ['minIntervalSeconds'],
  });
// Security bounds stay in code (D-025): at most 10 wrong codes, 5 minutes to 4 hours, 10 issues.
// maxIssues has a schema default so revisions saved before it existed still read (session 28).
const deliveryPin = z
  .object({
    maxAttempts: int(1, 10),
    validityMinutes: int(5, 240),
    maxIssues: int(1, 10).default(3),
  })
  .strict();
const deliveryPinRisk = z
  .object({
    allCashOrders: z.boolean(),
    newCustomers: z.boolean(),
    failedDeliveriesAtLeast: int(0, 20),
    failedDeliveriesLookbackDays: int(1, 365),
  })
  .strict();
const deliveryPinCash = z.object({ atOrAbove: money }).strict();
/**
 * `card` absent means off, so every earlier revision still parses. It can be switched on where
 * only test money exists: in tests, and on staging, where the one real adapter takes `sk_test_`
 * keys only (D-174). Production stays refused until a failed delivery can be refunded
 * (ADR-0036 §12a 4) and the account and settlement questions are answered (D-018a).
 */
const CARD_ENVIRONMENTS: readonly (string | undefined)[] = ['test', 'staging'];
const paymentMethods = z
  .object({ cashOnDelivery: z.boolean(), card: z.boolean().optional() })
  .strict()
  .refine((v) => v.card !== true || CARD_ENVIRONMENTS.includes(process.env.NODE_ENV), {
    message: 'card payments can only be enabled in a test environment',
    path: ['card'],
  });
/** D-029: no approved payment window, so there is no default and online stays unavailable. */
const onlineCollection = z
  .object({
    mode: z.enum(['CAPTURE_AT_CHECKOUT']).optional(),
    paymentWindowSeconds: int(300, 86_400),
    expiryGraceSeconds: int(0, 900),
    maxAttemptsPerPayment: int(1, 5),
  })
  .strict();
const paymentWebhooks = z
  .object({
    toleranceSeconds: int(60, 600),
    maxAttempts: int(3, 50),
    retryBaseSeconds: int(5, 600),
    retryMaxSeconds: int(60, 7200),
    sweepSeconds: int(15, 600),
    unqueuedAfterSeconds: int(30, 3600),
  })
  .strict();
const paymentReconciliation = z
  .object({
    firstDelaySeconds: int(10, 3600),
    multiplierBps: int(15_000, 40_000),
    maxDelaySeconds: int(300, 86_400),
    escalateAfterChecks: int(1, 50),
    escalateAfterSeconds: int(300, 604_800),
    attemptPendingSeconds: int(300, 86_400),
    refundPendingSeconds: int(300, 604_800),
    idempotencyReplayWindowSeconds: int(0, 43_200),
    providerNotFoundMinAgeSeconds: int(86_400, 2_592_000),
    notFoundConfirmations: int(2, 10),
    sweepSeconds: int(10, 600),
  })
  .strict();
const customerNoShows = z.object({ noShows: int(1, 20), windowDays: int(1, 365) }).strict();
const orderMinimum = z.object({ amount: money }).strict();
const courierCashLimit = z.object({ limit: money }).strict();
const merchantDebtLimit = z
  .object({ limit: money, warnAtPercent: int(1, 100).default(80) })
  .strict();
const courierCashRemittance = z.object({ dueAfterHours: int(1, 168) }).strict();
const customerCashAnswer = z.object({ hours: int(1, 720) }).strict();
const itemClaims = z
  .object({
    enabled: z.boolean(),
    foodWindowHours: int(1, 720),
    otherWindowHours: int(1, 720),
    answerWindowHours: int(1, 168),
    goodwillLimit: positiveMoney.optional(),
  })
  .strict();
const courierOwnChange = z.object({ maximum: positiveMoney }).strict();

// ── Platform identity: Wassel branding (session 28, T-BRAND-001) ─────────────
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable();
const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .regex(/^https:\/\/[^\s]+$/, 'an https:// address')
  .nullable();
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'a colour like #D13B00');
const fileRef = z.uuid().nullable();
const platformBranding = z
  .object({
    nameAr: text(60),
    nameEn: text(60),
    courierAppNameAr: text(60),
    courierAppNameEn: text(60),
    merchantPortalNameAr: text(60),
    merchantPortalNameEn: text(60),
    adminPortalNameAr: text(60),
    adminPortalNameEn: text(60),
    descriptionAr: optionalText(300),
    descriptionEn: optionalText(300),
    primaryColor: hexColor,
    secondaryColor: hexColor,
    accentColor: hexColor,
    defaultTheme: z.enum(['light', 'dark', 'system']),
    logoLightFileId: fileRef,
    logoDarkFileId: fileRef,
    faviconFileId: fileRef,
    supportPhone: z
      .string()
      .regex(/^\+[1-9][0-9]{6,14}$/, 'an international number like +967…')
      .nullable(),
    supportEmail: z.email().max(200).nullable(),
    websiteUrl: httpsUrl,
    termsUrl: httpsUrl,
    privacyUrl: httpsUrl,
    facebookUrl: httpsUrl,
    instagramUrl: httpsUrl,
    xUrl: httpsUrl,
    companyLegalName: optionalText(120),
  })
  .strict();

// ── The look of every report staff print or download (T-SETTLEMENT-010) ─────────────
const lineOf = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\r\n]*$/, 'one line')
    .nullable();
const signatures = z.array(text(60)).max(4);
const reportOptions = z
  .object({
    titleAr: lineOf(80).optional(),
    titleEn: lineOf(80).optional(),
    noteAr: optionalText(300).optional(),
    noteEn: optionalText(300).optional(),
    orientation: z.enum(['PORTRAIT', 'LANDSCAPE']).optional(),
    /** Optional columns this report leaves out; without the list, the report's own habit. */
    hiddenColumns: z
      .array(z.string().regex(/^[a-z]{1,30}$/))
      .max(10)
      .optional(),
    /** Lines that explain the line above them. */
    details: z.boolean().optional(),
    signatures: z.boolean().optional(),
  })
  .strict();
const reportDesign = z
  .object({
    /** BRAND: the logo of the platform's branding; OWN: `logoFileId`. */
    logoSource: z.enum(['BRAND', 'OWN', 'NONE']),
    logoFileId: fileRef,
    logoPosition: z.enum(['START', 'CENTER', 'END']),
    /** Empty: the platform's name. */
    companyNameAr: lineOf(120),
    companyNameEn: lineOf(120),
    addressAr: lineOf(200),
    addressEn: lineOf(200),
    taxNumber: lineOf(40),
    registrationNumber: lineOf(40),
    phone: lineOf(40),
    email: z.email().max(200).nullable(),
    website: lineOf(120),
    headerTextAr: lineOf(160),
    headerTextEn: lineOf(160),
    footerTextAr: lineOf(160),
    footerTextEn: lineOf(160),
    accentColor: hexColor,
    paper: z.enum(['A4', 'LETTER']),
    orientation: z.enum(['AUTO', 'PORTRAIT', 'LANDSCAPE']),
    textSize: z.enum(['SMALL', 'NORMAL', 'LARGE']),
    pageNumbers: z.boolean(),
    /** When it was made, and by whom. */
    printedLine: z.boolean(),
    signaturesAr: signatures,
    signaturesEn: signatures,
    reports: z.partialRecord(z.enum(REPORT_NAMES), reportOptions),
  })
  .strict()
  .refine((d) => d.logoSource !== 'OWN' || d.logoFileId !== null, {
    path: ['logoFileId'],
    message: 'upload the logo first',
  });

function define<T>(d: PolicyDefinition<T>): PolicyDefinition<T> {
  return d;
}

export const POLICIES = {
  'dispatch.radii': define({
    key: 'dispatch.radii',
    family: 'dispatch',
    title: 'Courier search radii',
    description:
      'Distances from the branch searched in turn for an online courier (straight line). The last one is the maximum.',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET', 'REGION', 'CITY', 'MERCHANT', 'STORE'],
    permission: 'policies.operations.manage',
    schema: dispatchRadii,
    fields: [
      {
        name: 'stepsMeters',
        label: 'Radii, smallest first',
        unit: 'meters',
        kind: 'int_list',
        min: 100,
        max: 50_000,
        minItems: 1,
        maxItems: 5,
      },
    ],
    defaultValue: { stepsMeters: [3000, 5000, 8000] },
    appliesTo:
      'The next search step of every searching delivery. An assigned courier is never changed.',
  }),
  'dispatch.timing': define({
    key: 'dispatch.timing',
    family: 'dispatch',
    title: 'Dispatch timing',
    description:
      'Search starts this long before the preparation estimate ends (a planning estimate, not a road ETA); how long a courier has to answer an offer; how fresh a location must be.',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET', 'REGION', 'CITY', 'MERCHANT', 'STORE'],
    permission: 'policies.operations.manage',
    schema: dispatchTiming,
    fields: [
      {
        name: 'leadTimeMinutes',
        label: 'Lead time before ready',
        unit: 'minutes',
        kind: 'int',
        min: 0,
        max: 120,
      },
      {
        name: 'offerTtlSeconds',
        label: 'Offer expires after',
        unit: 'seconds',
        kind: 'int',
        min: 15,
        max: 300,
      },
      {
        name: 'locationMaxAgeSeconds',
        label: 'Location must be newer than',
        unit: 'seconds',
        kind: 'int',
        min: 15,
        max: 1800,
      },
    ],
    defaultValue: { leadTimeMinutes: 10, offerTtlSeconds: 45, locationMaxAgeSeconds: 120 },
    appliesTo:
      'Deliveries and offers created after the change. Existing dispatch times and offer expiries stay.',
  }),
  'dispatch.escalation': define({
    key: 'dispatch.escalation',
    family: 'dispatch',
    title: 'Escalation to Operations',
    description:
      'A searching delivery is flagged for manual assignment after this many offers or minutes.',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET', 'REGION', 'CITY'],
    permission: 'policies.operations.manage',
    schema: dispatchEscalation,
    fields: [
      { name: 'afterOffers', label: 'After offers', unit: 'count', kind: 'int', min: 1, max: 50 },
      {
        name: 'afterMinutes',
        label: 'Or after searching for',
        unit: 'minutes',
        kind: 'int',
        min: 1,
        max: 120,
      },
    ],
    defaultValue: { afterOffers: 5, afterMinutes: 5 },
    appliesTo: 'The next search step of every searching delivery.',
  }),
  'dispatch.store_leg': define({
    key: 'dispatch.store_leg',
    family: 'dispatch',
    title: "Merchant couriers' turn before the platform",
    description:
      'For branches that try their own couriers first: after this many offers or minutes without one of them accepting, the delivery goes to platform couriers (D-014).',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET', 'REGION', 'CITY'],
    permission: 'policies.operations.manage',
    schema: dispatchStoreLeg,
    fields: [
      { name: 'maxOffers', label: 'At most offers', unit: 'count', kind: 'int', min: 1, max: 50 },
      {
        name: 'maxMinutes',
        label: 'At most waiting',
        unit: 'minutes',
        kind: 'int',
        min: 1,
        max: 120,
      },
    ],
    defaultValue: { maxOffers: 5, maxMinutes: 5 },
    appliesTo: 'The next search step of every delivery still offered to the branch’s own couriers.',
  }),
  'order.acceptance': define({
    key: 'order.acceptance',
    family: 'orders',
    title: 'Merchant acceptance',
    description: 'Time the branch has to accept a new order, and when it is reminded.',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET', 'REGION', 'CITY', 'MERCHANT', 'STORE'],
    permission: 'policies.operations.manage',
    schema: orderAcceptance,
    fields: [
      {
        name: 'timeoutMinutes',
        label: 'Order expires after',
        unit: 'minutes',
        kind: 'int',
        min: 2,
        max: 120,
      },
      {
        name: 'reminderMinutes',
        label: 'Remind the branch after',
        unit: 'minutes',
        kind: 'int',
        min: 1,
        max: 60,
      },
    ],
    defaultValue: { timeoutMinutes: 8, reminderMinutes: 3 },
    appliesTo: 'Orders placed after the change. Existing deadlines are stored on each order.',
  }),
  'order.arrival': define({
    key: 'order.arrival',
    family: 'orders',
    title: 'Arrival time shown to customers',
    description:
      "The range customers see before and after ordering (D-175): the branch's preparation time, the way from the branch by straight line, and the handover. Counted from the store's acceptance. A planning estimate, not a road time; a late order brings no compensation.",
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET', 'REGION', 'CITY'],
    permission: 'policies.operations.manage',
    schema: orderArrival,
    fields: [
      { name: 'enabled', label: 'Show an arrival time', unit: 'flag', kind: 'bool' },
      {
        name: 'minutesPerKm',
        label: 'Minutes for each km of straight line',
        unit: 'minutes',
        kind: 'int',
        min: 1,
        max: 30,
      },
      {
        name: 'handoverMinutes',
        label: 'Pickup at the store and handover at the door',
        unit: 'minutes',
        kind: 'int',
        min: 0,
        max: 60,
      },
      {
        name: 'rangeMinutes',
        label: 'Width of the range (a multiple of 5)',
        unit: 'minutes',
        kind: 'int',
        min: 10,
        max: 60,
      },
    ],
    defaultValue: { enabled: true, minutesPerKm: 4, handoverMinutes: 8, rangeMinutes: 10 },
    appliesTo:
      'Store lists and quotes after the change. Each order keeps the range its customer was shown.',
  }),
  'order.scheduled': define({
    key: 'order.scheduled',
    family: 'orders',
    title: 'Orders for a later time',
    description:
      'Customers choose a delivery window when ordering (D-100 to D-116). Off until switched on for the market; a store type must also be allowed there and the store must switch it on.',
    scopes: ['MARKET'],
    permission: 'policies.operations.manage',
    schema: orderScheduled,
    fields: [
      { name: 'enabled', label: 'Offer orders for later', unit: 'flag', kind: 'bool' },
      {
        name: 'daysAhead',
        label: 'Book at most this many days ahead',
        unit: 'days',
        kind: 'int',
        min: 1,
        max: 14,
      },
      {
        name: 'windowMinutes',
        label: 'Length of a delivery window',
        unit: 'minutes',
        kind: 'int',
        min: 15,
        max: 240,
      },
      {
        name: 'minNoticeMinutes',
        label: 'Shortest notice before a window',
        unit: 'minutes',
        kind: 'int',
        min: 30,
        max: 1440,
      },
      {
        name: 'answerMinutes',
        label: 'Store answer time',
        unit: 'minutes',
        kind: 'int',
        min: 5,
        max: 240,
      },
      {
        name: 'minAnswerMinutes',
        label: 'Shortest answer time a window may leave',
        unit: 'minutes',
        kind: 'int',
        min: 1,
        max: 60,
      },
      {
        name: 'travelAllowanceMinutes',
        label: 'Travel time allowed for delivery',
        unit: 'minutes',
        kind: 'int',
        min: 0,
        max: 240,
      },
      {
        name: 'cancelDeadlineMinutes',
        label: 'Customer cancellation closes before the window',
        unit: 'minutes',
        kind: 'int',
        min: 0,
        max: 1440,
      },
      {
        name: 'completedOrdersForCash',
        label: 'Completed orders needed to pay cash',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 1000,
      },
      {
        name: 'newOpenOrders',
        label: 'New customers: open later orders',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 10,
      },
      {
        name: 'establishedOpenOrders',
        label: 'Established customers: open later orders',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 10,
      },
      {
        name: 'defaultOrdersPerWindow',
        label: 'Orders per window when the store sets none',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 500,
      },
    ],
    defaultValue: {
      enabled: false,
      daysAhead: 3,
      windowMinutes: 60,
      minNoticeMinutes: 120,
      answerMinutes: 30,
      minAnswerMinutes: 10,
      travelAllowanceMinutes: 30,
      cancelDeadlineMinutes: 120,
      completedOrdersForCash: 1,
      newOpenOrders: 1,
      establishedOpenOrders: 2,
      defaultOrdersPerWindow: 5,
    },
    appliesTo:
      'Windows offered and orders placed after the change. Orders already placed keep their window, deadlines and travel time.',
  }),
  'payment.methods': define({
    key: 'payment.methods',
    family: 'orders',
    title: 'Payment methods',
    description:
      'Which payment methods customers can use (D-018). Cash on delivery also needs a courier cash limit in the market. Card payment needs an online payment window and an enabled provider route.',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET'],
    permission: 'policies.finance.manage',
    schedulable: true,
    schema: paymentMethods,
    fields: [
      { name: 'cashOnDelivery', label: 'Cash on delivery', unit: 'flag', kind: 'bool' },
      { name: 'card', label: 'Card payment (hosted page)', unit: 'flag', kind: 'bool' },
    ],
    defaultValue: { cashOnDelivery: true },
    appliesTo:
      'Quotes and orders made after the change, including confirming an earlier quote. Placed orders keep their method.',
  }),
  'payments.online_store_courier': define({
    key: 'payments.online_store_courier',
    family: 'orders',
    title: 'Online payment with store couriers',
    description:
      "Whether customers may pay online at branches that deliver with their own couriers (D-056). The platform's income is then the commission only; the delivery fee belongs to the store. A development posting rule that no accountant has reviewed. Off by default.",
    scopes: ['MARKET'],
    permission: 'policies.finance.manage',
    schema: onlineStoreCourier,
    fields: [{ name: 'enabled', label: 'Allow online payment', unit: 'flag', kind: 'bool' }],
    defaultValue: { enabled: false },
    appliesTo:
      'Quotes and orders made after the change. Online orders already placed are still delivered and recorded.',
  }),
  'payments.online_collection': define({
    key: 'payments.online_collection',
    family: 'orders',
    title: 'Online payment window',
    description:
      'How long a customer has to pay an online order, the grace period after it and the attempts allowed (ADR-0036). Capture at checkout is the only approved mode (D-028). No window is approved yet (D-029), so online payment stays unavailable until Finance sets one.',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET'],
    permission: 'policies.finance.manage',
    schedulable: true,
    schema: onlineCollection,
    fields: [
      {
        name: 'paymentWindowSeconds',
        label: 'Time to pay',
        unit: 'seconds',
        kind: 'int',
        min: 300,
        max: 86_400,
      },
      {
        name: 'expiryGraceSeconds',
        label: 'Grace after the deadline',
        unit: 'seconds',
        kind: 'int',
        min: 0,
        max: 900,
      },
      {
        name: 'maxAttemptsPerPayment',
        label: 'Payment attempts allowed',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 5,
      },
    ],
    defaultValue: null,
    appliesTo:
      'Online orders placed after the change. Each order keeps the window, grace and attempt limit it was placed with.',
  }),
  'order.minimum': define({
    key: 'order.minimum',
    family: 'orders',
    title: 'Minimum order',
    description:
      "Smallest items total the platform accepts, by market, city or delivery zone (D-011). A branch's own minimum may be higher; the higher of the two applies.",
    scopes: ['MARKET', 'CITY', 'SERVICE_AREA'],
    permission: 'policies.finance.manage',
    schedulable: true,
    schema: orderMinimum,
    fields: [{ name: 'amount', label: 'Minimum items total', unit: 'minor_units', kind: 'money' }],
    defaultValue: null,
    appliesTo: 'Quotes and orders made after the change, including confirming an earlier quote.',
  }),
  'ordering.amendments': define({
    key: 'ordering.amendments',
    family: 'orders',
    title: 'Unavailable-item response',
    description: 'D-027: customer response time and action when an ASK_ME amendment expires.',
    scopes: ['MARKET'],
    permission: 'policies.operations.manage',
    schema: z
      .object({
        responseSeconds: int(30, 3600),
        onExpiry: z.enum(['CANCEL', 'REMOVE_AND_CONTINUE']),
      })
      .strict(),
    fields: [
      {
        name: 'responseSeconds',
        label: 'Response time',
        unit: 'seconds',
        kind: 'int',
        min: 30,
        max: 3600,
      },
      {
        name: 'onExpiry',
        label: 'On expiry',
        unit: 'none',
        kind: 'choice',
        options: ['CANCEL', 'REMOVE_AND_CONTINUE'],
      },
    ],
    defaultValue: null,
    appliesTo:
      'New amendments in this market; each amendment snapshots its deadline and expiry action.',
  }),
  'checkout.quote': define({
    key: 'checkout.quote',
    family: 'orders',
    title: 'Quote validity',
    description: 'How long a checkout price quote can be confirmed.',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET'],
    permission: 'policies.operations.manage',
    schema: checkoutQuote,
    fields: [
      {
        name: 'validityMinutes',
        label: 'Valid for',
        unit: 'minutes',
        kind: 'int',
        min: 1,
        max: 60,
      },
    ],
    defaultValue: { validityMinutes: 5 },
    appliesTo: 'Quotes created after the change.',
  }),
  'customer.cash_orders': define({
    key: 'customer.cash_orders',
    family: 'customers',
    title: 'Active cash orders per customer',
    description:
      'Customers with at least the given number of completed orders (and account age) are established and may have more cash orders in progress at once (D-021). Only completed orders count.',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET'],
    permission: 'policies.operations.manage',
    schema: customerCashOrders,
    fields: [
      {
        name: 'newActiveOrders',
        label: 'New customers: active cash orders',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 10,
      },
      {
        name: 'establishedActiveOrders',
        label: 'Established customers: active cash orders',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 10,
      },
      {
        name: 'establishedAfterCompletedOrders',
        label: 'Established after completed orders',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 1000,
      },
      {
        name: 'minAccountAgeDays',
        label: 'And account at least',
        unit: 'days',
        kind: 'int',
        min: 0,
        max: 3650,
      },
    ],
    defaultValue: {
      newActiveOrders: 1,
      establishedActiveOrders: 2,
      establishedAfterCompletedOrders: 5,
      minAccountAgeDays: 0,
    },
    appliesTo: 'The next order placement. Existing orders are not affected.',
  }),
  'customer.cash_value_limit': define({
    key: 'customer.cash_value_limit',
    family: 'customers',
    title: 'Largest cash order',
    description:
      'The largest payable total of one cash order, for new and for established customers (as defined under active cash orders). Leave a field empty for no limit. Off until set (D-021).',
    // Money: only where there is exactly one currency.
    scopes: ['MARKET'],
    permission: 'policies.finance.manage',
    schema: customerCashValueLimit,
    fields: [
      {
        name: 'newMaxPayable',
        label: 'New customers: largest cash order',
        unit: 'minor_units',
        kind: 'money',
        optional: true,
      },
      {
        name: 'establishedMaxPayable',
        label: 'Established customers: largest cash order',
        unit: 'minor_units',
        kind: 'money',
        optional: true,
      },
    ],
    defaultValue: null,
    appliesTo:
      'The next quote and order placement. Placed orders are not affected, also when a later change raises their total.',
  }),
  'customer.cash_frequency_limit': define({
    key: 'customer.cash_frequency_limit',
    family: 'customers',
    title: 'Cash orders in a period',
    description:
      'The most cash orders one customer may place in a market within a rolling period. Orders ended by the store, courier or platform are not counted. Leave both fields empty for no limit. Off until set (D-021).',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET'],
    permission: 'policies.operations.manage',
    schema: customerCashFrequencyLimit,
    fields: [
      {
        name: 'maxOrders',
        label: 'Most cash orders',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 1000,
        optional: true,
      },
      {
        name: 'windowHours',
        label: 'Within',
        unit: 'hours',
        kind: 'int',
        min: 1,
        max: 720,
        optional: true,
      },
    ],
    defaultValue: null,
    appliesTo: 'The next quote and order placement. Placed orders are not affected.',
  }),
  'customer.no_show_review': define({
    key: 'customer.no_show_review',
    family: 'customers',
    title: 'No-show review',
    description:
      'A customer with this many failed deliveries they caused (confirmed when the incident is resolved) within the window cannot place new cash orders until Operations reviews and lifts the block (D-021).',
    // Platform only: failures are counted across all markets.
    scopes: ['PLATFORM'],
    permission: 'policies.operations.manage',
    schema: customerNoShows,
    fields: [
      { name: 'noShows', label: 'Failed deliveries', unit: 'count', kind: 'int', min: 1, max: 20 },
      { name: 'windowDays', label: 'Within', unit: 'days', kind: 'int', min: 1, max: 365 },
    ],
    defaultValue: { noShows: 2, windowDays: 30 },
    appliesTo: 'The next order placement. Orders already placed are not affected.',
  }),
  'support.tickets': define({
    key: 'support.tickets',
    family: 'platform',
    title: 'Support tickets',
    description:
      'How many unresolved tickets an account may have at once, and how long a reply still reopens a resolved ticket before it is closed. A ticket about an order follows the order’s market.',
    scopes: ['PLATFORM', 'MARKET'],
    permission: 'policies.operations.manage',
    schema: supportTickets,
    fields: [
      {
        name: 'maxOpenPerRequester',
        label: 'Unresolved tickets per account',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 50,
      },
      {
        name: 'reopenWindowDays',
        label: 'A reply reopens a resolved ticket for',
        unit: 'days',
        kind: 'int',
        min: 1,
        max: 90,
      },
    ],
    // Engineering defaults (T-SUPPORT-001), not an approved service level.
    defaultValue: { maxOpenPerRequester: 5, reopenWindowDays: 7 },
    appliesTo:
      'The next ticket, reply or closing run, including tickets already resolved. Closed tickets stay closed.',
  }),
  'reviews.rules': define({
    key: 'reviews.rules',
    family: 'platform',
    title: 'Reviews',
    description:
      'Whether customers can review delivered orders, for how long, how long a review stays editable, whether comments are public (never with the customer’s identity), and how many reviews a branch needs before its average is shown.',
    scopes: ['PLATFORM', 'MARKET'],
    permission: 'policies.operations.manage',
    schema: reviewRules,
    fields: [
      { name: 'enabled', label: 'Reviews enabled', unit: 'flag', kind: 'bool' },
      {
        name: 'windowDays',
        label: 'An order can be reviewed for',
        unit: 'days',
        kind: 'int',
        min: 1,
        max: 90,
      },
      {
        name: 'editWindowHours',
        label: 'A review stays editable for',
        unit: 'hours',
        kind: 'int',
        min: 0,
        max: 168,
      },
      { name: 'publicComments', label: 'Show comments publicly', unit: 'flag', kind: 'bool' },
      {
        name: 'minCountForAverage',
        label: 'Reviews needed to show the average',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 1000,
      },
    ],
    // Engineering defaults (T-REVIEW-001), not approved product rules.
    defaultValue: {
      enabled: true,
      windowDays: 14,
      editWindowHours: 24,
      publicComments: false,
      minCountForAverage: 5,
    },
    appliesTo:
      'The next screen and review. A review already written keeps the edit deadline it was given.',
  }),
  'delivery.unreachable': define({
    key: 'delivery.unreachable',
    family: 'couriers',
    title: 'Unreachable customer',
    description:
      'Before reporting "customer unreachable" the courier must log this many contact attempts and wait this long after setting off (D-009).',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET', 'SERVICE_AREA'],
    permission: 'policies.operations.manage',
    schema: deliveryUnreachable,
    fields: [
      {
        name: 'minContactAttempts',
        label: 'Contact attempts',
        unit: 'count',
        kind: 'int',
        min: 0,
        max: 10,
      },
      {
        name: 'waitMinutes',
        label: 'Wait at least',
        unit: 'minutes',
        kind: 'int',
        min: 0,
        max: 60,
      },
    ],
    defaultValue: { minContactAttempts: 2, waitMinutes: 10 },
    appliesTo: 'The next failure report.',
  }),
  'delivery.contact': define({
    key: 'delivery.contact',
    family: 'couriers',
    title: 'Customer contact with the courier',
    description:
      "What the customer may use to reach the courier who holds their order (D-172), from the assignment until the delivery ends. A call shows the customer the courier's own number: there is no masked number.",
    scopes: ['PLATFORM', 'MARKET'],
    permission: 'policies.operations.manage',
    schema: deliveryContact,
    fields: [
      { name: 'showName', label: "Show the courier's first name", unit: 'flag', kind: 'bool' },
      {
        name: 'call',
        label: "Allow calls (shows the courier's number)",
        unit: 'flag',
        kind: 'bool',
      },
      { name: 'chat', label: 'Allow messages', unit: 'flag', kind: 'bool' },
    ],
    defaultValue: { showName: true, call: true, chat: true },
    appliesTo: 'At once, also for deliveries under way.',
  }),
  'delivery.tracking': define({
    key: 'delivery.tracking',
    family: 'couriers',
    title: 'Customer live tracking',
    description:
      "When the customer sees the courier's position on their own order (plan §16.3): never before pickup or after the delivery ends, only a recent accepted fix, rounded by the server. The defaults are engineering values, not approved ones.",
    scopes: ['PLATFORM', 'MARKET'],
    permission: 'policies.operations.manage',
    schema: deliveryTracking,
    fields: [
      { name: 'enabled', label: 'Show the position', unit: 'flag', kind: 'bool' },
      {
        name: 'visibleFrom',
        label: 'Visible from',
        unit: 'none',
        kind: 'choice',
        options: ['PICKED_UP', 'EN_ROUTE'],
      },
      {
        name: 'maxAgeSeconds',
        label: 'Hide a position older than',
        unit: 'seconds',
        kind: 'int',
        min: 15,
        max: 600,
      },
      {
        name: 'minIntervalSeconds',
        label: 'Update the customer at most every',
        unit: 'seconds',
        kind: 'int',
        min: 5,
        max: 300,
      },
      {
        name: 'decimals',
        label: 'Coordinate decimals',
        unit: 'count',
        kind: 'int',
        min: 3,
        max: 5,
      },
    ],
    defaultValue: {
      enabled: true,
      visibleFrom: 'EN_ROUTE' as 'PICKED_UP' | 'EN_ROUTE',
      maxAgeSeconds: 60,
      minIntervalSeconds: 10,
      decimals: 4,
    },
    appliesTo: 'At once, to the next position shown.',
  }),
  'delivery.pin': define({
    key: 'delivery.pin',
    family: 'couriers',
    title: 'Delivery confirmation PIN',
    description:
      "For deliveries that need the customer's 6-digit PIN (D-025): wrong codes allowed before only support can confirm the handover, how long an issued code stays valid, and how many codes the customer may get. A new code replaces the old one; wrong attempts still count.",
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET'],
    permission: 'policies.operations.manage',
    schema: deliveryPin,
    fields: [
      {
        name: 'maxAttempts',
        label: 'Wrong codes allowed',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 10,
      },
      {
        name: 'validityMinutes',
        label: 'Code valid for',
        unit: 'minutes',
        kind: 'int',
        min: 5,
        max: 240,
      },
      {
        name: 'maxIssues',
        label: 'Codes a customer may get',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 10,
      },
    ],
    // The owner's defaults (D-025 as updated in session 28).
    defaultValue: { maxAttempts: 5, validityMinutes: 30, maxIssues: 3 },
    appliesTo: 'Couriers assigned after the change. Codes already issued keep their limits.',
  }),
  'delivery.pin_cash_threshold': define({
    key: 'delivery.pin_cash_threshold',
    family: 'couriers',
    title: 'PIN for large cash deliveries',
    description:
      "Cash deliveries with at least this much to collect need the customer's PIN at handover (the higher-risk cash rule of D-025). Online-paid deliveries always need it. Without a value, cash deliveries do not.",
    scopes: ['MARKET'],
    permission: 'policies.operations.manage',
    schema: deliveryPinCash,
    fields: [
      { name: 'atOrAbove', label: 'Cash to collect at least', unit: 'minor_units', kind: 'money' },
    ],
    defaultValue: null,
    appliesTo: 'Orders accepted after the change.',
  }),
  'delivery.pin_risk': define({
    key: 'delivery.pin_risk',
    family: 'couriers',
    title: 'PIN for higher-risk cash deliveries',
    description:
      "Which cash deliveries need the customer's PIN besides the cash threshold (D-025): every cash order, orders of customers who are not yet established (the D-021 rule of this market), or customers with at least this many failed deliveries they caused (unreachable, wrong address, refused) in the look-back window. 0 failed deliveries = off. Online-paid deliveries always need the PIN.",
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET', 'SERVICE_AREA'],
    permission: 'policies.operations.manage',
    schema: deliveryPinRisk,
    fields: [
      { name: 'allCashOrders', label: 'Every cash order', unit: 'flag', kind: 'bool' },
      { name: 'newCustomers', label: 'Customers not yet established', unit: 'flag', kind: 'bool' },
      {
        name: 'failedDeliveriesAtLeast',
        label: 'Failed deliveries caused by the customer, at least',
        unit: 'count',
        kind: 'int',
        min: 0,
        max: 20,
      },
      {
        name: 'failedDeliveriesLookbackDays',
        label: 'Counted over the last',
        unit: 'days',
        kind: 'int',
        min: 1,
        max: 365,
      },
    ],
    // All rules off until a market turns them on (D-025: no invented risk thresholds).
    defaultValue: {
      allCashOrders: false,
      newCustomers: false,
      failedDeliveriesAtLeast: 0,
      failedDeliveriesLookbackDays: 90,
    },
    appliesTo: 'Orders accepted after the change.',
  }),
  'settlement.merchant_schedule': settlementSchedulePolicy(
    'settlement.merchant_schedule',
    'merchants',
    'Merchant settlement schedule',
  ),
  'settlement.courier_schedule': settlementSchedulePolicy(
    'settlement.courier_schedule',
    'couriers',
    'Courier earnings schedule',
  ),
  'settlement.payouts': define({
    key: 'settlement.payouts',
    family: 'merchants',
    title: 'Settlement payouts',
    description:
      'How approved statements are paid. No method is enabled until set, so nothing can be paid. The platform bears payout fees (D-041).',
    scopes: ['PLATFORM', 'MARKET'],
    permission: 'policies.finance.manage',
    schedulable: true,
    editor: 'settlement',
    schema: settlementPayouts,
    fields: [
      {
        name: 'methods',
        label: 'Allowed methods',
        unit: 'none',
        kind: 'choice',
        options: ['BANK_TRANSFER', 'CASH', 'PROVIDER'],
      },
      {
        name: 'proposalExpiryHours',
        label: 'A proposal expires after',
        unit: 'hours',
        kind: 'int',
        min: 1,
        max: 720,
      },
      {
        name: 'feeBearer',
        label: 'Fees borne by',
        unit: 'none',
        kind: 'choice',
        options: ['PLATFORM'],
      },
      { name: 'maxSinglePayoutMinor', label: 'Largest single payout', unit: 'none', kind: 'text' },
    ],
    defaultValue: { methods: [], proposalExpiryHours: 72, feeBearer: 'PLATFORM' },
    appliesTo: 'Payouts prepared after the change.',
  }),
  'settlement.destination_after_return': define({
    key: 'settlement.destination_after_return',
    family: 'merchants',
    title: 'Payout account after a bank return',
    description:
      'Whether a returned payout makes its bank account need verification again before the next payout. On by default (D-052, approved as a development choice); a market can turn it off.',
    scopes: ['PLATFORM', 'MARKET'],
    permission: 'policies.finance.manage',
    schema: z.object({ requireReverification: z.boolean() }).strict(),
    fields: [
      {
        name: 'requireReverification',
        label: 'Verify the account again after a bank return',
        unit: 'flag',
        kind: 'bool',
      },
    ],
    defaultValue: { requireReverification: true },
    appliesTo: 'Returns approved after the change.',
  }),
  'settlement.reconciliation': define({
    key: 'settlement.reconciliation',
    family: 'platform',
    title: 'Payout reconciliation',
    description:
      'How a provider payout with an unclear outcome is checked, when Finance is told, and when "not found at the provider" may be proposed as failed (evidence and a second person always). The defaults are the development values proposed for payments (D-033).',
    scopes: ['PLATFORM', 'MARKET'],
    permission: 'policies.finance.manage',
    editor: 'settlement',
    schema: settlementReconciliation,
    fields: [
      {
        name: 'notFoundMinAgeSeconds',
        label: 'An unclear payout may fail after',
        unit: 'seconds',
        kind: 'int',
        min: 86400,
        max: 2592000,
      },
      {
        name: 'firstDelaySeconds',
        label: 'First provider check after',
        unit: 'seconds',
        kind: 'int',
        min: 10,
        max: 3600,
      },
      {
        name: 'multiplierBps',
        label: 'Backoff multiplier (basis points)',
        unit: 'count',
        kind: 'int',
        min: 15000,
        max: 40000,
      },
      {
        name: 'maxDelaySeconds',
        label: 'Longest time between checks',
        unit: 'seconds',
        kind: 'int',
        min: 300,
        max: 86400,
      },
      {
        name: 'escalateAfterChecks',
        label: 'Escalate to Finance after checks',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 50,
      },
      {
        name: 'escalateAfterSeconds',
        label: 'Escalate to Finance after age',
        unit: 'seconds',
        kind: 'int',
        min: 300,
        max: 604800,
      },
      {
        name: 'processingStaleSeconds',
        label: 'A provider payout may stay processing for',
        unit: 'seconds',
        kind: 'int',
        min: 300,
        max: 604800,
      },
      {
        name: 'notFoundConfirmations',
        label: '"Not found" checks (an hour apart) before a proposal',
        unit: 'count',
        kind: 'int',
        min: 2,
        max: 10,
      },
      {
        name: 'sweepSeconds',
        label: 'Reconciliation job cadence',
        unit: 'seconds',
        kind: 'int',
        min: 10,
        max: 600,
      },
      {
        name: 'providerTimeoutSeconds',
        label: 'A provider call counts as unknown after',
        unit: 'seconds',
        kind: 'int',
        min: 1,
        max: 120,
      },
    ],
    defaultValue: {
      notFoundMinAgeSeconds: 172_800,
      firstDelaySeconds: 60,
      multiplierBps: 20_000,
      maxDelaySeconds: 3600,
      escalateAfterChecks: 8,
      escalateAfterSeconds: 21_600,
      processingStaleSeconds: 3600,
      notFoundConfirmations: 3,
      sweepSeconds: 30,
      providerTimeoutSeconds: 15,
    },
    appliesTo: 'The next check of each open payout case and the next outcome recorded.',
  }),
  'ledger.adjustments': define({
    key: 'ledger.adjustments',
    family: 'platform',
    title: 'Ledger adjustments',
    description:
      'Which authorised adjustments Finance may propose (a second person approves each one) and how long a proposal stays open. A courier-recovery adjustment also needs the courier receivable offset enabled for the market. Pay reductions and merchant write-offs cannot be enabled yet.',
    scopes: ['PLATFORM'],
    permission: 'policies.finance.manage',
    editor: 'settlement',
    schema: ledgerAdjustments,
    fields: [
      {
        name: 'proposalExpiryHours',
        label: 'A proposal expires after',
        unit: 'hours',
        kind: 'int',
        min: 1,
        max: 720,
      },
      {
        name: 'enabledTemplates',
        label: 'Enabled adjustments',
        unit: 'none',
        kind: 'choice',
        options: ENABLEABLE_ADJUSTMENTS,
      },
    ],
    defaultValue: {
      proposalExpiryHours: 72,
      enabledTemplates: [
        'COMMISSION_UNDERCHARGED',
        'COMMISSION_OVERCHARGED',
        'MERCHANT_GOODWILL_CREDIT',
        'COURIER_GOODWILL_CREDIT',
        'REVERSAL',
      ],
    },
    appliesTo: 'Proposals made, and approvals given, after the change.',
  }),
  'settlement.courier_receivable_offset': define({
    key: 'settlement.courier_receivable_offset',
    family: 'couriers',
    title: 'Courier debt recovery from earnings',
    description:
      'Whether Finance may propose a per-case adjustment that recovers a reviewed courier debt from earnings (D-038). Debt is never deducted automatically; each case needs two people. Off by default.',
    scopes: ['MARKET'],
    permission: 'policies.finance.manage',
    editor: 'settlement',
    schema: settlementCourierReceivableOffset,
    fields: [{ name: 'enabled', label: 'Allow recovery adjustments', unit: 'flag', kind: 'bool' }],
    defaultValue: { enabled: false },
    appliesTo: 'Recovery adjustments proposed or approved after the change.',
  }),
  'accounting.office_cash': define({
    key: 'accounting.office_cash',
    family: 'platform',
    title: 'Office and courier cash',
    description:
      'Which office and courier cash records Finance may make (D-173). Each needs two people. Development posting rules that no accountant has reviewed: in production they stay refused until the deployment allows them. All off by default.',
    scopes: ['MARKET'],
    permission: 'policies.finance.manage',
    schema: officeCash,
    fields: [
      { name: 'bankDeposits', label: 'Bank deposits', unit: 'flag', kind: 'bool' },
      { name: 'officeCounts', label: 'Office cash counts', unit: 'flag', kind: 'bool' },
      {
        name: 'debtRepayments',
        label: 'Courier repays a debt in cash',
        unit: 'flag',
        kind: 'bool',
      },
      {
        name: 'shortagePayments',
        label: 'Courier brings missing cash',
        unit: 'flag',
        kind: 'bool',
      },
      { name: 'extraCash', label: 'Extra cash from a courier', unit: 'flag', kind: 'bool' },
      {
        name: 'companyTransfers',
        label: 'Transfers with the company books',
        unit: 'flag',
        kind: 'bool',
      },
      { name: 'bankCharges', label: 'Bank charges', unit: 'flag', kind: 'bool' },
      { name: 'bankName', label: 'Bank for deposits', unit: 'none', kind: 'text', optional: true },
    ],
    defaultValue: {
      bankDeposits: false,
      officeCounts: false,
      debtRepayments: false,
      shortagePayments: false,
      extraCash: false,
      companyTransfers: false,
      bankCharges: false,
    },
    appliesTo: 'Records made, and confirmations given, after the change.',
  }),
  'promotions.limits': define({
    key: 'promotions.limits',
    family: 'merchants',
    title: 'Offers and promo codes',
    description:
      'Limits of store offers and platform codes (ADR-0048). Without a value there are no store offers (percentage and days), no fixed-amount offers (highest amount) and no code can be activated (code amounts). Up to the own-approval budget one person may draft and activate a code; above it two people.',
    scopes: ['MARKET'],
    permission: 'policies.finance.manage',
    schema: promotionLimits,
    fields: [
      {
        name: 'maxOfferRateBps',
        label: 'Highest store offer (basis points)',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 10000,
        optional: true,
      },
      {
        name: 'maxOfferDays',
        label: 'Longest store offer',
        unit: 'days',
        kind: 'int',
        min: 1,
        max: 366,
        optional: true,
      },
      {
        name: 'maxOfferAmount',
        label: 'Highest fixed store offer',
        unit: 'minor_units',
        kind: 'money',
        optional: true,
      },
      {
        name: 'maxCodeBudget',
        label: 'Highest budget of one code',
        unit: 'minor_units',
        kind: 'money',
        optional: true,
      },
      {
        name: 'ownApprovalMaxBudget',
        label: 'One person may approve up to',
        unit: 'minor_units',
        kind: 'money',
        optional: true,
      },
    ],
    defaultValue: null,
    appliesTo:
      'Offers and codes created, activated or raised after the change. Running ones keep their terms.',
  }),
  'courier.cash_limit': define({
    key: 'courier.cash_limit',
    family: 'couriers',
    title: 'Courier cash exposure limit',
    description:
      'Most cash a courier may hold: cash collected and not yet handed in, plus the cash of deliveries in progress, plus the new delivery. Without a limit, cash deliveries are not offered or assigned (D-012).',
    scopes: ['MARKET', 'COURIER'],
    permission: 'policies.finance.manage',
    schedulable: true,
    schema: courierCashLimit,
    fields: [{ name: 'limit', label: 'Limit', unit: 'minor_units', kind: 'money' }],
    defaultValue: null,
    appliesTo: 'The next offer acceptance or assignment. Cash already held is never erased.',
  }),
  'merchant.debt_limit': define({
    key: 'merchant.debt_limit',
    family: 'merchants',
    title: 'Store debt limit',
    description:
      'Most a store may owe the platform (commission on cash its own couriers collected). At or above it, orders for its own couriers stop: platform couriers deliver a store-first branch, a store-couriers-only branch takes no new orders. Without a limit nothing is refused (D-074).',
    scopes: ['MARKET', 'MERCHANT'],
    permission: 'policies.finance.manage',
    schedulable: true,
    schema: merchantDebtLimit,
    fields: [
      { name: 'limit', label: 'Limit', unit: 'minor_units', kind: 'money' },
      {
        name: 'warnAtPercent',
        label: 'Warn the store from (% of the limit)',
        unit: 'none',
        kind: 'int',
        min: 1,
        max: 100,
        optional: true,
      },
    ],
    defaultValue: null,
    appliesTo: 'New quotes and orders, and dispatch. Orders already placed are never changed.',
  }),
  'courier.cash_remittance': define({
    key: 'courier.cash_remittance',
    family: 'couriers',
    title: 'Courier cash remittance',
    description:
      'Cash a courier has held longer than this is flagged as overdue in the daily reconciliation (D-012: daily by default). It only flags; it never blocks a courier or records a shortage.',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET'],
    permission: 'policies.finance.manage',
    schedulable: true,
    schema: courierCashRemittance,
    fields: [
      {
        name: 'dueAfterHours',
        label: 'Hand in within',
        unit: 'hours',
        kind: 'int',
        min: 1,
        max: 168,
      },
    ],
    defaultValue: { dueAfterHours: 24 },
    appliesTo: 'The next reconciliation and the reconciliation screen.',
  }),
  'payments.cash_answer': define({
    key: 'payments.cash_answer',
    family: 'customers',
    title: 'Answering about recorded cash',
    description:
      'How long after a cash delivery the customer can say whether the recorded cash is right and whether an extra amount was a tip (D-074g). No answer means an overpayment. 72 hours is a development value, not an approved rule.',
    scopes: ['PLATFORM', 'MARKET'],
    permission: 'policies.finance.manage',
    schema: customerCashAnswer,
    fields: [
      { name: 'hours', label: 'Answer within', unit: 'hours', kind: 'int', min: 1, max: 720 },
    ],
    defaultValue: { hours: 72 },
    appliesTo: 'Every unanswered cash delivery, including ones already delivered.',
  }),
  'orders.item_claims': define({
    key: 'orders.item_claims',
    family: 'customers',
    title: 'Wrong or missing item claims',
    description:
      'Lets a customer of a delivered cash order claim a wrong or missing item with a photo, within the time limit (D-074i: 24 hours for food, 3 days for other goods). The store and the courier can answer; two staff decide (D-173). The goodwill limit is the most that may be given when the cause is unknown: not set means none is given. Development rules; not confirmed by an accountant.',
    scopes: ['MARKET'],
    permission: 'policies.finance.manage',
    schema: itemClaims,
    fields: [
      { name: 'enabled', label: 'Accept claims', unit: 'flag', kind: 'bool' },
      {
        name: 'foodWindowHours',
        label: 'Time limit for food',
        unit: 'hours',
        kind: 'int',
        min: 1,
        max: 720,
      },
      {
        name: 'otherWindowHours',
        label: 'Time limit for other goods',
        unit: 'hours',
        kind: 'int',
        min: 1,
        max: 720,
      },
      {
        name: 'answerWindowHours',
        label: 'Store and courier answer within',
        unit: 'hours',
        kind: 'int',
        min: 1,
        max: 168,
      },
      {
        name: 'goodwillLimit',
        label: 'Goodwill limit (unknown cause)',
        unit: 'minor_units',
        kind: 'money',
        optional: true,
      },
    ],
    defaultValue: null,
    appliesTo:
      'Claims made from now on. A claim already made keeps its deadlines and is still decided.',
  }),
  'courier.own_change': define({
    key: 'courier.own_change',
    family: 'couriers',
    title: "Courier's own change money",
    description:
      "The most of their own change a platform courier may declare at the start of a shift (D-074f). Not set: couriers are not asked. It is never platform cash and never counts toward the courier's cash limit.",
    scopes: ['MARKET'],
    permission: 'policies.finance.manage',
    schedulable: true,
    schema: courierOwnChange,
    fields: [{ name: 'maximum', label: 'Maximum', unit: 'minor_units', kind: 'money' }],
    defaultValue: null,
    appliesTo: 'The next declaration. Earlier declarations are kept.',
  }),
  'payments.reconciliation': define({
    key: 'payments.reconciliation',
    family: 'platform',
    title: 'Payment reconciliation',
    description:
      'How unconfirmed payment and refund outcomes are checked with the provider and when a person is told (ADR-0036 §7). The thresholds are development values pending D-033. Nothing here can mark money as paid or refunded.',
    scopes: ['PLATFORM', 'MARKET'],
    permission: 'policies.finance.manage',
    schema: paymentReconciliation,
    fields: [
      {
        name: 'firstDelaySeconds',
        label: 'First check after',
        unit: 'seconds',
        kind: 'int',
        min: 10,
        max: 3600,
      },
      {
        name: 'multiplierBps',
        label: 'Backoff multiplier (basis points)',
        unit: 'count',
        kind: 'int',
        min: 15000,
        max: 40000,
      },
      {
        name: 'maxDelaySeconds',
        label: 'Longest time between checks',
        unit: 'seconds',
        kind: 'int',
        min: 300,
        max: 86400,
      },
      {
        name: 'escalateAfterChecks',
        label: 'Escalate after checks',
        unit: 'count',
        kind: 'int',
        min: 1,
        max: 50,
      },
      {
        name: 'escalateAfterSeconds',
        label: 'Escalate after age',
        unit: 'seconds',
        kind: 'int',
        min: 300,
        max: 604800,
      },
      {
        name: 'attemptPendingSeconds',
        label: 'Payment may stay processing for',
        unit: 'seconds',
        kind: 'int',
        min: 300,
        max: 86400,
      },
      {
        name: 'refundPendingSeconds',
        label: 'Refund may wait for confirmation for',
        unit: 'seconds',
        kind: 'int',
        min: 300,
        max: 604800,
      },
      {
        name: 'idempotencyReplayWindowSeconds',
        label: 'Provider call may be repeated within',
        unit: 'seconds',
        kind: 'int',
        min: 0,
        max: 43200,
      },
      {
        name: 'providerNotFoundMinAgeSeconds',
        label: 'Not found may be proposed after',
        unit: 'seconds',
        kind: 'int',
        min: 86400,
        max: 2592000,
      },
      {
        name: 'notFoundConfirmations',
        label: 'Not-found checks needed',
        unit: 'count',
        kind: 'int',
        min: 2,
        max: 10,
      },
      {
        name: 'sweepSeconds',
        label: 'Check interval',
        unit: 'seconds',
        kind: 'int',
        min: 10,
        max: 600,
      },
    ],
    defaultValue: {
      firstDelaySeconds: 60,
      multiplierBps: 20_000,
      maxDelaySeconds: 3600,
      escalateAfterChecks: 8,
      escalateAfterSeconds: 21_600,
      attemptPendingSeconds: 3600,
      refundPendingSeconds: 172_800,
      idempotencyReplayWindowSeconds: 3600,
      providerNotFoundMinAgeSeconds: 172_800,
      notFoundConfirmations: 3,
      sweepSeconds: 30,
    },
    appliesTo: 'The next check of each open case.',
  }),
  'payments.webhooks': define({
    key: 'payments.webhooks',
    family: 'platform',
    title: 'Payment webhook handling',
    description:
      'How strictly and how patiently payment provider webhooks are handled (ADR-0036 §5). Signature, environment and account checks cannot be switched off; the time tolerance is bounded.',
    scopes: ['PLATFORM'],
    permission: 'payments.providers.manage',
    schema: paymentWebhooks,
    fields: [
      {
        name: 'toleranceSeconds',
        label: 'Signature time tolerance',
        unit: 'seconds',
        kind: 'int',
        min: 60,
        max: 600,
      },
      {
        name: 'maxAttempts',
        label: 'Attempts before an event is dead',
        unit: 'count',
        kind: 'int',
        min: 3,
        max: 50,
      },
      {
        name: 'retryBaseSeconds',
        label: 'First retry delay',
        unit: 'seconds',
        kind: 'int',
        min: 5,
        max: 600,
      },
      {
        name: 'retryMaxSeconds',
        label: 'Longest retry delay',
        unit: 'seconds',
        kind: 'int',
        min: 60,
        max: 7200,
      },
      {
        name: 'sweepSeconds',
        label: 'Recovery sweep interval',
        unit: 'seconds',
        kind: 'int',
        min: 15,
        max: 600,
      },
      {
        name: 'unqueuedAfterSeconds',
        label: 'Re-queue events not picked up after',
        unit: 'seconds',
        kind: 'int',
        min: 30,
        max: 3600,
      },
    ],
    defaultValue: {
      toleranceSeconds: 300,
      maxAttempts: 10,
      retryBaseSeconds: 30,
      retryMaxSeconds: 1800,
      sweepSeconds: 60,
      unqueuedAfterSeconds: 120,
    },
    appliesTo: 'Webhooks received after the change.',
  }),
  'retention.notification_payloads': define({
    key: 'retention.notification_payloads',
    family: 'platform',
    title: 'Notification content retention',
    description:
      'How long the content of an in-app notification is kept (D-023); afterwards it is erased and no longer listed, and only its type, recipient, times and delivery result remain. An initial technical value, not a verified legal period.',
    scopes: ['PLATFORM'],
    permission: 'retention.manage',
    schema: retentionPeriod,
    fields: [{ name: 'days', label: 'Keep for', unit: 'days', kind: 'int', min: 7, max: 3650 }],
    defaultValue: { days: 90 },
    appliesTo: 'The next retention run. Erased content cannot be restored.',
  }),
  'retention.delivery_messages': define({
    key: 'retention.delivery_messages',
    family: 'platform',
    title: 'Customer and courier message retention',
    description:
      'How long the text of messages between customers and couriers is kept for complaints (D-172); afterwards it is erased, and only who wrote and when remain. An initial technical value, not a verified legal period.',
    scopes: ['PLATFORM'],
    permission: 'retention.manage',
    schema: retentionPeriod,
    fields: [{ name: 'days', label: 'Keep for', unit: 'days', kind: 'int', min: 7, max: 3650 }],
    defaultValue: { days: 90 },
    appliesTo: 'The next retention run. Erased messages cannot be restored.',
  }),
  'retention.message_addresses': define({
    key: 'retention.message_addresses',
    family: 'platform',
    title: 'Verification message address retention',
    description:
      'How long the phone number or email address that a code was sent to is kept with the request (D-023). An initial technical value, not a verified legal period.',
    scopes: ['PLATFORM'],
    permission: 'retention.manage',
    schema: retentionPeriod,
    fields: [{ name: 'days', label: 'Keep for', unit: 'days', kind: 'int', min: 7, max: 3650 }],
    defaultValue: { days: 90 },
    appliesTo: 'The next retention run. Erased addresses cannot be restored.',
  }),
  'retention.courier_latest_positions': define({
    key: 'retention.courier_latest_positions',
    family: 'platform',
    title: 'Latest courier position retention',
    description:
      'How long the last position of an off-duty courier with no delivery is kept (D-023). A courier on duty or on a delivery keeps it. An initial technical value, not a verified legal period.',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET'],
    permission: 'retention.manage',
    schema: shortRetentionPeriod,
    fields: [{ name: 'days', label: 'Keep for', unit: 'days', kind: 'int', min: 1, max: 30 }],
    defaultValue: { days: 1 },
    appliesTo: 'The next retention run. The next location report stores a new position.',
  }),
  'retention.audit_logs': define({
    key: 'retention.audit_logs',
    family: 'platform',
    title: 'Audit log retention',
    description:
      'How long sign-in, account security and profile view records are kept in the audit log (D-023). Every other audit record is kept. An initial technical value, not a verified legal period.',
    scopes: ['PLATFORM'],
    permission: 'retention.manage',
    schema: auditRetentionPeriod,
    fields: [{ name: 'days', label: 'Keep for', unit: 'days', kind: 'int', min: 365, max: 3650 }],
    defaultValue: { days: 730 },
    appliesTo: 'The next retention run. Deleted records cannot be restored.',
  }),
  'retention.payment_webhook_payloads': define({
    key: 'retention.payment_webhook_payloads',
    family: 'platform',
    title: 'Payment webhook payload retention',
    description:
      'How long the sanitized provider event payload is kept; afterwards only the event row and its hash remain (D-023). An initial technical value, not a verified legal period.',
    scopes: ['PLATFORM'],
    permission: 'retention.manage',
    schema: retentionPeriod,
    fields: [{ name: 'days', label: 'Keep for', unit: 'days', kind: 'int', min: 7, max: 3650 }],
    defaultValue: { days: 90 },
    appliesTo: 'The next retention run. Erased payloads cannot be restored.',
  }),
  'retention.courier_location_pings': define({
    key: 'retention.courier_location_pings',
    family: 'platform',
    title: 'Courier location history retention',
    description:
      'How long raw courier GPS points are kept (D-023). Older points are deleted by the nightly retention run unless a legal hold covers them. An initial technical value, not a verified legal period.',
    scopes: ['PLATFORM', 'COUNTRY', 'MARKET'],
    permission: 'retention.manage',
    schema: retentionPeriod,
    fields: [{ name: 'days', label: 'Keep for', unit: 'days', kind: 'int', min: 7, max: 3650 }],
    defaultValue: { days: 30 },
    appliesTo: 'The next retention run. Deleted points cannot be restored.',
  }),
  'merchant.invitation': define({
    key: 'merchant.invitation',
    family: 'merchants',
    title: 'Merchant invitation validity',
    description: 'How long an invitation to join a merchant can be accepted (D-022).',
    scopes: ['PLATFORM'],
    permission: 'policies.operations.manage',
    schema: merchantInvitation,
    fields: [
      { name: 'validityHours', label: 'Valid for', unit: 'hours', kind: 'int', min: 1, max: 168 },
    ],
    defaultValue: { validityHours: 24 },
    appliesTo: 'Invitations created after the change.',
  }),
  'merchant.courier_nomination': define({
    key: 'merchant.courier_nomination',
    family: 'merchants',
    title: 'Courier nomination validity',
    description: "How long a person can accept a merchant's courier nomination (D-022).",
    scopes: ['PLATFORM'],
    permission: 'policies.operations.manage',
    schema: merchantCourierNomination,
    fields: [
      { name: 'validityDays', label: 'Valid for', unit: 'days', kind: 'int', min: 1, max: 30 },
    ],
    defaultValue: { validityDays: 7 },
    appliesTo: 'Nominations created after the change.',
  }),
  'platform.branding': define({
    key: 'platform.branding',
    family: 'platform',
    title: 'Platform branding',
    description:
      'The one Wassel brand shown in the apps, portals, emails and receipts: names in Arabic and English, colours, logos, contact and legal links. A market can override it with its own text. Native app names, icons and store listings are set when an app is built, not here.',
    scopes: ['PLATFORM', 'MARKET'],
    permission: 'branding.manage',
    schema: platformBranding,
    editor: 'branding',
    fields: [
      { name: 'nameAr', label: 'Platform name (Arabic)', unit: 'none', kind: 'text' },
      { name: 'nameEn', label: 'Platform name (English)', unit: 'none', kind: 'text' },
      { name: 'courierAppNameAr', label: 'Courier app name (Arabic)', unit: 'none', kind: 'text' },
      { name: 'courierAppNameEn', label: 'Courier app name (English)', unit: 'none', kind: 'text' },
      {
        name: 'merchantPortalNameAr',
        label: 'Merchant portal name (Arabic)',
        unit: 'none',
        kind: 'text',
      },
      {
        name: 'merchantPortalNameEn',
        label: 'Merchant portal name (English)',
        unit: 'none',
        kind: 'text',
      },
      {
        name: 'adminPortalNameAr',
        label: 'Admin portal name (Arabic)',
        unit: 'none',
        kind: 'text',
      },
      {
        name: 'adminPortalNameEn',
        label: 'Admin portal name (English)',
        unit: 'none',
        kind: 'text',
      },
      { name: 'descriptionAr', label: 'Description (Arabic)', unit: 'none', kind: 'text' },
      { name: 'descriptionEn', label: 'Description (English)', unit: 'none', kind: 'text' },
      { name: 'primaryColor', label: 'Primary colour', unit: 'none', kind: 'color' },
      { name: 'secondaryColor', label: 'Secondary colour', unit: 'none', kind: 'color' },
      { name: 'accentColor', label: 'Accent colour', unit: 'none', kind: 'color' },
      {
        name: 'defaultTheme',
        label: 'Default theme',
        unit: 'none',
        kind: 'choice',
        options: ['light', 'dark', 'system'],
      },
      {
        name: 'logoLightFileId',
        label: 'Logo for light backgrounds',
        unit: 'none',
        kind: 'file',
        filePurpose: 'BRANDING_ASSET',
      },
      {
        name: 'logoDarkFileId',
        label: 'Logo for dark backgrounds',
        unit: 'none',
        kind: 'file',
        filePurpose: 'BRANDING_ASSET',
      },
      {
        name: 'faviconFileId',
        label: 'Favicon',
        unit: 'none',
        kind: 'file',
        filePurpose: 'BRANDING_ASSET',
      },
      { name: 'supportPhone', label: 'Support phone', unit: 'none', kind: 'text' },
      { name: 'supportEmail', label: 'Support email', unit: 'none', kind: 'text' },
      { name: 'websiteUrl', label: 'Website', unit: 'none', kind: 'url' },
      { name: 'termsUrl', label: 'Terms of use', unit: 'none', kind: 'url' },
      { name: 'privacyUrl', label: 'Privacy policy', unit: 'none', kind: 'url' },
      { name: 'facebookUrl', label: 'Facebook', unit: 'none', kind: 'url' },
      { name: 'instagramUrl', label: 'Instagram', unit: 'none', kind: 'url' },
      { name: 'xUrl', label: 'X', unit: 'none', kind: 'url' },
      { name: 'companyLegalName', label: 'Company legal name', unit: 'none', kind: 'text' },
    ],
    // The owner's approved identity (session 28). The colours are the design system's
    // (D-073a); the clients also know the starting palette before it (`isWasselColour`).
    defaultValue: {
      nameAr: 'وصّل',
      nameEn: 'Wassel',
      courierAppNameAr: 'مندوب وصّل',
      courierAppNameEn: 'Wassel Courier',
      merchantPortalNameAr: 'وصّل للتجار',
      merchantPortalNameEn: 'Wassel Merchant',
      adminPortalNameAr: 'إدارة وصّل',
      adminPortalNameEn: 'Wassel Admin',
      descriptionAr:
        'اطلب من المطاعم والبقالات والصيدليات والمتاجر القريبة منك، ويصلك طلبك إلى بابك.',
      descriptionEn:
        'Order from restaurants, groceries, pharmacies and shops near you, delivered to your door.',
      primaryColor: '#D13B00',
      secondaryColor: '#411517',
      accentColor: '#FFC629',
      defaultTheme: 'light',
      logoLightFileId: null,
      logoDarkFileId: null,
      faviconFileId: null,
      supportPhone: null,
      supportEmail: null,
      websiteUrl: null,
      termsUrl: null,
      privacyUrl: null,
      facebookUrl: null,
      instagramUrl: null,
      xUrl: null,
      companyLegalName: null,
    },
    appliesTo:
      'At once: apps and portals pick up the new branding on their next refresh (they keep the last good one).',
  }),
  'platform.report_design': define({
    key: 'platform.report_design',
    family: 'platform',
    title: 'Report design',
    description:
      'How reports look on screen, on paper and in Excel, Word and PDF files: logo, company details, header, footer, page and signatures, and what each report shows. It changes no figure.',
    scopes: ['PLATFORM'],
    permission: 'branding.manage',
    schema: reportDesign,
    editor: 'reports',
    fields: [
      {
        name: 'logoFileId',
        label: 'Logo',
        unit: 'none',
        kind: 'file',
        filePurpose: 'BRANDING_ASSET',
        // Word and PDF cannot hold a WebP picture.
        fileTypes: ['image/png', 'image/jpeg'],
      },
    ],
    // Company details stay empty until the owner fills them in: nothing here is made up.
    defaultValue: {
      logoSource: 'BRAND',
      logoFileId: null,
      logoPosition: 'START',
      companyNameAr: null,
      companyNameEn: null,
      addressAr: null,
      addressEn: null,
      taxNumber: null,
      registrationNumber: null,
      phone: null,
      email: null,
      website: null,
      headerTextAr: null,
      headerTextEn: null,
      footerTextAr: null,
      footerTextEn: null,
      accentColor: '#D13B00',
      paper: 'A4',
      orientation: 'AUTO',
      textSize: 'NORMAL',
      pageNumbers: true,
      printedLine: true,
      signaturesAr: [],
      signaturesEn: [],
      reports: {},
    },
    appliesTo: 'Every report previewed, printed or downloaded after the change.',
  }),
  'maps.providers': define({
    key: 'maps.providers',
    family: 'platform',
    title: 'Map providers',
    description:
      'The provider of each map capability (tiles, geocoding, reverse geocoding, routing, travel time), its attribution and how long results may be stored (D-020). Nothing is on until a provider is chosen. A city or market with its own value uses all of it, not parts.',
    scopes: ['PLATFORM', 'MARKET', 'CITY'],
    permission: 'maps.manage',
    schema: mapProvidersSchema,
    editor: 'maps',
    fields: [],
    defaultValue: NO_MAP_PROVIDERS,
    appliesTo: 'The next time a screen or service asks which provider to use.',
  }),
} as const;

export type PolicyKey = keyof typeof POLICIES;
export type PolicyValue<K extends PolicyKey> =
  (typeof POLICIES)[K] extends PolicyDefinition<infer T> ? T : never;

export const POLICY_KEYS = Object.keys(POLICIES) as PolicyKey[];

export function isPolicyKey(key: string): key is PolicyKey {
  return Object.hasOwn(POLICIES, key);
}

/** The value as this policy's schema reads it, or a refusal that names each wrong field. */
export function checkedValue<T>(def: Pick<PolicyDefinition<T>, 'schema'>, value: unknown): T {
  const parsed = def.schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new DomainError(
    'INVALID_INPUT',
    'POLICY_VALUE_INVALID',
    'Some values are not valid.',
    parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'value', issue: i.message })),
  );
}

/** The context a decision knows; parents must be filled by the caller (market of a store, …). */
export interface PolicyContext {
  /** ISO code; the resolver fills it from the market or region when left out. */
  countryCode?: string | null;
  marketId?: string | null;
  /** The resolver fills it from the city when left out. */
  regionId?: string | null;
  cityId?: string | null;
  serviceAreaId?: string | null;
  merchantId?: string | null;
  storeId?: string | null;
  courierId?: string | null;
}

/** Subject id of a scope in a context, or undefined when the context does not name it. */
export function subjectIn(scope: PolicyScope, ctx: PolicyContext): string | undefined {
  switch (scope) {
    case 'PLATFORM':
      return PLATFORM_SUBJECT;
    case 'COUNTRY':
      return ctx.countryCode ? countrySubjectId(ctx.countryCode) : undefined;
    case 'MARKET':
      return ctx.marketId ?? undefined;
    case 'REGION':
      return ctx.regionId ?? undefined;
    case 'SERVICE_AREA':
      return ctx.serviceAreaId ?? undefined;
    case 'MERCHANT':
      return ctx.merchantId ?? undefined;
    case 'CITY':
      return ctx.cityId ?? undefined;
    case 'STORE':
      return ctx.storeId ?? undefined;
    case 'COURIER':
      return ctx.courierId ?? undefined;
  }
}

export interface ScopedValue {
  scope: PolicyScope;
  subjectId: string;
  value: unknown;
}

/**
 * Picks the effective value: the most specific allowed scope whose latest revision has a value.
 * `latest` holds the latest revision per subject (null value = override removed).
 */
export function pickEffective(
  allowed: readonly PolicyScope[],
  latest: readonly ScopedValue[],
): ScopedValue | null {
  for (const scope of SCOPE_PRECEDENCE) {
    if (!allowed.includes(scope)) continue;
    const hit = latest.find((r) => r.scope === scope && r.value !== null);
    if (hit) return hit;
  }
  return null;
}
