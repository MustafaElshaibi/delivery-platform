import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../../lib/zod';
import {
  Alert,
  Button,
  Card,
  PartyRef,
  ListState,
  MarketSelect,
  Money,
  Period,
  Position,
  StatusBadge,
  useFinanceAct,
  useFinList,
} from '../../components/finance';
import { useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { finRuns, finStatements } from '../../server/finance.functions';

const STREAMS = ['MERCHANT', 'COURIER_EARNINGS'] as const;
const STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'PAYOUT_PROCESSING',
  'PARTIALLY_PAID',
  'PAYOUT_FAILED',
  'PAYOUT_UNKNOWN',
  'PAID',
  'CARRIED_FORWARD',
  'VOIDED',
] as const;

export const Route = createFileRoute('/_authed/finance/statements/')({
  validateSearch: z.object({
    marketId: z.uuid().optional(),
    stream: z.enum(STREAMS).optional(),
    status: z.enum(STATUSES).optional(),
    partyId: z.uuid().optional(),
  }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'settlements.read')) throw redirect({ to: '/' });
  },
  component: StatementsPage,
});

function StatementsPage() {
  const t = useT();
  const search = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const list = useFinServer(search);
  const set = (patch: Partial<typeof search>) => void navigate({ search: { ...search, ...patch } });
  return (
    <div className="space-y-5">
      <Card title={t.finance.statements.title}>
        <div className="grid gap-3 sm:grid-cols-2">
          <MarketSelect value={search.marketId} onChange={(id) => set({ marketId: id })} />
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t.finance.common.stream}</span>
            <select
              value={search.stream ?? ''}
              onChange={(e) =>
                set({ stream: (e.target.value || undefined) as (typeof STREAMS)[number] })
              }
              className="w-full rounded-md border border-slate-300 px-3 py-2"
            >
              <option value="">{t.finance.common.allStreams}</option>
              {STREAMS.map((s) => (
                <option key={s} value={s}>
                  {t.finance.streamName[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t.finance.common.status}</span>
            <select
              value={search.status ?? ''}
              onChange={(e) =>
                set({ status: (e.target.value || undefined) as (typeof STATUSES)[number] })
              }
              className="w-full rounded-md border border-slate-300 px-3 py-2"
            >
              <option value="">{t.finance.common.allStatuses}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t.finance.statementStatus[s]}
                </option>
              ))}
            </select>
          </label>
          <PartyFilter value={search.partyId} onApply={(id) => set({ partyId: id })} />
        </div>
      </Card>
      {!search.marketId ? (
        <p className="text-sm text-slate-500">{t.finance.common.pickMarketFirst}</p>
      ) : (
        <>
          <Card>
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="statements-table">
                <thead className="text-slate-500">
                  <tr>
                    <th className="py-2 text-start font-medium">{t.finance.common.party}</th>
                    <th className="py-2 text-start font-medium">{t.finance.common.stream}</th>
                    <th className="py-2 text-start font-medium">{t.finance.statements.period}</th>
                    <th className="py-2 text-start font-medium">{t.finance.common.status}</th>
                    <th className="py-2 text-end font-medium">{t.finance.statements.net}</th>
                    <th className="py-2 text-end font-medium">{t.finance.statements.paid}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {list.items.map((s) => (
                    <tr key={s.id} data-testid={`statement-${s.id}`}>
                      <td className="py-2">
                        <PartyRef id={s.partyId} name={s.partyName} />
                      </td>
                      <td className="py-2">{t.finance.streamName[s.stream] ?? s.stream}</td>
                      <td className="py-2">
                        <Period start={s.periodStart} end={s.periodEnd} />
                      </td>
                      <td className="py-2">
                        <Link
                          to="/finance/statements/$statementId"
                          params={{ statementId: s.id }}
                          className="underline"
                        >
                          <StatusBadge
                            status={s.status}
                            label={t.finance.statementStatus[s.status] ?? s.status}
                          />
                        </Link>
                      </td>
                      <td className="py-2 text-end">
                        <Position net={s.netMinor} currency={s.currency} exponent={s.exponent} />
                      </td>
                      <td className="py-2 text-end">
                        <Money minor={s.paidMinor} currency={s.currency} exponent={s.exponent} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ListState list={list} empty={t.finance.statements.empty} />
          </Card>
          <RunsPanel
            marketId={search.marketId}
            canPrepare={hasPermission(profile, 'settlements.prepare')}
          />
        </>
      )}
    </div>
  );
}

function useFinServer(search: {
  marketId?: string;
  stream?: (typeof STREAMS)[number];
  status?: (typeof STATUSES)[number];
  partyId?: string;
}) {
  const fetchFn = useServerFn(finStatements);
  return useFinList(
    ['statements', search],
    (cursor) =>
      fetchFn({
        data: {
          marketId: search.marketId as string,
          ...(search.stream ? { stream: search.stream } : {}),
          ...(search.status ? { status: search.status } : {}),
          ...(search.partyId ? { partyId: search.partyId } : {}),
          ...(cursor ? { cursor } : {}),
        },
      }),
    Boolean(search.marketId),
  );
}

function PartyFilter({
  value,
  onApply,
}: {
  value: string | undefined;
  onApply: (id: string | undefined) => void;
}) {
  const t = useT();
  const [text, setText] = useState(value ?? '');
  const valid = /^[0-9a-f-]{36}$/i.test(text.trim());
  return (
    <div className="text-sm">
      <label htmlFor="fin-party" className="mb-1 block font-medium">
        {t.finance.common.partyId}
      </label>
      <div className="flex gap-2">
        <input
          id="fin-party"
          value={text}
          dir="ltr"
          onChange={(e) => setText(e.target.value)}
          className="w-full rounded-md border border-slate-300 px-3 py-2"
        />
        <Button
          variant="ghost"
          onClick={() => onApply(text.trim() === '' ? undefined : valid ? text.trim() : value)}
        >
          {t.finance.common.apply}
        </Button>
      </div>
      <p className="mt-1 text-xs text-slate-500">{t.finance.common.partyHint}</p>
    </div>
  );
}

function RunsPanel({ marketId, canPrepare }: { marketId: string; canPrepare: boolean }) {
  const t = useT();
  const fetchRuns = useServerFn(finRuns);
  const list = useFinList(['runs', marketId], (_cursor) => fetchRuns({ data: { marketId } }));
  const [stream, setStream] = useState<(typeof STREAMS)[number]>('MERCHANT');
  const [cutoff, setCutoff] = useState('');
  const [done, setDone] = useState(false);
  const act = useFinanceAct(() => setDone(true));
  return (
    <Card title={t.finance.statements.runs}>
      {canPrepare && (
        <form
          className="mb-4 grid gap-3 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            setDone(false);
            if (!cutoff) return;
            act.run('run.create', undefined, {
              marketId,
              stream,
              cutoffAt: new Date(cutoff).toISOString(),
            });
          }}
        >
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t.finance.common.stream}</span>
            <select
              value={stream}
              onChange={(e) => setStream(e.target.value as (typeof STREAMS)[number])}
              className="w-full rounded-md border border-slate-300 px-3 py-2"
            >
              {STREAMS.map((s) => (
                <option key={s} value={s}>
                  {t.finance.streamName[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t.finance.statements.runCutoffLabel}</span>
            <input
              type="datetime-local"
              value={cutoff}
              onChange={(e) => setCutoff(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2"
            />
            <span className="text-xs text-slate-500">{t.finance.statements.runCutoffHint}</span>
          </label>
          <div className="flex items-end">
            <Button type="submit" disabled={act.pending || !cutoff} data-testid="act-run.create">
              {t.finance.actions['run.create']}
            </Button>
          </div>
          <div className="sm:col-span-3">
            {act.error && <Alert>{act.error}</Alert>}
            {done && !act.error && (
              <p role="status" className="text-sm text-emerald-700">
                {t.finance.statements.runDone}
              </p>
            )}
          </div>
        </form>
      )}
      <table className="w-full text-sm">
        <thead className="text-slate-500">
          <tr>
            <th className="py-2 text-start font-medium">{t.finance.statements.runCutoff}</th>
            <th className="py-2 text-start font-medium">{t.finance.common.stream}</th>
            <th className="py-2 text-start font-medium">{t.finance.statements.runTrigger}</th>
            <th className="py-2 text-start font-medium">{t.finance.common.status}</th>
            <th className="py-2 text-end font-medium">{t.finance.statements.runCount}</th>
            <th className="py-2 text-end font-medium">{t.finance.statements.runSkipped}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {list.items.map((r) => (
            <tr key={r.id}>
              <td className="py-2">
                <bdi dir="ltr">{new Date(r.cutoffAt).toLocaleString()}</bdi>
              </td>
              <td className="py-2">{t.finance.streamName[r.stream] ?? r.stream}</td>
              <td className="py-2">{r.trigger}</td>
              <td className="py-2">{r.status}</td>
              <td className="py-2 text-end">{r.statementCount}</td>
              <td className="py-2 text-end">{r.skippedPartyIds.length}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ListState list={list} empty={t.finance.statements.noRuns} />
    </Card>
  );
}
