import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { type ReactNode, useState } from 'react';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useFormatTime } from '../../components/support';
import { AccountField, AccountName, CountryField } from '../../components/choices';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  placeRetentionHold,
  releaseRetentionHold,
  type RetentionHold,
  retentionDryRun,
  retentionHolds,
  retentionOverview,
  retentionRuns,
} from '../../server/retention.functions';

/**
 * Data Retention (T-OPS-006, D-023): effective periods, dry runs, recent runs and legal holds.
 * Periods are changed on the Policies page. Nothing here deletes data.
 */
export const Route = createFileRoute('/_authed/retention')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'retention.read')) throw redirect({ to: '/' });
  },
  component: RetentionPage,
});

const SCOPES = ['PLATFORM', 'COUNTRY', 'MARKET', 'USER'] as const;
type Scope = (typeof SCOPES)[number];

function RetentionPage() {
  const t = useT();
  const r = t.retention;
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const { profile } = Route.useRouteContext();
  const canManage = hasPermission(profile, 'retention.manage');
  const client = useQueryClient();
  const overviewFn = useServerFn(retentionOverview);
  const runsFn = useServerFn(retentionRuns);
  const holdsFn = useServerFn(retentionHolds);
  const dryRunFn = useServerFn(retentionDryRun);
  const overview = useQuery({ queryKey: ['retention', 'overview'], queryFn: () => overviewFn() });
  const runs = useQuery({ queryKey: ['retention', 'runs'], queryFn: () => runsFn() });
  const holds = useQuery({ queryKey: ['retention', 'holds'], queryFn: () => holdsFn() });
  const dryRun = useMutation({
    meta: { quiet: true },
    mutationFn: () => dryRunFn(),
    onSuccess: () => client.invalidateQueries({ queryKey: ['retention', 'runs'] }),
  });
  const failed = [overview.data, runs.data, holds.data, dryRun.data].find((d) => d && !d.ok);
  const periods = overview.data?.ok ? overview.data.value.periods : [];
  const marketCode = (id: string | null) =>
    periods.find((p) => p.marketId === id)?.marketCode ?? id;
  const when = useFormatTime();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="ws-title-lg">{r.title}</h1>
        <p className="mt-1 ws-body-sm text-text-muted">{r.intro}</p>
      </div>
      {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
      {overview.data?.ok && !overview.data.value.purgeAllowed && <Alert>{r.purgeDisabled}</Alert>}

      <Card title={r.periods}>
        <Table head={[r.category, r.appliesTo, r.days]}>
          {periods.map((p) => (
            <tr key={`${p.category}-${p.marketId}`}>
              <td className="py-1 pe-4">{r.categories[p.category]}</td>
              <td className="py-1 pe-4">{p.marketCode ?? r.scopes.PLATFORM}</td>
              <td className="py-1">{p.days}</td>
            </tr>
          ))}
        </Table>
        <Link to="/policies" className="link mt-2 inline-block ws-body-sm">
          {r.changePeriods}
        </Link>
      </Card>

      <Card title={r.runs}>
        <Button disabled={!hydrated || dryRun.isPending} onClick={() => dryRun.mutate()}>
          {r.dryRun}
        </Button>
        <Table head={[r.started, r.category, r.mode, r.status, r.eligible, r.held, r.deleted]}>
          {runs.data?.ok &&
            runs.data.value.map((run) => (
              <tr key={run.id} data-testid="retention-run">
                <td className="py-1 pe-4">{when(run.startedAt)}</td>
                <td className="py-1 pe-4">{r.categories[run.category]}</td>
                <td className="py-1 pe-4">{r.modes[run.mode]}</td>
                <td className="py-1 pe-4">{r.statuses[run.status]}</td>
                <td className="py-1 pe-4">{run.eligibleCount}</td>
                <td className="py-1 pe-4">{run.heldCount}</td>
                <td className="py-1">{run.deletedCount}</td>
              </tr>
            ))}
        </Table>
      </Card>

      <Card title={r.holds}>
        {canManage && (
          <PlaceHoldForm
            markets={periods.flatMap((p) =>
              p.marketId && p.marketCode ? [{ id: p.marketId, code: p.marketCode }] : [],
            )}
          />
        )}
        <ul className="divide-y divide-border">
          {holds.data?.ok &&
            holds.data.value.map((hold) => (
              <HoldRow
                key={hold.id}
                hold={hold}
                canManage={canManage}
                subject={
                  hold.userId ? (
                    <AccountName id={hold.userId} />
                  ) : (
                    (hold.countryCode ?? marketCode(hold.marketId))
                  )
                }
              />
            ))}
        </ul>
        {holds.data?.ok && holds.data.value.length === 0 && (
          <p className="ws-body-sm text-text-muted">{r.noHolds}</p>
        )}
      </Card>
    </div>
  );
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto mt-2">
      <table className="ws-table">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} className="pe-4 text-start font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function HoldRow({
  hold,
  subject,
  canManage,
}: {
  hold: RetentionHold;
  subject: ReactNode;
  canManage: boolean;
}) {
  const r = useT().retention;
  const describe = useDescribeError();
  const client = useQueryClient();
  const releaseFn = useServerFn(releaseRetentionHold);
  const [reason, setReason] = useState('');
  const release = useMutation({
    mutationFn: () => releaseFn({ data: { holdId: hold.id, reason } }),
    onSuccess: (result) => {
      if (result.ok) void client.invalidateQueries({ queryKey: ['retention', 'holds'] });
    },
  });
  return (
    <li className="space-y-1 py-2 ws-body-sm" data-testid="retention-hold">
      <p>
        <span className="font-medium">{r.scopes[hold.scope]}</span>
        {subject && <bdi className="ms-2">{subject}</bdi>}
        <span className="ms-2 text-text-muted">{hold.reason}</span>
        <span className="ms-2">{hold.releasedAt ? r.released : r.active}</span>
      </p>
      {canManage && !hold.releasedAt && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            release.mutate();
          }}
        >
          <TextField
            label={r.releaseReason}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button type="submit" disabled={reason.trim().length < 3 || release.isPending}>
            {r.release}
          </Button>
        </form>
      )}
      {release.data && !release.data.ok && <Alert>{describe(release.data.error)}</Alert>}
    </li>
  );
}

function PlaceHoldForm({ markets }: { markets: { id: string; code: string }[] }) {
  const r = useT().retention;
  const describe = useDescribeError();
  const client = useQueryClient();
  const placeFn = useServerFn(placeRetentionHold);
  const [scope, setScope] = useState<Scope>('USER');
  const [subject, setSubject] = useState('');
  const [reason, setReason] = useState('');
  const place = useMutation({
    mutationFn: () =>
      placeFn({
        data: {
          scope,
          reason,
          ...(scope === 'COUNTRY' ? { countryCode: subject } : {}),
          ...(scope === 'MARKET' ? { marketId: subject } : {}),
          ...(scope === 'USER' ? { userId: subject } : {}),
        },
      }),
    onSuccess: (result) => {
      if (!result.ok) return;
      setSubject('');
      setReason('');
      void client.invalidateQueries({ queryKey: ['retention', 'holds'] });
    },
  });
  const ready = reason.trim().length >= 3 && (scope === 'PLATFORM' || subject.trim() !== '');
  return (
    <form
      className="mb-3 flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        place.mutate();
      }}
    >
      <label className="ws-field">
        <span className="ws-field__label">{r.appliesTo}</span>
        <select
          className="ws-input"
          value={scope}
          onChange={(e) => {
            setScope(e.target.value as Scope);
            setSubject('');
          }}
        >
          {SCOPES.map((s) => (
            <option key={s} value={s}>
              {r.scopes[s]}
            </option>
          ))}
        </select>
      </label>
      {scope === 'MARKET' && (
        <label className="ws-field">
          <span className="ws-field__label">{r.scopes.MARKET}</span>
          <select className="ws-input" value={subject} onChange={(e) => setSubject(e.target.value)}>
            <option value="" />
            {markets.map((m) => (
              <option key={m.id} value={m.id}>
                {m.code}
              </option>
            ))}
          </select>
        </label>
      )}
      {scope === 'COUNTRY' && (
        <CountryField
          data-testid="hold-country"
          value={subject || undefined}
          onChange={(id) => setSubject(id ?? '')}
        />
      )}
      {scope === 'USER' && (
        <AccountField
          data-testid="hold-account"
          value={subject || undefined}
          onChange={(id) => setSubject(id ?? '')}
        />
      )}
      <TextField label={r.reason} value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button type="submit" disabled={!ready || place.isPending}>
        {r.place}
      </Button>
      {place.data && !place.data.ok && <Alert>{describe(place.data.error)}</Alert>}
    </form>
  );
}
