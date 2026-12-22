import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../../lib/zod';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { formatMinor, toMinor } from '../../lib/money';
import { ruleStates } from '../../lib/payout-rules';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { type PricingScopeOptions, pricingScopes } from '../../server/commission.functions';
import {
  createDeliveryFeeRule,
  type DeliveryFeeRule,
  listDeliveryFeeRules,
  retireDeliveryFeeRule,
} from '../../server/delivery-fees.functions';
import { policySubjects } from '../../server/policies.functions';

/**
 * Customer delivery fees (T-PRICING-005, D-011): rules by market, city, customer zone, zone pair,
 * merchant or branch, with every version. Values never change; the API audits every change.
 */
export const Route = createFileRoute('/_authed/delivery-fees')({
  validateSearch: z.object({ marketId: z.uuid().optional() }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'pricing.manage')) throw redirect({ to: '/' });
  },
  component: DeliveryFeesPage,
});

const select = 'w-full rounded-md border border-slate-300 px-3 py-2';

function DeliveryFeesPage() {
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
      <h1 className="text-2xl font-semibold">{t.fees.title}</h1>
      <p className="max-w-3xl text-sm text-slate-600">{t.fees.intro}</p>
      <Card>
        <label htmlFor="fees-market" className="mb-1 block text-sm font-medium">
          {t.fees.market}
        </label>
        {markets.data && !markets.data.ok ? (
          <Alert>{describe(markets.data.error)}</Alert>
        ) : (
          <select
            id="fees-market"
            value={marketId ?? ''}
            onChange={(e) =>
              e.target.value && void navigate({ search: { marketId: e.target.value } })
            }
            className={`${select} max-w-md`}
          >
            <option value="">{t.fees.chooseMarket}</option>
            {markets.data?.ok &&
              markets.data.value.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
          </select>
        )}
      </Card>
      {marketId && <MarketFees key={marketId} marketId={marketId} />}
    </div>
  );
}

function MarketFees({ marketId }: { marketId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const scopesFn = useServerFn(pricingScopes);
  const rulesFn = useServerFn(listDeliveryFeeRules);
  const scopes = useQuery({
    queryKey: ['admin-pricing-scopes', marketId],
    queryFn: () => scopesFn({ data: { marketId } }),
  });
  const rules = useQuery({
    queryKey: ['admin-delivery-fees', marketId],
    queryFn: () => rulesFn({ data: { marketId } }),
    staleTime: 0,
  });
  if (scopes.isPending || rules.isPending) {
    return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  }
  if (scopes.data && !scopes.data.ok) return <Alert>{describe(scopes.data.error)}</Alert>;
  if (rules.data && !rules.data.ok) return <Alert>{describe(rules.data.error)}</Alert>;
  if (!scopes.data?.ok || !rules.data?.ok) return null;
  return (
    <>
      <Rules options={scopes.data.value} rules={rules.data.value} />
      <AddFee options={scopes.data.value} />
    </>
  );
}

function useNames(options: PricingScopeOptions) {
  const t = useT();
  const locale = useLocale();
  const cityName = (id: string) => {
    const c = options.cities.find((x) => x.id === id);
    return c ? (locale === 'ar' ? c.nameAr : c.nameEn) : t.fees.unknown;
  };
  const areaName = (id: string) => {
    const a = options.areas.find((x) => x.id === id);
    return a ? `${a.name} (${cityName(a.cityId)})` : t.fees.unknown;
  };
  const storeName = (id: string) => {
    const s = options.stores.find((x) => x.id === id);
    return s ? `${s.merchantName} · ${s.name}` : t.fees.unknown;
  };
  const label = (r: { scope: string; scopeId: string; originAreaId?: string | null }) => {
    switch (r.scope) {
      case 'STORE':
        return t.fees.branchLabel(storeName(r.scopeId));
      case 'MERCHANT':
        return t.fees.merchantLabel(
          options.merchants.find((m) => m.id === r.scopeId)?.name ?? t.fees.unknown,
        );
      case 'ZONE_PAIR':
        return t.fees.pairLabel(areaName(r.originAreaId ?? ''), areaName(r.scopeId));
      case 'SERVICE_AREA':
        return t.fees.zoneLabel(areaName(r.scopeId));
      case 'CITY':
        return t.fees.cityLabel(cityName(r.scopeId));
      default:
        return t.fees.marketLabel(options.marketName);
    }
  };
  return { cityName, areaName, storeName, label };
}

function Rules({ options, rules }: { options: PricingScopeOptions; rules: DeliveryFeeRule[] }) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const { label } = useNames(options);
  const retireFn = useServerFn(retireDeliveryFeeRule);
  const retire = useMutation({
    mutationFn: (ruleId: string) => retireFn({ data: { ruleId } }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['admin-delivery-fees', options.marketId] }),
  });
  // A zone pair is its own series: key it by origin as well as destination.
  const states = ruleStates(
    rules.map((r) => ({ ...r, scopeId: `${r.scopeId}:${r.originAreaId ?? ''}` })),
    Date.now(),
  );
  const dateTime = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const date = (value: string | null) => (value ? dateTime.format(new Date(value)) : '—');
  return (
    <Card title={t.fees.rules}>
      {rules.length === 0 ? (
        <p className="text-sm text-slate-500">{t.fees.none}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="fee-rules">
            <thead className="text-slate-500">
              <tr>
                {[
                  t.fees.appliesTo,
                  t.fees.version,
                  t.fees.amount,
                  t.fees.from,
                  t.fees.until,
                  t.fees.state,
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
                const state = states.get(r.id) ?? 'ENDED';
                return (
                  <tr key={r.id}>
                    <td className="py-2">
                      {label(r)}
                      {r.note && <div className="text-xs text-slate-500">“{r.note}”</div>}
                    </td>
                    <td className="py-2">{r.version}</td>
                    <td className="py-2">
                      <bdi dir="ltr">
                        {formatMinor(r.deliveryFeeMinor ?? '0', options.currencyExponent)}{' '}
                        {options.currency}
                      </bdi>
                      {r.fixture && <div className="text-xs text-amber-700">{t.fees.fixture}</div>}
                    </td>
                    <td className="py-2">{date(r.validFrom)}</td>
                    <td className="py-2">{date(r.validUntil)}</td>
                    <td className="py-2" data-status={state}>
                      {t.fees.stateLabel[state]}
                    </td>
                    <td className="py-2 text-end">
                      {(state === 'CURRENT' || state === 'SCHEDULED') && (
                        <Button
                          variant="ghost"
                          disabled={!hydrated || retire.isPending}
                          onClick={() => retire.mutate(r.id)}
                        >
                          {t.fees.retire}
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

function AddFee({ options }: { options: PricingScopeOptions }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const { cityName, areaName, storeName } = useNames(options);
  const createFn = useServerFn(createDeliveryFeeRule);
  const [target, setTarget] = useState('');
  const [originId, setOriginId] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (input: Parameters<typeof createFn>[0]['data']) => createFn({ data: input }),
    onSuccess: async (result) => {
      if (result.ok) {
        setAmount('');
        setNote('');
      }
      await queryClient.invalidateQueries({
        queryKey: ['admin-delivery-fees', options.marketId],
      });
    },
  });
  const [scope, scopeId] = target.split(':');
  const destination = options.areas.find((a) => a.id === scopeId);
  // A branch only serves its own city, so an origin is a zone of the same city.
  const origins =
    scope === 'SERVICE_AREA' ? options.areas.filter((a) => a.cityId === destination?.cityId) : [];
  const group = (heading: string, items: { value: string; label: string }[]) =>
    items.length > 0 && (
      <optgroup label={heading}>
        {items.map((i) => (
          <option key={i.value} value={i.value}>
            {i.label}
          </option>
        ))}
      </optgroup>
    );

  return (
    <Card title={t.fees.addTitle}>
      <form
        className="grid gap-3 md:grid-cols-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!scope || !scopeId) return setProblem(t.fees.chooseScope);
          const deliveryFeeMinor = toMinor(amount, options.currencyExponent);
          if (deliveryFeeMinor === null) return setProblem(t.fees.enterAmount);
          setProblem(null);
          const pair = originId !== '' && origins.some((a) => a.id === originId);
          create.mutate({
            scope: pair ? 'ZONE_PAIR' : (scope as 'MARKET'),
            scopeId,
            ...(pair ? { originAreaId: originId } : {}),
            deliveryFeeMinor,
            ...(note.trim() ? { note: note.trim() } : {}),
          });
        }}
      >
        <div>
          <label htmlFor="fees-scope" className="mb-1 block text-sm font-medium">
            {t.fees.appliesTo}
          </label>
          <select
            id="fees-scope"
            value={target}
            onChange={(e) => {
              setTarget(e.target.value);
              setOriginId('');
            }}
            className={select}
          >
            <option value="">{t.fees.chooseScope}</option>
            <option value={`MARKET:${options.marketId}`}>
              {t.fees.marketLabel(options.marketName)}
            </option>
            {group(
              t.fees.cities,
              options.cities.map((c) => ({ value: `CITY:${c.id}`, label: cityName(c.id) })),
            )}
            {group(
              t.fees.zones,
              options.areas.map((a) => ({
                value: `SERVICE_AREA:${a.id}`,
                label: areaName(a.id),
              })),
            )}
            {group(
              t.fees.merchants,
              options.merchants.map((m) => ({ value: `MERCHANT:${m.id}`, label: m.name })),
            )}
            {group(
              t.fees.branches,
              options.stores.map((s) => ({ value: `STORE:${s.id}`, label: storeName(s.id) })),
            )}
          </select>
        </div>
        {scope === 'SERVICE_AREA' ? (
          <div>
            <label htmlFor="fees-origin" className="mb-1 block text-sm font-medium">
              {t.fees.origin}
            </label>
            <select
              id="fees-origin"
              value={originId}
              onChange={(e) => setOriginId(e.target.value)}
              className={select}
            >
              <option value="">{t.fees.anyOrigin}</option>
              {origins.map((a) => (
                <option key={a.id} value={a.id}>
                  {areaName(a.id)}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div />
        )}
        <TextField
          label={t.fees.amountField(options.currency)}
          inputMode="decimal"
          dir="ltr"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <TextField label={t.fees.note} value={note} onChange={(e) => setNote(e.target.value)} />
        <div className="md:col-span-2">
          <Button type="submit" disabled={!hydrated || create.isPending}>
            {t.fees.add}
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
          <p className="text-sm text-green-700 md:col-span-2" role="status" data-testid="fee-added">
            {t.fees.added(create.data.value.version)}
          </p>
        )}
      </form>
    </Card>
  );
}
