import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  communicationsOverview,
  type CommunicationsOverview,
  createOperator,
  createProvider,
  deleteOperator,
  setRoutes,
  testSend,
  updateProvider,
} from '../../server/communications.functions';

/**
 * SMS and email providers (D-019, ADR-0026): accounts with write-only credentials, and the
 * fallback chain of each channel and country.
 */
export const Route = createFileRoute('/_authed/communications')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'communications.manage')) throw redirect({ to: '/' });
  },
  component: CommunicationsPage,
});

type Provider = CommunicationsOverview['providers'][number];
type Adapter = CommunicationsOverview['adapters'][number];
type Channel = 'SMS' | 'EMAIL';
type Save = (run: () => ReturnType<typeof createProvider>) => void;

/** WhatsApp carries the same phone codes as SMS, so both belong to the phone chains. */
const carries = (adapter: Adapter | undefined, channel: Channel) =>
  adapter !== undefined &&
  (adapter.channels.includes(channel) ||
    (channel === 'SMS' && adapter.channels.includes('WHATSAPP')));

const SELECT = 'w-full rounded-md border border-slate-300 px-3 py-2 text-sm';

function CommunicationsPage() {
  const t = useT().communications;
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const overviewFn = useServerFn(communicationsOverview);
  const overview = useQuery({ queryKey: ['communications'], queryFn: () => overviewFn() });
  const mutation = useMutation({
    mutationFn: (run: () => ReturnType<typeof createProvider>) => run(),
    onSuccess: (result) => {
      if (result.ok) queryClient.setQueryData(['communications'], result);
    },
  });
  const save: Save = (run) => mutation.mutate(run);
  const failure =
    overview.data && !overview.data.ok
      ? overview.data.error
      : mutation.data && !mutation.data.ok
        ? mutation.data.error
        : undefined;
  const data = overview.data?.ok ? overview.data.value : undefined;
  // A refused chain is said beside the chain form, where the order can be put right.
  const chainRefused = failure?.code === 'SMS_FIRST_REQUIRED' ? failure : undefined;

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">{t.title}</h1>
      <p className="text-sm text-slate-600">{t.intro}</p>
      {failure && !chainRefused && <Alert>{describe(failure)}</Alert>}
      {data && (
        <>
          {!data.canStoreCredentials && <Alert>{t.noKey}</Alert>}
          <Card title={t.providers}>
            <ul className="space-y-4">
              {data.providers.map((p) => (
                <ProviderRow
                  key={p.id}
                  provider={p}
                  adapter={data.adapters.find((a) => a.key === p.adapter)}
                  windowHours={data.healthWindowHours}
                  save={save}
                  busy={mutation.isPending}
                />
              ))}
              {data.providers.length === 0 && <li className="text-sm">{t.empty}</li>}
            </ul>
          </Card>
          <NewProvider adapters={data.adapters} save={save} busy={mutation.isPending} />
          <Chains
            data={data}
            save={save}
            busy={mutation.isPending}
            error={chainRefused && describe(chainRefused)}
          />
          <Operators data={data} save={save} busy={mutation.isPending} />
          <TestSend data={data} />
        </>
      )}
    </div>
  );
}

function Credentials({
  fields,
  optional,
  values,
  onChange,
}: {
  fields: string[];
  optional: string[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  const t = useT().communications;
  return [...fields, ...optional].map((field) => (
    <TextField
      key={field}
      label={optional.includes(field) ? t.optionalField(field) : field}
      type="password"
      autoComplete="off"
      dir="ltr"
      value={values[field] ?? ''}
      onChange={(e) => onChange({ ...values, [field]: e.target.value })}
    />
  ));
}

function ProviderRow({
  provider,
  adapter,
  windowHours,
  save,
  busy,
}: {
  provider: Provider;
  adapter: Adapter | undefined;
  windowHours: number;
  save: Save;
  busy: boolean;
}) {
  const t = useT().communications;
  const updateFn = useServerFn(updateProvider);
  const [values, setValues] = useState<Record<string, string>>({});
  const fields = adapter?.credentialFields ?? [];
  const optional = adapter?.optionalCredentialFields ?? [];
  return (
    <li
      className="space-y-2 border-b border-slate-100 pb-4"
      data-testid={`provider-${provider.code}`}
    >
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <bdi className="font-semibold">{provider.code}</bdi>
        <bdi className="text-slate-500">{provider.adapter}</bdi>
        <span>{provider.enabled ? t.on : t.off}</span>
        {fields.length > 0 && <span>{provider.hasCredentials ? t.saved : t.missing}</span>}
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() =>
            save(() => updateFn({ data: { id: provider.id, enabled: !provider.enabled } }))
          }
        >
          {provider.enabled ? t.disable : t.enable}
        </Button>
      </div>
      <p className="text-sm text-slate-600" data-testid={`health-${provider.code}`}>
        <span className="font-medium">{t.health[provider.health.status]}</span>
        {provider.health.attempts > 0 && (
          <>
            {' · '}
            {t.healthCounts(provider.health.accepted, provider.health.attempts, windowHours)}
            {' · '}
            {t.latency(provider.health.latencyP50Ms ?? 0, provider.health.latencyP95Ms ?? 0)}
            {provider.health.lastErrorClass && (
              <>
                {' · '}
                {t.lastError} <bdi dir="ltr">{provider.health.lastErrorClass}</bdi>
              </>
            )}
          </>
        )}
      </p>
      {provider.health.accepted > 0 && (
        <p className="text-sm text-slate-600" data-testid={`delivery-${provider.code}`}>
          {provider.receiptUrl
            ? t.delivery(
                provider.health.delivered,
                provider.health.accepted,
                provider.health.deliveryFailed,
                provider.health.noReceipt,
              )
            : t.noReceipts}
        </p>
      )}
      {(provider.cost.amounts.length > 0 || provider.cost.unpriced > 0) && (
        <ul className="text-sm text-slate-600" data-testid={`cost-${provider.code}`}>
          {provider.cost.amounts.map((c) => (
            <li key={c.currency ?? ''}>
              {t.cost} <bdi dir="ltr">{c.currency ? `${c.amount} ${c.currency}` : c.amount}</bdi>
              {!c.currency && ` (${t.noCurrency})`} · {t.pricedMessages(c.messages, windowHours)}
            </li>
          ))}
          {provider.cost.unpriced > 0 && <li>{t.unpriced(provider.cost.unpriced, windowHours)}</li>}
        </ul>
      )}
      {provider.receiptUrl && (
        <p className="break-all text-sm text-slate-600">
          {t.receiptUrl} <bdi dir="ltr">{provider.receiptUrl}</bdi>
        </p>
      )}
      {adapter?.channels.includes('WHATSAPP') && (
        <p className="text-sm text-slate-600">{t.whatsappNote}</p>
      )}
      {fields.length > 0 && (
        <form
          method="post"
          className="grid gap-2 sm:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            const filled = Object.fromEntries(Object.entries(values).filter(([, v]) => v));
            save(() => updateFn({ data: { id: provider.id, credentials: filled } }));
            setValues({});
          }}
        >
          <Credentials fields={fields} optional={optional} values={values} onChange={setValues} />
          <Button type="submit" disabled={busy || fields.some((f) => !values[f])}>
            {t.replace}
          </Button>
        </form>
      )}
    </li>
  );
}

function NewProvider({ adapters, save, busy }: { adapters: Adapter[]; save: Save; busy: boolean }) {
  const t = useT().communications;
  const hydrated = useHydrated();
  const createFn = useServerFn(createProvider);
  const [code, setCode] = useState('');
  const [adapter, setAdapter] = useState('');
  return (
    <Card title={t.add}>
      <form
        method="post"
        className="grid items-end gap-3 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          save(() => createFn({ data: { code, adapter } }));
          setCode('');
        }}
      >
        <TextField
          label={t.code}
          dir="ltr"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-slate-700">{t.adapter}</span>
          <select className={SELECT} value={adapter} onChange={(e) => setAdapter(e.target.value)}>
            <option value="" />
            {adapters.map((a) => (
              <option key={a.key} value={a.key}>
                {a.key}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" disabled={!hydrated || busy || !code || !adapter}>
          {t.add}
        </Button>
      </form>
    </Card>
  );
}

type Scope = 'default' | 'country' | 'market' | 'operator';
type RouteRow = CommunicationsOverview['routes'][number];

function Chains({
  data,
  save,
  busy,
  error,
}: {
  data: CommunicationsOverview;
  save: Save;
  busy: boolean;
  error: string | undefined;
}) {
  const t = useT().communications;
  const routesFn = useServerFn(setRoutes);
  const [channel, setChannel] = useState<Channel>('SMS');
  const [scope, setScope] = useState<Scope>('default');
  const [value, setValue] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const usable = data.providers.filter((p) =>
    carries(
      data.adapters.find((a) => a.key === p.adapter),
      channel,
    ),
  );
  const code = (id: string) => data.providers.find((p) => p.id === id)?.code ?? id;
  const operatorName = (id: string) => {
    const o = data.operators.find((x) => x.id === id);
    return o ? `${o.country} ${o.code}` : id;
  };
  const marketName = (id: string) => data.markets.find((m) => m.id === id)?.code ?? id;
  const label = (r: RouteRow) =>
    r.operatorId
      ? `${t.scopes.operator}: ${operatorName(r.operatorId)}`
      : r.marketId
        ? `${t.scopes.market}: ${marketName(r.marketId)}`
        : (r.country ?? t.defaultChain);
  const key = (r: RouteRow) => `${r.channel} ${r.country} ${r.marketId} ${r.operatorId}`;
  const chains = [...new Set(data.routes.map(key))];
  const effective: Scope = channel === 'SMS' ? scope : 'default';
  const valid =
    effective === 'default' || (effective === 'country' ? /^[A-Z]{2}$/.test(value) : value !== '');
  const options =
    effective === 'market'
      ? data.markets.map((m) => ({ id: m.id, name: `${m.code} · ${m.name}` }))
      : data.operators.map((o) => ({ id: o.id, name: `${o.country} ${o.code}` }));
  return (
    <Card title={t.chains}>
      <p className="mb-3 text-sm text-slate-600">{t.precedence}</p>
      <ul className="mb-4 space-y-1 text-sm">
        {chains.map((chain) => {
          const rows = data.routes.filter((r) => key(r) === chain);
          const [first] = rows;
          return (
            first && (
              <li key={chain}>
                <bdi className="font-semibold">{t.chainChannel[first.channel as Channel]}</bdi>{' '}
                <bdi>{label(first)}</bdi>: <bdi>{rows.map((r) => r.providerCode).join(' → ')}</bdi>
              </li>
            )
          );
        })}
        {chains.length === 0 && <li>{t.noChains}</li>}
      </ul>
      <form
        method="post"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save(() =>
            routesFn({
              data: {
                channel,
                country: effective === 'country' ? value : null,
                marketId: effective === 'market' ? value : null,
                operatorId: effective === 'operator' ? value : null,
                providerIds: picked,
              },
            }),
          );
        }}
      >
        <div className="grid gap-3 sm:grid-cols-4">
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t.channel}</span>
            <select
              className={SELECT}
              value={channel}
              onChange={(e) => {
                setChannel(e.target.value as Channel);
                setPicked([]);
              }}
            >
              <option value="SMS">{t.chainChannel.SMS}</option>
              <option value="EMAIL">{t.chainChannel.EMAIL}</option>
            </select>
          </label>
          {channel === 'SMS' && (
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-slate-700">{t.scope}</span>
              <select
                className={SELECT}
                value={scope}
                onChange={(e) => {
                  setScope(e.target.value as Scope);
                  setValue('');
                }}
              >
                {(['default', 'country', 'market', 'operator'] as const).map((s) => (
                  <option key={s} value={s}>
                    {t.scopes[s]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {effective === 'country' && (
            <TextField
              label={t.country}
              dir="ltr"
              maxLength={2}
              value={value}
              onChange={(e) => setValue(e.target.value.toUpperCase())}
            />
          )}
          {(effective === 'market' || effective === 'operator') && (
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-slate-700">{t.scopes[effective]}</span>
              <select className={SELECT} value={value} onChange={(e) => setValue(e.target.value)}>
                <option value="" />
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t.addToChain}</span>
            <select
              className={SELECT}
              value=""
              onChange={(e) => e.target.value && setPicked([...picked, e.target.value])}
            >
              <option value="" />
              {usable
                .filter((p) => !picked.includes(p.id))
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code}
                  </option>
                ))}
            </select>
          </label>
        </div>
        {effective === 'market' && <p className="text-sm text-slate-600">{t.marketNote}</p>}
        {channel === 'SMS' && <p className="text-sm text-slate-600">{t.smsFirst}</p>}
        <p className="text-sm">
          <bdi>{picked.map(code).join(' → ') || t.emptyChain}</bdi>
        </p>
        <div className="flex gap-3">
          <Button type="submit" disabled={busy || !valid}>
            {t.saveChain}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setPicked([])}>
            {t.clear}
          </Button>
        </div>
        {error && <Alert>{error}</Alert>}
      </form>
    </Card>
  );
}

function Operators({
  data,
  save,
  busy,
}: {
  data: CommunicationsOverview;
  save: Save;
  busy: boolean;
}) {
  const t = useT().communications;
  const createFn = useServerFn(createOperator);
  const deleteFn = useServerFn(deleteOperator);
  const [country, setCountry] = useState('');
  const [code, setCode] = useState('');
  const [prefixes, setPrefixes] = useState('');
  const list = prefixes.split(/[\s,،]+/).filter(Boolean);
  return (
    <Card title={t.operators}>
      <p className="mb-3 text-sm text-slate-600">{t.operatorsNote}</p>
      <ul className="mb-4 space-y-1 text-sm">
        {data.operators.map((o) => (
          <li key={o.id} className="flex flex-wrap items-center gap-3">
            <bdi className="font-semibold">
              {o.country} {o.code}
            </bdi>
            <bdi dir="ltr">{o.prefixes.join(', ')}</bdi>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => save(() => deleteFn({ data: { id: o.id } }))}
            >
              {t.remove}
            </Button>
          </li>
        ))}
        {data.operators.length === 0 && <li>{t.noOperators}</li>}
      </ul>
      <form
        method="post"
        className="grid items-end gap-3 sm:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault();
          save(() => createFn({ data: { country, code, prefixes: list } }));
        }}
      >
        <TextField
          label={t.operatorCountry}
          dir="ltr"
          maxLength={2}
          value={country}
          onChange={(e) => setCountry(e.target.value.toUpperCase())}
        />
        <TextField
          label={t.code}
          dir="ltr"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <TextField
          label={t.prefixes}
          dir="ltr"
          value={prefixes}
          onChange={(e) => setPrefixes(e.target.value)}
        />
        <Button type="submit" disabled={busy || !country || !code || list.length === 0}>
          {t.addOperator}
        </Button>
      </form>
    </Card>
  );
}

function TestSend({ data }: { data: CommunicationsOverview }) {
  const t = useT().communications;
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const sendFn = useServerFn(testSend);
  const [providerId, setProviderId] = useState('');
  const [phone, setPhone] = useState('');
  const send = useMutation({
    mutationFn: () => sendFn({ data: { providerId, phone } }),
    // The attempt counts towards the provider's health.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['communications'] }),
  });
  const sms = data.providers.filter((p) =>
    carries(
      data.adapters.find((a) => a.key === p.adapter),
      'SMS',
    ),
  );
  return (
    <Card title={t.testTitle}>
      <p className="mb-3 text-sm text-slate-600">{t.testNote}</p>
      <form
        method="post"
        className="grid items-end gap-3 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate();
        }}
      >
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-slate-700">{t.testProvider}</span>
          <select
            className={SELECT}
            value={providerId}
            onChange={(e) => setProviderId(e.target.value)}
          >
            <option value="" />
            {sms.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code}
              </option>
            ))}
          </select>
        </label>
        <TextField
          label={t.testPhone}
          dir="ltr"
          type="tel"
          autoComplete="off"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        <Button type="submit" disabled={send.isPending || !providerId || !phone}>
          {t.testButton}
        </Button>
      </form>
      {send.data && !send.data.ok && <Alert>{describe(send.data.error)}</Alert>}
      {send.data?.ok && (
        <p className="mt-3 text-sm" role="status">
          {t.outcomes[send.data.value.outcome]} · {t.took(send.data.value.latencyMs)}
          {send.data.value.errorClass && (
            <>
              {' · '}
              <bdi dir="ltr">{send.data.value.errorClass}</bdi>
            </>
          )}
        </p>
      )}
    </Card>
  );
}
