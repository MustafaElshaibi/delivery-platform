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
  createProvider,
  setRoutes,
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

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">{t.title}</h1>
      <p className="text-sm text-slate-600">{t.intro}</p>
      {failure && <Alert>{describe(failure)}</Alert>}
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
                  save={save}
                  busy={mutation.isPending}
                />
              ))}
              {data.providers.length === 0 && <li className="text-sm">{t.empty}</li>}
            </ul>
          </Card>
          <NewProvider adapters={data.adapters} save={save} busy={mutation.isPending} />
          <Chains data={data} save={save} busy={mutation.isPending} />
        </>
      )}
    </div>
  );
}

function Credentials({
  fields,
  values,
  onChange,
}: {
  fields: string[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  return fields.map((field) => (
    <TextField
      key={field}
      label={field}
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
  save,
  busy,
}: {
  provider: Provider;
  adapter: Adapter | undefined;
  save: Save;
  busy: boolean;
}) {
  const t = useT().communications;
  const updateFn = useServerFn(updateProvider);
  const [values, setValues] = useState<Record<string, string>>({});
  const fields = adapter?.credentialFields ?? [];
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
      {fields.length > 0 && (
        <form
          method="post"
          className="grid gap-2 sm:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            save(() => updateFn({ data: { id: provider.id, credentials: values } }));
            setValues({});
          }}
        >
          <Credentials fields={fields} values={values} onChange={setValues} />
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

function Chains({ data, save, busy }: { data: CommunicationsOverview; save: Save; busy: boolean }) {
  const t = useT().communications;
  const routesFn = useServerFn(setRoutes);
  const [channel, setChannel] = useState<Channel>('SMS');
  const [country, setCountry] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const usable = data.providers.filter((p) =>
    data.adapters.find((a) => a.key === p.adapter)?.channels.includes(channel),
  );
  const code = (id: string) => data.providers.find((p) => p.id === id)?.code ?? id;
  const chains = [...new Set(data.routes.map((r) => `${r.channel} ${r.country ?? ''}`))];
  const validCountry = country === '' || /^[A-Z]{2}$/.test(country);
  return (
    <Card title={t.chains}>
      <ul className="mb-4 space-y-1 text-sm">
        {chains.map((key) => {
          const rows = data.routes.filter((r) => `${r.channel} ${r.country ?? ''}` === key);
          return (
            <li key={key}>
              <bdi className="font-semibold">{rows[0]?.channel}</bdi>{' '}
              <bdi>{rows[0]?.country ?? t.defaultChain}</bdi>:{' '}
              <bdi>{rows.map((r) => r.providerCode).join(' → ')}</bdi>
            </li>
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
                country: channel === 'SMS' && country ? country : null,
                providerIds: picked,
              },
            }),
          );
        }}
      >
        <div className="grid gap-3 sm:grid-cols-3">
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
              <option value="SMS">SMS</option>
              <option value="EMAIL">EMAIL</option>
            </select>
          </label>
          {channel === 'SMS' && (
            <TextField
              label={t.country}
              dir="ltr"
              maxLength={2}
              value={country}
              onChange={(e) => setCountry(e.target.value.toUpperCase())}
            />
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
        <p className="text-sm">
          <bdi>{picked.map(code).join(' → ') || t.emptyChain}</bdi>
        </p>
        <div className="flex gap-3">
          <Button type="submit" disabled={busy || !validCountry}>
            {t.saveChain}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setPicked([])}>
            {t.clear}
          </Button>
        </div>
      </form>
    </Card>
  );
}
