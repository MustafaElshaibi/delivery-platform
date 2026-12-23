/**
 * The promo code form → the API's request (ADR-0048). Amounts and percentages are converted as
 * strings (lib/money); nothing here computes a discount.
 */
import type { components } from '@dp/api-client';
import { toAsciiDigits } from './digits';
import { formatMinor, toMinor } from './money';
import { zonedLocalToIso } from './zoned-time';

export type CodeBody = components['schemas']['CreatePromoCodeDto'] & { firstOrderOnly: boolean };

export interface CodeForm {
  code: string;
  name: string;
  nameAr: string;
  discountType: 'PERCENTAGE' | 'FIXED';
  percent: string;
  maxDiscount: string;
  amount: string;
  minItems: string;
  startsAt: string;
  endsAt: string;
  budget: string;
  perCustomer: string;
  firstOrderOnly: boolean;
  storeTypes: string[];
}

/**
 * A code's budget is never raised above the own-approval amount, so at or above it there is
 * nothing to raise. Unknown limits leave the action: the server decides.
 */
export function canRaise(budgetMinor: string | null, ceilingMinor: string | undefined): boolean {
  return !ceilingMinor || !budgetMinor || BigInt(budgetMinor) < BigInt(ceilingMinor);
}

export const emptyCodeForm: CodeForm = {
  code: '',
  name: '',
  nameAr: '',
  discountType: 'PERCENTAGE',
  percent: '',
  maxDiscount: '',
  amount: '',
  minItems: '',
  startsAt: '',
  endsAt: '',
  budget: '',
  perCustomer: '1',
  firstOrderOnly: false,
  storeTypes: [],
};

export type CodeProblem = 'required' | 'code' | 'percent' | 'amount' | 'count' | 'end';
export type CodeProblems = Record<string, CodeProblem>;

/** A positive amount in minor units, or null. */
export function positiveMinor(input: string, exponent: number): string | null {
  const minor = toMinor(input, exponent);
  return minor === null || /^0+$/.test(minor) ? null : minor;
}

/** Basis points → "12.5". */
export const percentText = (rateBps: number) =>
  formatMinor(String(rateBps), 2).replace(/\.?0+$/, '');

export function codeBody(
  form: CodeForm,
  market: { marketId: string; exponent: number; timeZone: string },
  now: Date,
): { ok: true; body: CodeBody } | { ok: false; problems: CodeProblems } {
  const problems: CodeProblems = {};
  const money = (field: string, value: string, required = false): string | undefined => {
    if (!value.trim()) {
      if (required) problems[field] = 'required';
      return undefined;
    }
    const minor = positiveMinor(value, market.exponent);
    if (minor === null) problems[field] = 'amount';
    return minor ?? undefined;
  };

  const code = toAsciiDigits(form.code.trim()).toUpperCase();
  if (!/^[A-Z0-9]{4,20}$/.test(code)) problems.code = 'code';
  if (!form.name.trim()) problems.name = 'required';

  let rateBps: number | undefined;
  let amountMinor: string | undefined;
  let maxDiscountMinor: string | undefined;
  if (form.discountType === 'PERCENTAGE') {
    // Two decimals of a percent are basis points.
    const bps = toMinor(form.percent, 2);
    if (bps === null || /^0+$/.test(bps) || BigInt(bps) > 10_000n) problems.rateBps = 'percent';
    else rateBps = Number(bps);
    maxDiscountMinor = money('maxDiscountMinor', form.maxDiscount);
  } else {
    amountMinor = money('amountMinor', form.amount, true);
  }

  const startsAt = zonedLocalToIso(form.startsAt, market.timeZone);
  const endsAt = zonedLocalToIso(form.endsAt, market.timeZone);
  if (!startsAt) problems.startsAt = 'required';
  if (!endsAt) problems.endsAt = 'required';
  else if (Date.parse(endsAt) <= Math.max(now.getTime(), startsAt ? Date.parse(startsAt) : 0)) {
    problems.endsAt = 'end';
  }

  const uses = toAsciiDigits(form.perCustomer.trim());
  if (!/^[1-9]\d{0,3}$/.test(uses) || Number(uses) > 1000) problems.perCustomerLimit = 'count';

  const minItemsMinor = money('minItemsMinor', form.minItems);
  const budgetMinor = money('budgetMinor', form.budget, true);

  if (Object.keys(problems).length > 0) return { ok: false, problems };
  return {
    ok: true,
    body: {
      marketId: market.marketId,
      code,
      name: form.name.trim(),
      ...(form.nameAr.trim() ? { nameAr: form.nameAr.trim() } : {}),
      discountType: form.discountType,
      ...(rateBps !== undefined ? { rateBps } : {}),
      ...(maxDiscountMinor ? { maxDiscountMinor } : {}),
      ...(amountMinor ? { amountMinor } : {}),
      ...(minItemsMinor ? { minItemsMinor } : {}),
      firstOrderOnly: form.firstOrderOnly,
      startsAt: startsAt!,
      endsAt: endsAt!,
      budgetMinor: budgetMinor!,
      perCustomerLimit: Number(uses),
      ...(form.storeTypes.length ? { storeTypes: form.storeTypes } : {}),
    },
  };
}
