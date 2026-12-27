import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { DesignPicker } from '../../components/design-picker';
import { Alert, Button, Card, Loading, Notice, TextField } from '../../components/ui';
import { useFormatTime } from '../../components/support';
import { useDescribeError, useT } from '../../i18n/i18n';
import {
  BOUND_FIELDS,
  CAPABILITIES,
  type Capability,
  type Row,
  toRows,
  toValue,
} from '../../lib/map-form';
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
 * one market or one city. The API validates every value and audits the change.
 */
export const Route = createFileRoute('/_authed/maps')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'maps.manage')) throw redirect({ to: '/' });
  },
  component: MapsPage,
});

const KEY = 'maps.providers';
function MapsPage() {
  const t = useT();
  const describe = useDescribeError();
  const subjectsFn = useServerFn(policySubjects);
  const markets = useQuery({
    queryKey: ['admin-policy-subjects', 'MARKET'],
    queryFn: () => subjectsFn({ data: { scope: 'MARKET' } }),
  });
  const cities = useQuery({
    queryKey: ['admin-policy-subjects', 'CITY'],
    queryFn: () => subjectsFn({ data: { scope: 'CITY' } }),
  });
  const failed = [markets.data, cities.data].find((d) => d && !d.ok);
  /** Empty: the platform; else the scope and the id of a market or city. */
  const [owner, setOwner] = useState('');
  const [scope, subjectId = ''] = owner.split(' ');
  return (
    <div className="space-y-6">
      <div>
        <h1 className="ws-title-lg">{t.maps.title}</h1>
        <p className="mt-1 ws-body-sm text-text-muted">{t.maps.intro}</p>
      </div>
      <label className="block max-w-md ws-body-sm">
        <span className="ws-field__label">{t.maps.appliesTo}</span>
        <select className="ws-input" value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">{t.maps.platform}</option>
          {(
            [
              ['MARKET', t.maps.markets, markets.data],
              ['CITY', t.maps.cities, cities.data],
            ] as const
          ).map(
            ([kind, label, list]) =>
              list?.ok && (
                <optgroup key={kind} label={label}>
                  {(list.value as { id: string; label: string }[]).map((o) => (
                    <option key={o.id} value={`${kind} ${o.id}`}>
                      {o.label}
                    </option>
                  ))}
                </optgroup>
              ),
          )}
        </select>
      </label>
      <p className="ws-body-sm text-text-muted">{t.maps.whoWins}</p>
      {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
      <MapsForm key={owner} scope={scope === 'CITY' ? 'CITY' : 'MARKET'} subjectId={subjectId} />
    </div>
  );
}

/** Without a subject: the platform's own settings. */
function MapsForm({ scope, subjectId }: { scope: 'MARKET' | 'CITY'; subjectId: string }) {
  const formatTime = useFormatTime();
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const viewFn = useServerFn(policyView);
  const historyFn = useServerFn(policyHistory);
  const changeFn = useServerFn(changePolicy);
  const providersFn = useServerFn(mapProviders);
  const target = subjectId
    ? { key: KEY, scope, subjectId }
    : { key: KEY, scope: 'PLATFORM' as const };
  const queryKey = ['admin-policy', KEY, subjectId || 'PLATFORM'];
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
    return <Loading>{t.common.loading}</Loading>;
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
        {subjectId && current.override === null && (
          <p className="ws-body-sm text-text-muted">{t.maps.inherits[scope]}</p>
        )}
        {CAPABILITIES.map((c) => (
          <Card key={c} title={t.maps.capabilities[c]}>
            <div className="grid gap-3 md:grid-cols-2" data-testid={`map-${c}`}>
              <label className="ws-field">
                <span className="ws-field__label">{t.maps.provider}</span>
                <select
                  className="ws-input"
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
              <label className="ws-choice self-end">
                <input
                  type="checkbox"
                  checked={rows[c].enabled}
                  onChange={(e) => set(c, { enabled: e.target.checked })}
                />
                {t.maps.enabled}
              </label>
              {c === 'tiles' && (
                <>
                  <DesignPicker row={rows[c]} onChange={(design) => set(c, { design })} />
                  <TextField
                    label={t.maps.urlTemplate}
                    dir="ltr"
                    value={rows[c].urlTemplate}
                    onChange={(e) => set(c, { urlTemplate: e.target.value })}
                  />
                  <TextField
                    label={t.maps.vectorStyleUrl}
                    dir="ltr"
                    value={rows[c].vectorStyleUrl}
                    onChange={(e) => set(c, { vectorStyleUrl: e.target.value })}
                  />
                </>
              )}
              <TextField
                label={t.maps.attribution}
                value={rows[c].attribution}
                onChange={(e) => set(c, { attribution: e.target.value })}
              />
              {c === 'tiles' && (
                <>
                  <TextField
                    label={t.maps.minZoom}
                    dir="ltr"
                    inputMode="numeric"
                    value={rows[c].minZoom}
                    onChange={(e) => set(c, { minZoom: e.target.value })}
                  />
                  <TextField
                    label={t.maps.maxZoom}
                    dir="ltr"
                    inputMode="numeric"
                    value={rows[c].maxZoom}
                    onChange={(e) => set(c, { maxZoom: e.target.value })}
                  />
                  <fieldset className="grid gap-3 md:col-span-2 md:grid-cols-4">
                    <legend className="mb-1 ws-body-sm text-text-muted">{t.maps.bounds}</legend>
                    {BOUND_FIELDS.map((side) => (
                      <TextField
                        key={side}
                        label={t.maps[side]}
                        dir="ltr"
                        inputMode="decimal"
                        value={rows[c][side]}
                        onChange={(e) => set(c, { [side]: e.target.value })}
                      />
                    ))}
                  </fieldset>
                </>
              )}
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
        <p className="ws-body-sm text-text-muted">{t.maps.terms}</p>
        <TextField
          label={t.policies.changeReason}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {change.data && !change.data.ok && <Alert>{describe(change.data.error)}</Alert>}
        {saved && <Notice>{t.maps.saved}</Notice>}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={!ready}>
            {t.common.save}
          </Button>
          {subjectId && current.override !== null && (
            <Button
              type="button"
              variant="ghost"
              disabled={!ready}
              onClick={() => change.mutate(null)}
            >
              {t.maps.useInherited}
            </Button>
          )}
        </div>
      </form>
      <Card title={t.maps.history}>
        {history.data?.ok && history.data.value.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.maps.noHistory}</p>
        )}
        <ul className="space-y-1 ws-body-sm" data-testid="maps-history">
          {history.data?.ok &&
            history.data.value.map((r) => (
              <li key={r.revision}>
                <bdi>#{r.revision}</bdi> · {formatTime(r.createdAt)} ·{' '}
                <bdi>{r.createdByName ?? '—'}</bdi> · {r.reason}
              </li>
            ))}
        </ul>
      </Card>
    </>
  );
}
