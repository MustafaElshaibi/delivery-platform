/**
 * The offer form → the API's request, and the API's refusals → the form's fields (ADR-0048).
 * Amounts and percentages are converted as strings (lib/money); nothing here computes a discount.
 */
import type { components } from '@dp/api-client';
import { toAsciiDigits } from './digits';
import { parseMajor } from './money';
import { zonedLocalToIso } from './zoned-time';

export type OfferBody = components['schemas']['CreateOfferDto'] & { firstOrderOnly: boolean };

export interface OfferForm {
  name: string;
  nameAr: string;
  discountType: 'PERCENTAGE' | 'FIXED';
  percent: string;
  maxDiscount: string;
  amount: string;
  wholeStore: boolean;
  productIds: string[];
  minItems: string;
  firstOrderOnly: boolean;
  startsAt: string;
  endsAt: string;
  budget: string;
  perCustomer: string;
}

export const emptyOfferForm: OfferForm = {
  name: '',
  nameAr: '',
  discountType: 'PERCENTAGE',
  percent: '',
  maxDiscount: '',
  amount: '',
  wholeStore: true,
  productIds: [],
  minItems: '',
  firstOrderOnly: false,
  startsAt: '',
  endsAt: '',
  budget: '',
  perCustomer: '',
};

/** The API's field names. */
export type OfferField =
  | 'name'
  | 'rateBps'
  | 'maxDiscountMinor'
  | 'amountMinor'
  | 'productIds'
  | 'minItemsMinor'
  | 'startsAt'
  | 'endsAt'
  | 'budgetMinor'
  | 'perCustomerLimit';

export type FieldProblem = 'required' | 'percent' | 'amount' | 'count' | 'end' | 'products';
export type FieldProblems = Partial<Record<OfferField, FieldProblem>>;

/** A positive amount in minor units, or null. */
export function positiveMinor(input: string, exponent: number): string | null {
  const minor = parseMajor(input, exponent);
  return minor === null || minor === '0' ? null : minor;
}

export function offerBody(
  form: OfferForm,
  { exponent, timeZone, now }: { exponent: number; timeZone: string; now: Date },
): { ok: true; body: OfferBody } | { ok: false; problems: FieldProblems } {
  const problems: FieldProblems = {};
  const money = (field: OfferField, value: string): string | undefined => {
    if (!value.trim()) return undefined;
    const minor = positiveMinor(value, exponent);
    if (minor === null) problems[field] = 'amount';
    return minor ?? undefined;
  };

  const name = form.name.trim();
  if (!name) problems.name = 'required';

  let rateBps: number | undefined;
  let amountMinor: string | undefined;
  let maxDiscountMinor: string | undefined;
  if (form.discountType === 'PERCENTAGE') {
    // Two decimals of a percent are basis points.
    const bps = parseMajor(form.percent, 2);
    if (bps === null || bps === '0' || BigInt(bps) > 10_000n) problems.rateBps = 'percent';
    else rateBps = Number(bps);
    maxDiscountMinor = money('maxDiscountMinor', form.maxDiscount);
  } else {
    amountMinor = money('amountMinor', form.amount);
    if (!form.amount.trim()) problems.amountMinor = 'required';
  }

  const startsAt = zonedLocalToIso(form.startsAt, timeZone);
  const endsAt = zonedLocalToIso(form.endsAt, timeZone);
  if (!startsAt) problems.startsAt = 'required';
  if (!endsAt) problems.endsAt = 'required';
  else if (Date.parse(endsAt) <= Math.max(now.getTime(), startsAt ? Date.parse(startsAt) : 0)) {
    problems.endsAt = 'end';
  }

  if (!form.wholeStore && form.productIds.length === 0) problems.productIds = 'products';

  let perCustomerLimit: number | undefined;
  const uses = toAsciiDigits(form.perCustomer.trim());
  if (uses) {
    if (/^[1-9]\d{0,3}$/.test(uses) && Number(uses) <= 1000) perCustomerLimit = Number(uses);
    else problems.perCustomerLimit = 'count';
  }

  const minItemsMinor = money('minItemsMinor', form.minItems);
  const budgetMinor = money('budgetMinor', form.budget);

  if (Object.keys(problems).length > 0) return { ok: false, problems };
  return {
    ok: true,
    body: {
      name,
      ...(form.nameAr.trim() ? { nameAr: form.nameAr.trim() } : {}),
      discountType: form.discountType,
      ...(rateBps !== undefined ? { rateBps } : {}),
      ...(maxDiscountMinor ? { maxDiscountMinor } : {}),
      ...(amountMinor ? { amountMinor } : {}),
      ...(form.wholeStore ? {} : { productIds: form.productIds }),
      ...(minItemsMinor ? { minItemsMinor } : {}),
      firstOrderOnly: form.firstOrderOnly,
      startsAt: startsAt!,
      endsAt: endsAt!,
      ...(budgetMinor ? { budgetMinor } : {}),
      ...(perCustomerLimit ? { perCustomerLimit } : {}),
    },
  };
}

/** The number in a refusal's "at most N", as sent; null when the issue says something else. */
export const limitIn = (issue: string): string | null => /^at most (\d+)/.exec(issue)?.[1] ?? null;
