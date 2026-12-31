import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../../lib/zod';
import { useMarketChoice } from '../../components/finance';
import { Alert, Button, Card, Loading, Notice, StatusTag, TextField } from '../../components/ui';
import { CourierField, DeliveryField } from '../../components/choices';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { orderRef } from '../../lib/delivery-labels';
import { formatMinor, toMinor } from '../../lib/money';
import { ruleStates, SCOPE_ORDER } from '../../lib/payout-rules';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  type AdditionRule,
  type CourierAddition,
  createAdditionRule,
  decideAddition,
  decideAdditionRule,
  decideReversal,
  listAdditionRules,
  listAdditions,
  proposeAddition,
  proposeReversal,
  retireAdditionRule,
} from '../../server/additions.functions';
import { type PayoutScopeOptions, payoutScopes } from '../../server/payouts.functions';
import { policySubjects } from '../../server/policies.functions';

/**
 * Courier pay additions (T-DELIVERY-012, D-011): Finance-entered rates for waiting, failed
 * delivery and return trip, the additions they produced, and manual bonuses decided by a second
 * person. The API enforces permissions and four eyes; this view only hides what would be refused.
 */
export const Route = createFileRoute('/_authed/courier-additions')({
  validateSearch: z.object({ marketId: z.uuid().optional() }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'courier.pay.read')) throw redirect({ to: '/' });
  },
  component: AdditionsPage,
});

const rulesKey = (marketId: string) => ['admin-addition-rules', marketId];
const ADDITIONS_KEY = ['admin-pay-additions'];

function AdditionsPage() {
  const t = useT();
  const describe = useDescribeError();
  const { marketId } = useMarketChoice(Route.useSearch().marketId);
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const subjectsFn = useServerFn(policySubjects);
  const markets = useQuery({
    queryKey: ['admin-policy-subjects', 'MARKET'],
    queryFn: () => subjectsFn({ data: { scope: 'MARKET' } }),
  });
  return (
    <div className="space-y-6">
      <h1 className="ws-title-lg">{t.additions.title}</h1>
      <p className="max-w-3xl ws-body-sm text-text-muted">{t.additions.intro}</p>
      <Card>
        <label htmlFor="additions-market" className="ws-field__label">
          {t.pay.market}
        </label>
        {markets.data && !markets.data.ok ? (
          <Alert>{describe(markets.data.error)}</Alert>
        ) : (
          <select
            id="additions-market"
            value={marketId ?? ''}
            onChange={(e) =>
              e.target.value && void navigate({ search: { marketId: e.target.value } })
            }
            className="ws-input max-w-md"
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
        <MarketAdditions
          marketId={marketId}
          viewerId={profile.id}
          canSetRates={hasPermission(profile, 'policies.finance.manage')}
          canManage={hasPermission(profile, 'courier.pay.manage')}
        />
      )}
    </div>
  );
}

function MarketAdditions({
  marketId,
  viewerId,
  canSetRates,
  canManage,
}: {
  marketId: string;
  viewerId: string;
  canSetRates: boolean;
  canManage: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const scopesFn = useServerFn(payoutScopes);
  const rulesFn = useServerFn(listAdditionRules);
  const scopes = useQuery({
    queryKey: ['admin-payout-scopes', marketId],
    queryFn: () => scopesFn({ data: { marketId } }),
  });
  const rules = useQuery({
    queryKey: rulesKey(marketId),
    queryFn: () => rulesFn({ data: { marketId } }),
    staleTime: 0,
  });
  if (scopes.isPending || rules.isPending) {
    return <Loading shape="table">{t.common.loading}</Loading>;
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
    if (scope === 'COURIER')
      return t.additions.courierLabel(`#${scopeId.replace(/-/g, '').slice(-6).toUpperCase()}`);
    if (scope === 'MARKET') return t.pay.wholeMarket(options.marketName);
    if (scope === 'CITY') return t.pay.cityLabel(cityName(scopeId));
    const area = options.areas.find((a) => a.id === scopeId);
    return area ? t.pay.zoneLabel(area.name, cityName(area.cityId)) : t.pay.unknownScope;
  };
  return (
    <>
      <RatesTable
        rules={rules.data.value}
        options={options}
        scopeLabel={scopeLabel}
        canManage={canSetRates}
        viewerId={viewerId}
      />
      {canSetRates ? (
        <AddRate options={options} cityName={cityName} />
      ) : (
        <p className="ws-body-sm text-text-muted">{t.additions.readOnlyRates}</p>
      )}
      {canManage && <ProposeCard options={options} />}
      <AdditionsList options={options} viewerId={viewerId} canManage={canManage} />
    </>
  );
}

function RatesTable({
  rules,
  options,
  scopeLabel,
  canManage,
  viewerId,
}: {
  rules: AdditionRule[];
  options: PayoutScopeOptions;
  scopeLabel: (scope: string, scopeId: string) => string;
  canManage: boolean;
  viewerId: string;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const retireFn = useServerFn(retireAdditionRule);
  const retire = useMutation({
    mutationFn: (ruleId: string) => retireFn({ data: { ruleId } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: rulesKey(options.marketId) }),
  });
  const decideFn = useServerFn(decideAdditionRule);
  const decide = useMutation({
    mutationFn: (data: { ruleId: string; step: 'approve' | 'reject' }) => decideFn({ data }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: rulesKey(options.marketId) }),
  });
  const money = (minor: string) =>
    `${formatMinor(minor, options.currencyExponent)} ${options.currency}`;
  const dateTime = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  // Versions are separate per kind, so the state of each is worked out per kind.
  const states = new Map<string, string>();
  for (const kind of new Set(rules.map((r) => r.kind))) {
    for (const [id, state] of ruleStates(
      rules.filter((r) => r.kind === kind && r.status === 'APPROVED'),
      Date.now(),
    )) {
      states.set(id, state);
    }
  }
  const sorted = [...rules].sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) ||
      (SCOPE_ORDER[a.scope] ?? 9) - (SCOPE_ORDER[b.scope] ?? 9) ||
      scopeLabel(a.scope, a.scopeId).localeCompare(scopeLabel(b.scope, b.scopeId)) ||
      b.version - a.version,
  );
  return (
    <Card title={t.additions.ratesTitle}>
      {rules.length === 0 ? (
        <p className="ws-body-sm text-text-muted">{t.additions.noRates}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="ws-table" data-testid="addition-rules">
            <thead>
              <tr>
                <th>{t.additions.kind}</th>
                <th>{t.pay.appliesTo}</th>
                <th>{t.pay.version}</th>
                <th>{t.additions.rate}</th>
                <th>{t.pay.from}</th>
                <th>{t.pay.state}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => {
                const state = states.get(r.id) ?? 'ENDED';
                const proposed = r.status === 'PROPOSED';
                return (
                  <tr key={r.id} data-testid={`addition-rule-${r.id}`}>
                    <td>{t.additions.kindLabel[r.kind] ?? r.kind}</td>
                    <td>
                      {scopeLabel(r.scope, r.scopeId)}
                      {r.note && <div className="ws-caption text-text-muted">“{r.note}”</div>}
                      {r.reason && <div className="ws-caption text-text-muted">“{r.reason}”</div>}
                    </td>
                    <td>{r.version}</td>
                    <td>
                      <bdi dir="ltr">
                        {r.kind === 'WAITING_TIME'
                          ? t.additions.waitingRate(
                              money(r.perMinuteMinor ?? '0'),
                              r.graceMinutes ?? 0,
                              r.capMinor ? money(r.capMinor) : null,
                            )
                          : money(r.fixedMinor ?? '0')}
                      </bdi>
                      {r.fixture && (
                        <div className="ws-caption font-normal text-warning">{t.pay.fixture}</div>
                      )}
                    </td>
                    <td>{dateTime.format(new Date(r.validFrom))}</td>
                    <td data-status={r.status === 'APPROVED' ? state : r.status}>
                      <StatusTag status={r.status === 'APPROVED' ? state : r.status}>
                        {r.status === 'APPROVED'
                          ? t.pay.stateLabel[state]
                          : t.additions.status[r.status]}
                      </StatusTag>
                    </td>
                    <td className="ws-end whitespace-nowrap">
                      {proposed && canManage && r.proposedBy === viewerId && (
                        <span className="ws-caption text-text-muted">
                          {t.additions.waitingOther}
                        </span>
                      )}
                      {proposed && canManage && r.proposedBy !== viewerId && (
                        <div className="flex justify-end gap-2">
                          <Button
                            size="sm"
                            disabled={!hydrated || decide.isPending}
                            onClick={() => decide.mutate({ ruleId: r.id, step: 'approve' })}
                          >
                            {t.additions.approve}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={!hydrated || decide.isPending}
                            onClick={() => decide.mutate({ ruleId: r.id, step: 'reject' })}
                          >
                            {t.additions.reject}
                          </Button>
                        </div>
                      )}
                      {canManage &&
                        !proposed &&
                        r.status === 'APPROVED' &&
                        (state === 'CURRENT' || state === 'SCHEDULED') && (
                          <Button
                            size="sm"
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
      {decide.data && !decide.data.ok && (
        <div className="mt-3">
          <Alert>{describe(decide.data.error)}</Alert>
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

type RateKind = 'WAITING_TIME' | 'FAILED_DELIVERY' | 'RETURN_TRIP';

function AddRate({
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
  const createFn = useServerFn(createAdditionRule);
  const [target, setTarget] = useState('');
  const [kind, setKind] = useState<RateKind | ''>('');
  const [amount, setAmount] = useState('');
  const [grace, setGrace] = useState('');
  const [cap, setCap] = useState('');
  const [note, setNote] = useState('');
  const [courierId, setCourierId] = useState('');
  const [why, setWhy] = useState('');
  const personal = target === 'COURIER';
  const [problem, setProblem] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (input: Parameters<typeof createFn>[0]['data']) => createFn({ data: input }),
    onSuccess: async (result) => {
      if (result.ok) {
        setAmount('');
        setGrace('');
        setCap('');
        setNote('');
        setWhy('');
      }
      await queryClient.invalidateQueries({ queryKey: rulesKey(options.marketId) });
    },
  });
  const exp = options.currencyExponent;
  const positive = (text: string) => {
    const minor = toMinor(text, exp);
    return minor && minor !== '0' ? minor : null;
  };

  return (
    <Card title={t.additions.addTitle}>
      <form
        className="grid gap-3 md:grid-cols-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const [scope, scopeId] = personal ? ['COURIER', courierId] : target.split(':');
          if (!scope || !scopeId || !kind) return setProblem(t.pay.chooseScope);
          if (personal && why.trim().length < 3) return setProblem(t.additions.enterReason);
          const where = {
            scope: scope as 'COURIER' | 'MARKET' | 'CITY' | 'SERVICE_AREA',
            scopeId,
            ...(personal ? { reason: why.trim() } : {}),
          };
          const noteText = note.trim() ? { note: note.trim() } : {};
          const amountMinor = positive(amount);
          if (!amountMinor) return setProblem(t.additions.enterPositive);
          if (kind === 'WAITING_TIME') {
            if (!/^[0-9]{1,4}$/.test(grace.trim())) return setProblem(t.additions.enterGrace);
            let capMinor: string | undefined;
            if (cap.trim()) {
              const parsed = positive(cap);
              if (!parsed) return setProblem(t.additions.enterPositive);
              capMinor = parsed;
            }
            setProblem(null);
            create.mutate({
              ...where,
              kind,
              perMinuteMinor: amountMinor,
              graceMinutes: Number(grace.trim()),
              ...(capMinor ? { capMinor } : {}),
              ...noteText,
            });
          } else {
            setProblem(null);
            create.mutate({ ...where, kind, fixedMinor: amountMinor, ...noteText });
          }
        }}
      >
        <div>
          <label htmlFor="addition-scope" className="ws-field__label">
            {t.pay.appliesTo}
          </label>
          <select
            id="addition-scope"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="ws-input"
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
            <option value="COURIER">{t.additions.oneCourier}</option>
          </select>
        </div>
        <div>
          <label htmlFor="addition-kind" className="ws-field__label">
            {t.additions.kind}
          </label>
          <select
            id="addition-kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as RateKind | '')}
            className="ws-input"
          >
            <option value="">{t.additions.chooseKind}</option>
            {(['WAITING_TIME', 'FAILED_DELIVERY', 'RETURN_TRIP'] as const).map((k) => (
              <option key={k} value={k}>
                {t.additions.kindLabel[k]}
              </option>
            ))}
          </select>
        </div>
        {personal && (
          <>
            <CourierField
              marketId={options.marketId}
              hint={t.additions.courierHint}
              data-testid="rate-courier"
              value={courierId || undefined}
              onChange={(id) => setCourierId(id ?? '')}
            />
            <TextField
              label={t.additions.courierReason}
              value={why}
              onChange={(e) => setWhy(e.target.value)}
            />
          </>
        )}
        {kind !== '' && (
          <TextField
            label={
              kind === 'WAITING_TIME'
                ? t.additions.perMinuteField(options.currency)
                : t.additions.fixedField(options.currency)
            }
            inputMode="decimal"
            dir="ltr"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        )}
        {kind === 'WAITING_TIME' && (
          <>
            <TextField
              label={t.additions.graceField}
              inputMode="numeric"
              dir="ltr"
              value={grace}
              onChange={(e) => setGrace(e.target.value)}
            />
            <TextField
              label={t.additions.capField(options.currency)}
              inputMode="decimal"
              dir="ltr"
              value={cap}
              onChange={(e) => setCap(e.target.value)}
            />
          </>
        )}
        <div className="md:col-span-2">
          <TextField label={t.pay.note} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="md:col-span-2">
          <Button type="submit" disabled={!hydrated || create.isPending}>
            {t.additions.add}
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
          <Notice className="md:col-span-2" data-testid="addition-rate-added">
            {create.data.value.status === 'PROPOSED'
              ? t.additions.sent
              : t.additions.added(create.data.value.version)}
          </Notice>
        )}
      </form>
    </Card>
  );
}

function ProposeCard({ options }: { options: PayoutScopeOptions }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const proposeFn = useServerFn(proposeAddition);
  const [courierId, setCourierId] = useState<string>();
  const [deliveryId, setDeliveryId] = useState('');
  const [kind, setKind] = useState<'BONUS' | 'ADJUSTMENT'>('BONUS');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const propose = useMutation({
    mutationFn: (data: Parameters<typeof proposeFn>[0]['data']) => proposeFn({ data }),
    onSuccess: async (result) => {
      if (!result.ok) return;
      setDeliveryId('');
      setAmount('');
      setReason('');
      await queryClient.invalidateQueries({ queryKey: ADDITIONS_KEY });
    },
  });
  return (
    <Card title={t.additions.proposeTitle}>
      <form
        className="grid max-w-xl gap-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const amountMinor = toMinor(amount, options.currencyExponent);
          if (!amountMinor || amountMinor === '0') return setProblem(t.additions.enterPositive);
          setProblem(null);
          propose.mutate({
            deliveryId,
            marketId: options.marketId,
            kind,
            amountMinor,
            reason,
          });
        }}
      >
        <CourierField
          marketId={options.marketId}
          data-testid="addition-courier"
          value={courierId}
          onChange={(id) => {
            setCourierId(id);
            setDeliveryId('');
          }}
        />
        <DeliveryField
          marketId={options.marketId}
          courierId={courierId}
          disabled={!courierId}
          hint={courierId ? undefined : t.choices.courierFirst}
          data-testid="addition-delivery"
          value={deliveryId || undefined}
          onChange={(id) => setDeliveryId(id ?? '')}
        />
        <label className="ws-field">
          <span className="ws-field__label">{t.additions.kind}</span>
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as 'BONUS' | 'ADJUSTMENT')}
            className="ws-input"
          >
            <option value="BONUS">{t.additions.kindLabel.BONUS}</option>
            <option value="ADJUSTMENT">{t.additions.kindLabel.ADJUSTMENT}</option>
          </select>
        </label>
        <TextField
          label={t.additions.amount(options.currency)}
          inputMode="decimal"
          dir="ltr"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <TextField
          label={t.additions.reason}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <div>
          <Button
            type="submit"
            disabled={!hydrated || propose.isPending || reason.trim().length < 3 || !deliveryId}
          >
            {t.additions.submit}
          </Button>
        </div>
        {problem && <Alert>{problem}</Alert>}
        {propose.data && !propose.data.ok && <Alert>{describe(propose.data.error)}</Alert>}
        {propose.data?.ok && <Notice data-testid="addition-proposed">{t.additions.sent}</Notice>}
      </form>
    </Card>
  );
}

function AdditionsList({
  options,
  viewerId,
  canManage,
}: {
  options: PayoutScopeOptions;
  viewerId: string;
  canManage: boolean;
}) {
  const t = useT();
  const describe = useDescribeError();
  const listFn = useServerFn(listAdditions);
  const list = useQuery({ queryKey: ADDITIONS_KEY, queryFn: () => listFn(), staleTime: 0 });
  const rows = list.data?.ok ? list.data.value.filter((a) => a.marketId === options.marketId) : [];
  return (
    <Card title={t.additions.listTitle}>
      {list.isPending && <Loading shape="table">{t.common.loading}</Loading>}
      {list.data && !list.data.ok && <Alert>{describe(list.data.error)}</Alert>}
      {list.data?.ok && rows.length === 0 && (
        <p className="ws-body-sm text-text-muted">{t.additions.none}</p>
      )}
      {rows.length > 0 && (
        <ul className="divide-y divide-border" data-testid="addition-list">
          {rows.map((a) => (
            <AdditionRow key={a.id} addition={a} canManage={canManage} viewerId={viewerId} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function detailsText(a: CourierAddition, t: ReturnType<typeof useT>): string | null {
  const d = a.details;
  if (a.kind !== 'WAITING_TIME' || !d) return null;
  const text = t.additions.waited(
    Number(d.waitedMinutes ?? 0),
    Number(d.graceMinutes ?? 0),
    Number(d.paidMinutes ?? 0),
  );
  return d.capped ? `${text}, ${t.additions.capped}` : text;
}

function AdditionRow({
  addition: a,
  canManage,
  viewerId,
}: {
  addition: CourierAddition;
  canManage: boolean;
  viewerId: string;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const decideFn = useServerFn(decideAddition);
  const decide = useMutation({
    mutationFn: (step: 'approve' | 'reject') => decideFn({ data: { id: a.id, step } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ADDITIONS_KEY }),
  });
  const pending = canManage && a.status === 'PROPOSED';
  const details = detailsText(a, t);
  return (
    <li className="space-y-2 py-3 ws-body-sm" data-testid={`addition-${a.kind}-${a.orderId}`}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <bdi dir="ltr" className="ws-num font-medium">
          {orderRef(a.orderNumber)}
        </bdi>
        <span>{t.additions.kindLabel[a.kind] ?? a.kind}</span>
        <bdi dir="ltr" className="font-semibold">
          {formatMinor(a.amountMinor, a.currencyExponent)} {a.currency}
        </bdi>
        <span data-status={a.status}>
          <StatusTag status={a.status}>{t.additions.status[a.status] ?? a.status}</StatusTag>
        </span>
        <span className="ws-caption text-text-muted">
          {a.proposedBy === null ? t.additions.calculated : t.additions.byHand}
        </span>
      </div>
      {a.reason && <p className="text-text-muted">“{a.reason}”</p>}
      {details && <p className="text-text-muted">{details}</p>}
      {canManage && <Reversal addition={a} viewerId={viewerId} />}
      {!canManage && a.reversal?.status === 'APPROVED' && (
        <p className="text-warning">{t.additions.reversed(a.reversal.reason)}</p>
      )}
      {pending && a.proposedBy === viewerId && (
        <p className="text-text-muted">{t.additions.waitingOther}</p>
      )}
      {pending && a.proposedBy !== viewerId && (
        <div className="flex flex-wrap gap-2">
          <Button disabled={!hydrated || decide.isPending} onClick={() => decide.mutate('approve')}>
            {t.additions.approve}
          </Button>
          <Button
            variant="ghost"
            disabled={!hydrated || decide.isPending}
            onClick={() => decide.mutate('reject')}
          >
            {t.additions.reject}
          </Button>
        </div>
      )}
      {decide.data && !decide.data.ok && <Alert>{describe(decide.data.error)}</Alert>}
    </li>
  );
}

/** Reversing a whole approved addition: proposed by one person, approved by another. */
function Reversal({ addition: a, viewerId }: { addition: CourierAddition; viewerId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const proposeFn = useServerFn(proposeReversal);
  const decideFn = useServerFn(decideReversal);
  const [reason, setReason] = useState('');
  const [open, setOpen] = useState(false);
  const settled = () => queryClient.invalidateQueries({ queryKey: ADDITIONS_KEY });
  const propose = useMutation({
    mutationFn: () => proposeFn({ data: { additionId: a.id, reason } }),
    onSettled: settled,
  });
  const decide = useMutation({
    mutationFn: (step: 'approve' | 'reject') =>
      decideFn({ data: { reversalId: a.reversal!.id, step } }),
    onSettled: settled,
  });
  const reversal = a.reversal;
  return (
    <div className="space-y-2" data-testid={`reversal-${a.id}`}>
      {reversal?.status === 'APPROVED' && (
        <p className="text-warning">{t.additions.reversed(reversal.reason)}</p>
      )}
      {reversal?.status === 'PROPOSED' && (
        <>
          <p className="text-text-muted">{t.additions.reversalProposed(reversal.reason)}</p>
          {reversal.proposedBy === viewerId ? (
            <p className="text-text-muted">{t.additions.waitingOther}</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!hydrated || decide.isPending}
                onClick={() => decide.mutate('approve')}
              >
                {t.additions.approveReversal}
              </Button>
              <Button
                variant="ghost"
                disabled={!hydrated || decide.isPending}
                onClick={() => decide.mutate('reject')}
              >
                {t.additions.reject}
              </Button>
            </div>
          )}
        </>
      )}
      {a.reversible && !open && (
        <Button variant="ghost" disabled={!hydrated} onClick={() => setOpen(true)}>
          {t.additions.reverse}
        </Button>
      )}
      {a.reversible && open && (
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            label={t.additions.reason}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button
            disabled={propose.isPending || reason.trim().length < 3}
            onClick={() => propose.mutate()}
          >
            {t.additions.submit}
          </Button>
        </div>
      )}
      {propose.data && !propose.data.ok && <Alert>{describe(propose.data.error)}</Alert>}
      {decide.data && !decide.data.ok && <Alert>{describe(decide.data.error)}</Alert>}
    </div>
  );
}
