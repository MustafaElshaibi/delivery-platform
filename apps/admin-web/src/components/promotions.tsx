import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { hasPermission } from '../lib/permissions';
import { percentText } from '../lib/promotions';
import { useHydrated } from '../lib/use-hydrated';
import { formatInZone } from '../lib/zoned-time';
import { listCities } from '../server/geo.functions';
import { policySubjects, policyView } from '../server/policies.functions';
import type { PromoCode } from '../server/promotions.functions';
import { moneyText } from '../lib/finance';
import { Alert, Button, TextField } from './ui';

export const selectClass = 'w-full rounded-md border border-slate-300 bg-white px-3 py-2';
export const STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'ENDED'] as const;

export interface Market {
  id: string;
  label: string;
  currency: string;
  exponent: number;
  timeZone: string;
}

/**
 * The markets with their currency (policy subjects) and, for those who may read the map, the time
 * zone of their first city; otherwise times are in UTC, and the page says which.
 */
export function useMarkets(viewer: { permissions: string[] }): Market[] {
  const subjectsFn = useServerFn(policySubjects);
  const citiesFn = useServerFn(listCities);
  const subjects = useQuery({
    queryKey: ['admin-policy-subjects', 'MARKET'],
    queryFn: () => subjectsFn({ data: { scope: 'MARKET' } }),
  });
  const cities = useQuery({
    queryKey: ['admin-cities'],
    queryFn: () => citiesFn(),
    enabled: hasPermission(viewer, 'geo.manage'),
  });
  if (!subjects.data?.ok) return [];
  return subjects.data.value.map((s) => ({
    id: s.id,
    label: s.label,
    currency: s.currency ?? '',
    exponent: s.currencyExponent ?? 0,
    timeZone:
      (cities.data?.ok ? cities.data.cities.find((c) => c.marketId === s.id)?.timezone : null) ??
      'UTC',
  }));
}

/** The market's effective `promotions.limits`, or null while unknown or unset. */
export function useLimits(marketId: string | undefined) {
  const viewFn = useServerFn(policyView);
  const view = useQuery({
    queryKey: ['admin-policy', 'promotions.limits', 'MARKET', marketId],
    queryFn: () =>
      viewFn({ data: { key: 'promotions.limits', scope: 'MARKET', subjectId: marketId! } }),
    enabled: Boolean(marketId),
  });
  return view.data?.ok ? { value: view.data.value.effective } : null;
}

export function LimitsMissing({ marketId, text }: { marketId: string; text: string }) {
  const t = useT();
  return (
    <div
      className="rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900"
      data-testid="limits-missing"
    >
      {text}{' '}
      <Link to="/policies" search={{ scope: 'MARKET', subjectId: marketId }} className="underline">
        {t.promotions.setLimits}
      </Link>
    </div>
  );
}

/** A promotion's terms in words; every figure is the API's. */
export function useTerms() {
  const t = useT();
  const locale = useLocale();
  return (p: PromoCode, market: Market | undefined) => {
    const money = (minor: string) => moneyText(minor, p.currency, market?.exponent);
    const when = (iso: string) => formatInZone(iso, market?.timeZone ?? 'UTC', intlLocale(locale));
    return {
      money,
      period: `${when(p.startsAt)} – ${when(p.endsAt)}`,
      discount:
        p.discountType === 'PERCENTAGE'
          ? t.promotions.percentOff(
              percentText(p.rateBps ?? 0),
              p.maxDiscountMinor ? money(p.maxDiscountMinor) : null,
            )
          : t.promotions.amountOff(money(p.amountMinor ?? '0')),
      conditions: [
        p.minItemsMinor && t.promotions.minItems(money(p.minItemsMinor)),
        p.firstOrderOnly && t.promotions.firstOrder,
        p.perCustomerLimit && t.promotions.perCustomer(p.perCustomerLimit),
        p.storeTypes?.length ? t.promotions.storeTypes(p.storeTypes.join(', ')) : null,
        p.storeIds?.length ? t.promotions.chosenStores(p.storeIds.length) : null,
      ].filter((x): x is string => Boolean(x)),
    };
  };
}

/** One action behind a button: what it does, a recorded reason, and a confirmation. */
export function Action({
  id,
  label,
  help,
  busy,
  danger,
  budgetLabel,
  onConfirm,
}: {
  id: string;
  label: string;
  help: string;
  busy: boolean;
  danger?: boolean;
  /** Set for a budget raise: a second field, returned as typed. */
  budgetLabel?: string;
  /** Returns a problem with what was typed, or nothing. */
  onConfirm: (input: { reason: string; budget: string }) => string | void;
}) {
  const t = useT();
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [budget, setBudget] = useState('');
  const [problem, setProblem] = useState('');
  if (!open) {
    return (
      <Button
        variant="ghost"
        className="border border-slate-300"
        disabled={!hydrated}
        data-testid={`action-${id}`}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
    );
  }
  return (
    <form
      className="w-full space-y-2 rounded-md bg-slate-50 p-3"
      data-testid={`confirm-${id}`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setProblem(onConfirm({ reason: reason.trim(), budget }) ?? '');
      }}
    >
      <p className="text-sm font-medium">{label}</p>
      <p className="text-sm text-slate-600">{help}</p>
      {budgetLabel && (
        <TextField
          label={budgetLabel}
          inputMode="decimal"
          dir="ltr"
          value={budget}
          onChange={(e) => setBudget(e.target.value)}
        />
      )}
      <TextField
        label={t.promotions.reason}
        value={reason}
        maxLength={500}
        onChange={(e) => setReason(e.target.value)}
      />
      {problem && <Alert>{problem}</Alert>}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant={danger ? 'danger' : 'primary'}
          disabled={busy || reason.trim().length < 3}
        >
          {t.promotions.confirm}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          {t.promotions.cancel}
        </Button>
      </div>
    </form>
  );
}
