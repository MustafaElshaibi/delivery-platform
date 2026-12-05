import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  changePolicy,
  type JsonObject,
  mapProviders,
  policyHistory,
  policySubjects,
  policyView,
} from '../../server/policies.functions';

/**
 * Map providers (T-GEO-010, D-020): the `maps.providers` policy edited on its own page. Each
 * capability has its own provider, switch, attribution and caching time, for the whole platform
 * or one market. The API validates every value and audits the change.
 */
export const Route = createFileRoute('/_authed/maps')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'maps.manage')) throw redirect({ to: '/' });
  },
  component: MapsPage,
});

const KEY = 'maps.providers';
const CAPABILITIES = ['tiles', 'geocoding', 'reverseGeocoding', 'routing', 'travelTime'] as const;
type Capability = (typeof CAPABILITIES)[number];

/** One capability as typed into the form. */
interface Row {
  provider: string;
  enabled: boolean;
  attribution: string;
  cacheTtlSeconds: string;
  urlTemplate: string;
}

function toRows(value: JsonObject): Record<Capability, Row> {
  return Object.fromEntries(
    CAPABILITIES.map((c) => {
      const v = (value[c] ?? {}) as JsonObject;
      const text = (name: string) => (v[name] == null ? '' : String(v[name]));
      return [
        c,
        {
          provider: text('provider'),
          enabled: v.enabled === true,
          attribution: text('attribution'),
          cacheTtlSeconds: text('cacheTtlSeconds'),
          urlTemplate: text('urlTemplate'),
        },
      ];
    }),
  ) as Record<Capability, Row>;
}

function toValue(rows: Record<Capability, Row>): JsonObject {
  const orNull = (s: string) => (s.trim() === '' ? null : s.trim());
  return Object.fromEntries(
    CAPABILITIES.map((c) => {
      const r = rows[c];
      const seconds = orNull(r.cacheTtlSeconds);
      return [
        c,
        {
          provider: orNull(r.provider),
          enabled: r.enabled,
          attribution: orNull(r.attribution),
          // Anything that is not a number is sent as typed, so the API names the field.
          cacheTtlSeconds: seconds !== null && /^\d+$/.test(seconds) ? Number(seconds) : seconds,
          ...(c === 'tiles' ? { urlTemplate: orNull(r.urlTemplate) } : {}),
        },
      ];
    }),
  );
}

function MapsPage() {
  const t = useT();
  const describe = useDescribeError();
  const subjectsFn = useServerFn(policySubjects);
  const markets = useQuery({
    queryKey: ['admin-policy-subjects', 'MARKET'],
    queryFn: () => subjectsFn({ data: { scope: 'MARKET' } }),
  });
  const [marketId, setMarketId] = useState('');
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t.maps.title}</h1>
        <p className="mt-1 text-sm text-slate-600">{t.maps.intro}</p>
      </div>
      <label className="block max-w-md text-sm">
        <span className="mb-1 block font-medium text-slate-700">{t.maps.appliesTo}</span>
        <select
          className="w-full rounded-md border border-slate-300 px-3 py-2"
          value={marketId}
          onChange={(e) => setMarketId(e.target.value)}
        >
          <option value="">{t.maps.platform}</option>
          {markets.data?.ok &&
            (markets.data.value as { id: string; label: string }[]).map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
        </select>
      </label>
      {markets.data && !markets.data.ok && <Alert>{describe(markets.data.error)}</Alert>}
      <MapsForm key={marketId} marketId={marketId} />
    </div>
  );
}

function MapsForm({ marketId }: { marketId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const viewFn = useServerFn(policyView);
  const historyFn = useServerFn(policyHistory);
  const changeFn = useServerFn(changePolicy);
  const providersFn = useServerFn(mapProviders);
  const target = marketId
    ? { key: KEY, scope: 'MARKET' as const, subjectId: marketId }
    : { key: KEY, scope: 'PLATFORM' as const };
  const queryKey = ['admin-policy', KEY, marketId || 'PLATFORM'];
  const view = useQuery({ queryKey, queryFn: () => viewFn({ data: target }) });
  const history = useQuery({
    queryKey: [...queryKey, 'history'],
    queryFn: () => historyFn({ data: target }),
  });
  const providers = useQuery({ queryKey: ['map-providers'], queryFn: () => providersFn() });
  const current = view.data?.ok ? view.data.value : undefined;
  const [rows, setRows] = useState<Record<Capability, Row>>();
  const [reason, setReason] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (current?.effective) setRows(toRows(current.effective));
  }, [current]);

  const change = useMutation({
    mutationFn: (value: JsonObject | null) =>
      changeFn({
        data: { ...target, value, reason, expectedRevision: current?.revision ?? 0 },
      }),
    onSuccess: async (result) => {
      if (result.ok) {
        setReason('');
        setSaved(true);
      }
      await queryClient.invalidateQueries({ queryKey: ['admin-policy', KEY] });
    },
  });

  if (!current || !rows || !providers.data?.ok) {
    const failed = [view.data, providers.data].find((d) => d && !d.ok);
    if (failed && !failed.ok) return <Alert>{describe(failed.error)}</Alert>;
    return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  }
  const available = providers.data.value;
  const set = (capability: Capability, patch: Partial<Row>) => {
    setSaved(false);
    setRows((prev) => prev && { ...prev, [capability]: { ...prev[capability], ...patch } });
  };
  const ready = hydrated && !change.isPending && reason.trim().length >= 3;

  return (
    <>
      <form
        className="space-y-6"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          change.mutate(toValue(rows));
        }}
      >
        {marketId && current.override === null && (
          <p className="text-sm text-slate-600">{t.maps.inherits}</p>
        )}
        {CAPABILITIES.map((c) => (
          <Card key={c} title={t.maps.capabilities[c]}>
            <div className="grid gap-3 md:grid-cols-2" data-testid={`map-${c}`}>
              <label className="block text-sm">
                <span className="mb-1 block font-medium text-slate-700">{t.maps.provider}</span>
                <select
                  className="w-full rounded-md border border-slate-300 px-3 py-2"
                  value={rows[c].provider}
                  onChange={(e) => set(c, { provider: e.target.value })}
                >
                  <option value="">{t.maps.none}</option>
                  {available
                    .filter((p) => p.capabilities.includes(c))
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </label>
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <input
                  type="checkbox"
                  checked={rows[c].enabled}
                  onChange={(e) => set(c, { enabled: e.target.checked })}
                />
                {t.maps.enabled}
              </label>
              {c === 'tiles' && (
                <TextField
                  label={t.maps.urlTemplate}
                  dir="ltr"
                  value={rows[c].urlTemplate}
                  onChange={(e) => set(c, { urlTemplate: e.target.value })}
                />
              )}
              <TextField
                label={t.maps.attribution}
                value={rows[c].attribution}
                onChange={(e) => set(c, { attribution: e.target.value })}
              />
              <TextField
                label={t.maps.cacheTtl}
                dir="ltr"
                inputMode="numeric"
                value={rows[c].cacheTtlSeconds}
                onChange={(e) => set(c, { cacheTtlSeconds: e.target.value })}
              />
            </div>
          </Card>
        ))}
        <p className="text-sm text-slate-600">{t.maps.terms}</p>
        <TextField
          label={t.policies.changeReason}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {change.data && !change.data.ok && <Alert>{describe(change.data.error)}</Alert>}
        {saved && (
          <p role="status" className="text-sm text-emerald-700">
            {t.maps.saved}
          </p>
        )}
        <div className="flex gap-3">
          <Button type="submit" disabled={!ready}>
            {t.common.save}
          </Button>
          {marketId && current.override !== null && (
            <Button
              type="button"
              variant="ghost"
              disabled={!ready}
              onClick={() => change.mutate(null)}
            >
              {t.maps.usePlatform}
            </Button>
          )}
        </div>
      </form>
      <Card title={t.maps.history}>
        {history.data?.ok && history.data.value.length === 0 && (
          <p className="text-sm text-slate-500">{t.maps.noHistory}</p>
        )}
        <ul className="space-y-1 text-sm" data-testid="maps-history">
          {history.data?.ok &&
            history.data.value.map((r) => (
              <li key={r.revision}>
                <bdi>#{r.revision}</bdi> · {new Date(r.createdAt).toLocaleString()} ·{' '}
                <bdi>{r.createdByName ?? '—'}</bdi> · {r.reason}
              </li>
            ))}
        </ul>
      </Card>
    </>
  );
}
