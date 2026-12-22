import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../../lib/zod';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { formatMinor, toMinor } from '../../lib/money';
import { ruleStates, SCOPE_ORDER } from '../../lib/payout-rules';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  createPayoutRule,
  listPayoutRules,
  type PayoutRule,
  type PayoutScopeOptions,
  payoutScopes,
  retirePayoutRule,
} from '../../server/payouts.functions';
import { policySubjects } from '../../server/policies.functions';

/**
 * Courier pay per delivery (T-DELIVERY-010, D-011): rules by delivery zone, city or market, with
 * every version. Finance adds a version (values never change) or ends one; the API audits it.
 * Nothing here changes pay already offered to or accepted by a courier.
 */
export const Route = createFileRoute('/_authed/courier-pay')({
  validateSearch: z.object({ marketId: z.uuid().optional() }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'policies.read')) throw redirect({ to: '/' });
  },
  component: CourierPayPage,
});

function CourierPayPage() {
  const t = useT();
  const describe = useDescribeError();
  const { marketId } = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const subjectsFn = useServerFn(policySubjects);
  const markets = useQuery({
    queryKey: ['admin-policy-subjects', 'MARKET'],
    queryFn: () => subjectsFn({ data: { scope: 'MARKET' } }),
  });
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.pay.title}</h1>
      <p className="max-w-3xl text-sm text-slate-600">{t.pay.intro}</p>
      <Card>
        <label htmlFor="pay-market" className="mb-1 block text-sm font-medium">
          {t.pay.market}
        </label>
        {markets.data && !markets.data.ok ? (
          <Alert>{describe(markets.data.error)}</Alert>
        ) : (
          <select
            id="pay-market"
            value={marketId ?? ''}
            onChange={(e) =>
              e.target.value && void navigate({ search: { marketId: e.target.value } })
            }
            className="w-full max-w-md rounded-md border border-slate-300 px-3 py-2"
          >
            <option value="">{t.pay.chooseMarket}</option>
            {markets.data?.ok &&
              markets.data.value.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
          </select>
        )}
      </Card>
      {marketId && (
        <MarketPay
          marketId={marketId}
          canManage={hasPermission(profile, 'policies.finance.manage')}
        />
      )}
    </div>
  );
}

function MarketPay({ marketId, canManage }: { marketId: string; canManage: boolean }) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const scopesFn = useServerFn(payoutScopes);
  const rulesFn = useServerFn(listPayoutRules);
  const scopes = useQuery({
    queryKey: ['admin-payout-scopes', marketId],
    queryFn: () => scopesFn({ data: { marketId } }),
  });
  const rules = useQuery({
    queryKey: ['admin-payout-rules', marketId],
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
  const cityName = (id: string) => {
    const c = options.cities.find((x) => x.id === id);
    return c ? (locale === 'ar' ? c.nameAr : c.nameEn) : t.pay.unknownScope;
  };
  const scopeLabel = (scope: string, scopeId: string) => {
    if (scope === 'MARKET') return t.pay.wholeMarket(options.marketName);
    if (scope === 'CITY') return t.pay.cityLabel(cityName(scopeId));
    const area = options.areas.find((a) => a.id === scopeId);
    return area ? t.pay.zoneLabel(area.name, cityName(area.cityId)) : t.pay.unknownScope;
  };
  return (
    <>
      <RulesTable
        rules={rules.data.value}
        options={options}
        scopeLabel={scopeLabel}
        canManage={canManage}
      />
      {canManage ? (
        <AddRule options={options} cityName={cityName} />
      ) : (
        <p className="text-sm text-slate-500" data-testid="pay-read-only">
          {t.pay.readOnly}
        </p>
      )}
    </>
  );
}

function RulesTable({
  rules,
  options,
  scopeLabel,
  canManage,
}: {
  rules: PayoutRule[];
  options: PayoutScopeOptions;
  scopeLabel: (scope: string, scopeId: string) => string;
  canManage: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const retireFn = useServerFn(retirePayoutRule);
  const retire = useMutation({
    mutationFn: (ruleId: string) => retireFn({ data: { ruleId } }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['admin-payout-rules', options.marketId] }),
  });
  const states = ruleStates(rules, Date.now());
  const dateTime = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const money = (minor: string) => (
    <bdi dir="ltr">
      {formatMinor(minor, options.currencyExponent)} {options.currency}
    </bdi>
  );
  const sorted = [...rules].sort(
    (a, b) =>
      (SCOPE_ORDER[a.scope] ?? 9) - (SCOPE_ORDER[b.scope] ?? 9) ||
      scopeLabel(a.scope, a.scopeId).localeCompare(scopeLabel(b.scope, b.scopeId)) ||
      b.version - a.version,
  );
  const hasMarketRule = rules.some((r) => r.scope === 'MARKET' && states.get(r.id) === 'CURRENT');

  return (
    <Card title={t.pay.rules}>
      {!hasMarketRule && (
        <div className="mb-4">
          <Alert>{t.pay.noMarketRule}</Alert>
        </div>
      )}
      {rules.length === 0 ? (
        <p className="text-sm text-slate-500">{t.pay.none}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="pay-rules">
            <thead className="text-start text-slate-500">
              <tr>
                <th className="py-2 text-start font-medium">{t.pay.appliesTo}</th>
                <th className="py-2 text-start font-medium">{t.pay.version}</th>
                <th className="py-2 text-start font-medium">{t.pay.amount}</th>
                <th className="py-2 text-start font-medium">{t.pay.from}</th>
                <th className="py-2 text-start font-medium">{t.pay.until}</th>
                <th className="py-2 text-start font-medium">{t.pay.state}</th>
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sorted.map((r) => {
                const state = states.get(r.id) ?? 'ENDED';
                return (
                  <tr key={r.id} data-testid={`pay-rule-${r.id}`}>
                    <td className="py-2">
                      {scopeLabel(r.scope, r.scopeId)}
                      {r.note && <div className="text-xs text-slate-500">“{r.note}”</div>}
                    </td>
                    <td className="py-2">{r.version}</td>
                    <td className="py-2">
                      <div>{t.pay.methodLabel[r.strategy] ?? r.strategy}</div>
                      <div className="font-medium">
                        {money(r.baseMinor)}
                        {r.perKmMinor !== null && (
                          <>
                            {' + '}
                            {money(r.perKmMinor)} {t.pay.perKm}
                          </>
                        )}
                      </div>
                      {r.fixture && <span className="text-xs text-amber-700">{t.pay.fixture}</span>}
                    </td>
                    <td className="py-2">{dateTime.format(new Date(r.validFrom))}</td>
                    <td className="py-2">
                      {r.validUntil ? dateTime.format(new Date(r.validUntil)) : '—'}
                    </td>
                    <td className="py-2" data-status={state}>
                      {t.pay.stateLabel[state]}
                    </td>
                    <td className="py-2 text-end">
                      {canManage && (state === 'CURRENT' || state === 'SCHEDULED') && (
                        <Button
                          variant="ghost"
                          disabled={!hydrated || retire.isPending}
                          onClick={() => retire.mutate(r.id)}
                        >
                          {t.pay.retire}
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
      {retire.data && !retire.data.ok && (
        <div className="mt-3">
          <Alert>{describe(retire.data.error)}</Alert>
        </div>
      )}
    </Card>
  );
}

function AddRule({
  options,
  cityName,
}: {
  options: PayoutScopeOptions;
  cityName: (id: string) => string;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const createFn = useServerFn(createPayoutRule);
  const [target, setTarget] = useState('');
  const [strategy, setStrategy] = useState<'FIXED' | 'BASE_PLUS_DISTANCE'>('FIXED');
  const [base, setBase] = useState('');
  const [perKm, setPerKm] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (input: Parameters<typeof createFn>[0]['data']) => createFn({ data: input }),
    onSuccess: async (result) => {
      if (result.ok) {
        setBase('');
        setPerKm('');
        setNote('');
      }
      await queryClient.invalidateQueries({ queryKey: ['admin-payout-rules', options.marketId] });
    },
  });
  const exp = options.currencyExponent;

  return (
    <Card title={t.pay.addTitle}>
      <form
        className="grid gap-3 md:grid-cols-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const [scope, scopeId] = target.split(':');
          if (!scope || !scopeId) return setProblem(t.pay.chooseScope);
          const baseMinor = toMinor(base, exp);
          if (baseMinor === null) return setProblem(t.pay.enterAmount);
          const noteText = note.trim() ? { note: note.trim() } : {};
          const where = { scope: scope as 'MARKET' | 'CITY' | 'SERVICE_AREA', scopeId };
          if (strategy === 'BASE_PLUS_DISTANCE') {
            const perKmMinor = toMinor(perKm, exp);
            if (perKmMinor === null) return setProblem(t.pay.enterAmount);
            setProblem(null);
            create.mutate({ ...where, strategy, baseMinor, perKmMinor, ...noteText });
          } else {
            setProblem(null);
            create.mutate({ ...where, strategy, baseMinor, ...noteText });
          }
        }}
      >
        <div>
          <label htmlFor="pay-scope" className="mb-1 block text-sm font-medium">
            {t.pay.appliesTo}
          </label>
          <select
            id="pay-scope"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-3 py-2"
          >
            <option value="">{t.pay.chooseScope}</option>
            <option value={`MARKET:${options.marketId}`}>
              {t.pay.wholeMarket(options.marketName)}
            </option>
            {options.cities.length > 0 && (
              <optgroup label={t.pay.citiesGroup}>
                {options.cities.map((c) => (
                  <option key={c.id} value={`CITY:${c.id}`}>
                    {cityName(c.id)}
                  </option>
                ))}
              </optgroup>
            )}
            {options.areas.length > 0 && (
              <optgroup label={t.pay.zonesGroup}>
                {options.areas.map((a) => (
                  <option key={a.id} value={`SERVICE_AREA:${a.id}`}>
                    {a.name} · {cityName(a.cityId)}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>
        <div>
          <label htmlFor="pay-method" className="mb-1 block text-sm font-medium">
            {t.pay.method}
          </label>
          <select
            id="pay-method"
            value={strategy}
            onChange={(e) => setStrategy(e.target.value as 'FIXED' | 'BASE_PLUS_DISTANCE')}
            className="w-full rounded-md border border-slate-300 px-3 py-2"
          >
            <option value="FIXED">{t.pay.methodLabel.FIXED}</option>
            <option value="BASE_PLUS_DISTANCE">{t.pay.methodLabel.BASE_PLUS_DISTANCE}</option>
          </select>
        </div>
        <TextField
          label={
            strategy === 'FIXED' ? t.pay.baseFixed(options.currency) : t.pay.base(options.currency)
          }
          inputMode="decimal"
          dir="ltr"
          value={base}
          onChange={(e) => setBase(e.target.value)}
        />
        {strategy === 'BASE_PLUS_DISTANCE' ? (
          <div>
            <TextField
              label={t.pay.perKmField(options.currency)}
              inputMode="decimal"
              dir="ltr"
              value={perKm}
              onChange={(e) => setPerKm(e.target.value)}
            />
            <p className="mt-1 text-xs text-slate-500">{t.pay.distanceHint}</p>
          </div>
        ) : (
          <div />
        )}
        <div className="md:col-span-2">
          <TextField label={t.pay.note} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="md:col-span-2">
          <Button type="submit" disabled={!hydrated || create.isPending}>
            {t.pay.add}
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
          <p className="text-sm text-green-700 md:col-span-2" role="status" data-testid="pay-added">
            {t.pay.added(create.data.value.version)}
          </p>
        )}
      </form>
    </Card>
  );
}
