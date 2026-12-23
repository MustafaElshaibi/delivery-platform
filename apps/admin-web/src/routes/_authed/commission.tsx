import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../../lib/zod';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { toAsciiDigits } from '../../lib/digits';
import { formatMinor, toMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { storeTypeName } from '../../lib/store-types';
import { useHydrated } from '../../lib/use-hydrated';
import {
  type CommissionRule,
  createCommissionRule,
  effectiveCommission,
  listCommissionRules,
  type PricingScopeOptions,
  pricingScopes,
  retireCommissionRule,
} from '../../server/commission.functions';
import { policySubjects } from '../../server/policies.functions';

/**
 * Merchant commission (T-PRICING-004, D-011): which rule applies to a branch and why, every
 * version, new standard or promotional rates, and ending them. Values never change.
 */
export const Route = createFileRoute('/_authed/commission')({
  validateSearch: z.object({ marketId: z.uuid().optional() }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'pricing.manage')) throw redirect({ to: '/' });
  },
  component: CommissionPage,
});

const select = 'w-full rounded-md border border-slate-300 px-3 py-2';

function CommissionPage() {
  const t = useT();
  const describe = useDescribeError();
  const { marketId } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const subjectsFn = useServerFn(policySubjects);
  const markets = useQuery({
    queryKey: ['admin-policy-subjects', 'MARKET'],
    queryFn: () => subjectsFn({ data: { scope: 'MARKET' } }),
  });
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.commission.title}</h1>
      <p className="max-w-3xl text-sm text-slate-600">{t.commission.intro}</p>
      <Card>
        <label htmlFor="commission-market" className="mb-1 block text-sm font-medium">
          {t.commission.market}
        </label>
        {markets.data && !markets.data.ok ? (
          <Alert>{describe(markets.data.error)}</Alert>
        ) : (
          <select
            id="commission-market"
            value={marketId ?? ''}
            onChange={(e) =>
              e.target.value && void navigate({ search: { marketId: e.target.value } })
            }
            className={`${select} max-w-md`}
          >
            <option value="">{t.commission.chooseMarket}</option>
            {markets.data?.ok &&
              markets.data.value.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
          </select>
        )}
      </Card>
      {marketId && <MarketCommission key={marketId} marketId={marketId} />}
    </div>
  );
}

function useLabels(options: PricingScopeOptions) {
  const t = useT();
  const locale = useLocale();
  const cityName = (id: string) => {
    const c = options.cities.find((x) => x.id === id);
    return c ? (locale === 'ar' ? c.nameAr : c.nameEn) : t.commission.unknown;
  };
  const storeLabel = (id: string) => {
    const s = options.stores.find((x) => x.id === id);
    return s ? `${s.merchantName} · ${s.name}` : t.commission.unknown;
  };
  const kindName = (code: string) => {
    const type = options.storeTypes.find((x) => x.code === code);
    return type ? storeTypeName(type, locale) : code;
  };
  const scopeName = (r: { scope: string; scopeId: string; storeKind?: string | null }) => {
    switch (r.scope) {
      case 'STORE':
        return storeLabel(r.scopeId);
      case 'MERCHANT':
        return options.merchants.find((m) => m.id === r.scopeId)?.name;
      case 'SERVICE_AREA':
        return options.areas.find((a) => a.id === r.scopeId)?.name;
      case 'CITY':
        return cityName(r.scopeId);
      case 'CATEGORY':
        return r.storeKind ? kindName(r.storeKind) : undefined;
      default:
        return options.marketName;
    }
  };
  const scopeLabel = (r: { scope: string; scopeId: string; storeKind?: string | null }) =>
    `${t.commission.level[r.scope] ?? r.scope}: ${scopeName(r) ?? t.commission.unknown}`;
  const rate = (r: CommissionRule) =>
    r.strategy === 'PERCENTAGE' ? (
      <bdi dir="ltr">{(r.rateBps ?? 0) / 100}%</bdi>
    ) : (
      <bdi dir="ltr">
        {formatMinor(r.fixedMinor ?? '0', options.currencyExponent)} {options.currency}
      </bdi>
    );
  const dateTime = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const date = (value: string | null) => (value ? dateTime.format(new Date(value)) : '—');
  return { cityName, storeLabel, kindName, scopeLabel, rate, date };
}

function MarketCommission({ marketId }: { marketId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const scopesFn = useServerFn(pricingScopes);
  const rulesFn = useServerFn(listCommissionRules);
  const scopes = useQuery({
    queryKey: ['admin-pricing-scopes', marketId],
    queryFn: () => scopesFn({ data: { marketId } }),
  });
  const rules = useQuery({
    queryKey: ['admin-commission', marketId, 'rules'],
    queryFn: () => rulesFn({ data: { marketId } }),
    staleTime: 0,
  });
  if (scopes.isPending || rules.isPending) {
    return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  }
  if (scopes.data && !scopes.data.ok) return <Alert>{describe(scopes.data.error)}</Alert>;
  if (rules.data && !rules.data.ok) return <Alert>{describe(rules.data.error)}</Alert>;
  if (!scopes.data?.ok || !rules.data?.ok) return null;
  const options = scopes.data.value;
  return (
    <>
      <Effective options={options} />
      <Rules options={options} rules={rules.data.value} />
      <AddRule options={options} />
    </>
  );
}

function Effective({ options }: { options: PricingScopeOptions }) {
  const t = useT();
  const describe = useDescribeError();
  const { storeLabel, scopeLabel, rate, date } = useLabels(options);
  const [storeId, setStoreId] = useState('');
  const [areaId, setAreaId] = useState('');
  const effectiveFn = useServerFn(effectiveCommission);
  const query = useQuery({
    queryKey: ['admin-commission', options.marketId, 'effective', storeId, areaId],
    queryFn: () => effectiveFn({ data: { storeId, ...(areaId ? { serviceAreaId: areaId } : {}) } }),
    enabled: storeId !== '',
    staleTime: 0,
  });
  const cityId = options.stores.find((s) => s.id === storeId)?.cityId;
  const view = query.data?.ok ? query.data.value : null;
  return (
    <Card title={t.commission.effectiveTitle}>
      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <label htmlFor="commission-store" className="mb-1 block text-sm font-medium">
            {t.commission.branch}
          </label>
          <select
            id="commission-store"
            className={select}
            value={storeId}
            onChange={(e) => {
              setStoreId(e.target.value);
              setAreaId('');
            }}
          >
            <option value="">{t.commission.chooseBranch}</option>
            {options.stores.map((s) => (
              <option key={s.id} value={s.id}>
                {storeLabel(s.id)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="commission-area" className="mb-1 block text-sm font-medium">
            {t.commission.deliveryArea}
          </label>
          <select
            id="commission-area"
            className={select}
            value={areaId}
            onChange={(e) => setAreaId(e.target.value)}
          >
            <option value="">{t.commission.anyArea}</option>
            {options.areas
              .filter((a) => a.cityId === cityId)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </select>
        </div>
      </div>
      {query.data && !query.data.ok && <Alert>{describe(query.data.error)}</Alert>}
      {view && (
        <div className="mt-4 space-y-3 text-sm">
          <p className="text-base font-medium" role="status" data-testid="commission-effective">
            {view.effective ? (
              <>
                {rate(view.effective)} — {scopeLabel(view.effective)}
                {view.effective.promotional &&
                  ` (${t.commission.promotionUntil(date(view.effective.validUntil))})`}
              </>
            ) : (
              t.commission.notConfigured
            )}
          </p>
          <ol className="space-y-1">
            {view.levels.map((level) => {
              const current = level.rules.find((r) => r.state === 'CURRENT');
              return (
                <li key={level.scope} className={level.applies ? 'font-medium' : 'text-slate-600'}>
                  {scopeLabel({ ...level, storeKind: view.storeKind })}:{' '}
                  {current ? rate(current) : t.commission.noRule}
                  {level.applies && ` ← ${t.commission.applies}`}
                  <span className="text-slate-500">
                    {' '}
                    ({t.commission.versions(level.rules.length)})
                  </span>
                </li>
              );
            })}
          </ol>
          {!areaId && view.areaOverrides.length > 0 && (
            <p className="text-amber-800">
              {t.commission.areaOverrides(view.areaOverrides.map((a) => a.name).join(', '))}
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

/** Within one level: a running promotion wins, then the newest version (as the API selects). */
function stateOf(rules: readonly CommissionRule[], now: number) {
  const key = (r: CommissionRule) => `${r.scope}:${r.scopeId}:${r.storeKind ?? ''}`;
  const started = (r: CommissionRule) => Date.parse(r.validFrom) <= now;
  const ended = (r: CommissionRule) => r.validUntil !== null && Date.parse(r.validUntil) <= now;
  const winners = new Map<string, CommissionRule>();
  for (const r of rules.filter((x) => started(x) && !ended(x))) {
    const best = winners.get(key(r));
    const better =
      !best ||
      (r.promotional === best.promotional ? r.version > best.version : r.promotional === true);
    if (better) winners.set(key(r), r);
  }
  return (r: CommissionRule) =>
    !started(r)
      ? 'SCHEDULED'
      : ended(r)
        ? 'ENDED'
        : winners.get(key(r))?.id === r.id
          ? 'CURRENT'
          : 'SHADOWED';
}

function Rules({ options, rules }: { options: PricingScopeOptions; rules: CommissionRule[] }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const { scopeLabel, rate, date } = useLabels(options);
  const retireFn = useServerFn(retireCommissionRule);
  const retire = useMutation({
    mutationFn: (ruleId: string) => retireFn({ data: { ruleId } }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['admin-commission', options.marketId] }),
  });
  const state = stateOf(rules, Date.now());
  return (
    <Card title={t.commission.rules}>
      {rules.length === 0 ? (
        <p className="text-sm text-slate-500">{t.commission.none}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="commission-rules">
            <thead className="text-slate-500">
              <tr>
                {[
                  t.commission.appliesTo,
                  t.commission.version,
                  t.commission.amount,
                  t.commission.from,
                  t.commission.until,
                  t.commission.state,
                ].map((h) => (
                  <th key={h} className="py-2 text-start font-medium">
                    {h}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rules.map((r) => {
                const s = state(r);
                // A standard rate without an end, or a promotion still to end, can be ended.
                const endable = s !== 'ENDED' && (r.validUntil === null || r.promotional);
                return (
                  <tr key={r.id}>
                    <td className="py-2">
                      {scopeLabel(r)}
                      {r.note && <div className="text-xs text-slate-500">“{r.note}”</div>}
                    </td>
                    <td className="py-2">{r.version}</td>
                    <td className="py-2">
                      {rate(r)}
                      {r.promotional && (
                        <div className="text-xs text-indigo-700">{t.commission.promotion}</div>
                      )}
                      {r.fixture && (
                        <div className="text-xs text-amber-700">{t.commission.fixture}</div>
                      )}
                    </td>
                    <td className="py-2">{date(r.validFrom)}</td>
                    <td className="py-2">{date(r.validUntil)}</td>
                    <td className="py-2" data-status={s}>
                      {t.commission.stateLabel[s]}
                    </td>
                    <td className="py-2 text-end">
                      {endable && (
                        <Button
                          variant="ghost"
                          disabled={!hydrated || retire.isPending}
                          onClick={() => retire.mutate(r.id)}
                        >
                          {t.commission.retire}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {retire.data && !retire.data.ok && <Alert>{describe(retire.data.error)}</Alert>}
    </Card>
  );
}

function AddRule({ options }: { options: PricingScopeOptions }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const { cityName, storeLabel, kindName } = useLabels(options);
  const createFn = useServerFn(createCommissionRule);
  const [target, setTarget] = useState('');
  const [strategy, setStrategy] = useState<'PERCENTAGE' | 'FIXED'>('PERCENTAGE');
  const [amount, setAmount] = useState('');
  const [until, setUntil] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (input: Parameters<typeof createFn>[0]['data']) => createFn({ data: input }),
    onSuccess: async (result) => {
      if (result.ok) {
        setAmount('');
        setUntil('');
        setNote('');
      }
      await queryClient.invalidateQueries({ queryKey: ['admin-commission', options.marketId] });
    },
  });
  const group = (label: string, items: { value: string; label: string }[]) =>
    items.length > 0 && (
      <optgroup label={label}>
        {items.map((i) => (
          <option key={i.value} value={i.value}>
            {i.label}
          </option>
        ))}
      </optgroup>
    );

  return (
    <Card title={t.commission.addTitle}>
      <form
        className="grid gap-3 md:grid-cols-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const [scope, scopeId, kind] = target.split(':');
          if (!scope || !scopeId) return setProblem(t.commission.chooseScope);
          let value: { rateBps: number } | { fixedMinor: string };
          if (strategy === 'PERCENTAGE') {
            const text = toAsciiDigits(amount.trim()).replace('٫', '.');
            const bps = Math.round(Number(text) * 100);
            if (!/^\d{1,3}(\.\d{1,2})?$/.test(text) || bps > 10_000) {
              return setProblem(t.commission.enterPercent);
            }
            value = { rateBps: bps };
          } else {
            const minor = toMinor(amount, options.currencyExponent);
            if (minor === null) return setProblem(t.commission.enterAmount);
            value = { fixedMinor: minor };
          }
          // The end is entered in the browser's local time; the API stores the instant.
          const end = until ? new Date(until) : null;
          if (end && end.getTime() <= Date.now()) return setProblem(t.commission.endInPast);
          setProblem(null);
          create.mutate({
            scope: scope as 'MARKET',
            scopeId,
            ...(kind ? { storeKind: kind } : {}),
            strategy,
            ...value,
            ...(end ? { promotional: true, validUntil: end.toISOString() } : {}),
            ...(note.trim() ? { note: note.trim() } : {}),
          });
        }}
      >
        <div>
          <label htmlFor="commission-scope" className="mb-1 block text-sm font-medium">
            {t.commission.appliesTo}
          </label>
          <select
            id="commission-scope"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className={select}
          >
            <option value="">{t.commission.chooseScope}</option>
            <option value={`MARKET:${options.marketId}`}>
              {t.commission.level.MARKET}: {options.marketName}
            </option>
            {group(
              t.commission.level.CATEGORY!,
              options.storeTypes
                .filter((k) => k.status === 'ACTIVE')
                .map((k) => ({
                  value: `CATEGORY:${options.marketId}:${k.code}`,
                  label: kindName(k.code),
                })),
            )}
            {group(
              t.commission.level.CITY!,
              options.cities.map((c) => ({ value: `CITY:${c.id}`, label: cityName(c.id) })),
            )}
            {group(
              t.commission.level.SERVICE_AREA!,
              options.areas.map((a) => ({
                value: `SERVICE_AREA:${a.id}`,
                label: `${a.name} · ${cityName(a.cityId)}`,
              })),
            )}
            {group(
              t.commission.level.MERCHANT!,
              options.merchants.map((m) => ({ value: `MERCHANT:${m.id}`, label: m.name })),
            )}
            {group(
              t.commission.level.STORE!,
              options.stores.map((s) => ({ value: `STORE:${s.id}`, label: storeLabel(s.id) })),
            )}
          </select>
        </div>
        <div>
          <label htmlFor="commission-method" className="mb-1 block text-sm font-medium">
            {t.commission.method}
          </label>
          <select
            id="commission-method"
            value={strategy}
            onChange={(e) => setStrategy(e.target.value as 'PERCENTAGE' | 'FIXED')}
            className={select}
          >
            <option value="PERCENTAGE">{t.commission.percentage}</option>
            <option value="FIXED">{t.commission.fixed}</option>
          </select>
        </div>
        <TextField
          label={
            strategy === 'PERCENTAGE'
              ? t.commission.percentField
              : t.commission.fixedField(options.currency)
          }
          inputMode="decimal"
          dir="ltr"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <div>
          <TextField
            label={t.commission.promotionEnd}
            type="datetime-local"
            dir="ltr"
            value={until}
            onChange={(e) => setUntil(e.target.value)}
          />
          <p className="mt-1 text-xs text-slate-500">{t.commission.promotionHint}</p>
        </div>
        <div className="md:col-span-2">
          <TextField
            label={t.commission.note}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        <div className="md:col-span-2">
          <Button type="submit" disabled={!hydrated || create.isPending}>
            {t.commission.add}
          </Button>
        </div>
        {problem && (
          <div className="md:col-span-2">
            <Alert>{problem}</Alert>
          </div>
        )}
        {create.data && !create.data.ok && (
          <div className="md:col-span-2">
            <Alert>{describe(create.data.error)}</Alert>
          </div>
        )}
        {create.data?.ok && (
          <p
            className="text-sm text-green-700 md:col-span-2"
            role="status"
            data-testid="commission-added"
          >
            {t.commission.added(create.data.value.version)}
          </p>
        )}
      </form>
    </Card>
  );
}
