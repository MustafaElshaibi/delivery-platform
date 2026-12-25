import { Notice } from '../../components/ui';
import { useFormatTime } from '../../components/support';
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
  useMarketChoice,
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
  const chosen = Route.useSearch();
  const { marketId } = useMarketChoice(chosen.marketId);
  const search = { ...chosen, marketId };
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const list = useFinServer(search);
  const set = (patch: Partial<typeof search>) => void navigate({ search: { ...search, ...patch } });
  return (
    <div className="space-y-5">
      <Card title={t.finance.statements.title}>
        <div className="grid gap-3 sm:grid-cols-2">
          <MarketSelect value={search.marketId} onChange={(id) => set({ marketId: id })} />
          <label className="ws-field">
            <span className="ws-field__label">{t.finance.common.stream}</span>
            <select
              value={search.stream ?? ''}
              onChange={(e) =>
                set({ stream: (e.target.value || undefined) as (typeof STREAMS)[number] })
              }
              className="ws-input"
            >
              <option value="">{t.finance.common.allStreams}</option>
              {STREAMS.map((s) => (
                <option key={s} value={s}>
                  {t.finance.streamName[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="ws-field">
            <span className="ws-field__label">{t.finance.common.status}</span>
            <select
              value={search.status ?? ''}
              onChange={(e) =>
                set({ status: (e.target.value || undefined) as (typeof STATUSES)[number] })
              }
              className="ws-input"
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
        <p className="ws-body-sm text-text-muted">{t.finance.common.pickMarketFirst}</p>
      ) : (
        <>
          <Card>
            <div className="overflow-x-auto">
              <table className="ws-table" data-testid="statements-table">
                <thead>
                  <tr>
                    <th>{t.finance.common.party}</th>
                    <th>{t.finance.common.stream}</th>
                    <th>{t.finance.statements.period}</th>
                    <th>{t.finance.common.status}</th>
                    <th className="ws-end">{t.finance.statements.net}</th>
                    <th className="ws-end">{t.finance.statements.paid}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.items.map((s) => (
                    <tr key={s.id} data-testid={`statement-${s.id}`}>
                      <td>
                        <PartyRef id={s.partyId} name={s.partyName} />
                      </td>
                      <td>{t.finance.streamName[s.stream] ?? s.stream}</td>
                      <td>
                        <Period start={s.periodStart} end={s.periodEnd} />
                      </td>
                      <td>
                        <Link
                          to="/finance/statements/$statementId"
                          params={{ statementId: s.id }}
                          className="link"
                        >
                          <StatusBadge
                            status={s.status}
                            label={t.finance.statementStatus[s.status] ?? s.status}
                          />
                        </Link>
                      </td>
                      <td className="ws-end whitespace-nowrap">
                        <Position net={s.netMinor} currency={s.currency} exponent={s.exponent} />
                      </td>
                      <td className="ws-end whitespace-nowrap">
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
    <div className="ws-body-sm">
      <label htmlFor="fin-party" className="ws-field__label">
        {t.finance.common.partyId}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id="fin-party"
          value={text}
          dir="ltr"
          onChange={(e) => setText(e.target.value)}
          className="ws-input"
        />
        <Button
          variant="ghost"
          onClick={() => onApply(text.trim() === '' ? undefined : valid ? text.trim() : value)}
        >
          {t.finance.common.apply}
        </Button>
      </div>
      <p className="mt-1 ws-caption text-text-muted">{t.finance.common.partyHint}</p>
    </div>
  );
}

function RunsPanel({ marketId, canPrepare }: { marketId: string; canPrepare: boolean }) {
  const formatTime = useFormatTime();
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
          <label className="ws-field">
            <span className="ws-field__label">{t.finance.common.stream}</span>
            <select
              value={stream}
              onChange={(e) => setStream(e.target.value as (typeof STREAMS)[number])}
              className="ws-input"
            >
              {STREAMS.map((s) => (
                <option key={s} value={s}>
                  {t.finance.streamName[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="ws-field">
            <span className="ws-field__label">{t.finance.statements.runCutoffLabel}</span>
            <input
              type="datetime-local"
              value={cutoff}
              onChange={(e) => setCutoff(e.target.value)}
              className="ws-input"
            />
            <span className="ws-caption text-text-muted">{t.finance.statements.runCutoffHint}</span>
          </label>
          <div className="flex items-end">
            <Button type="submit" disabled={act.pending || !cutoff} data-testid="act-run.create">
              {t.finance.actions['run.create']}
            </Button>
          </div>
          <div className="sm:col-span-3">
            {act.error && <Alert>{act.error}</Alert>}
            {done && !act.error && <Notice>{t.finance.statements.runDone}</Notice>}
          </div>
        </form>
      )}
      <div className="overflow-x-auto">
        <table className="ws-table">
          <thead>
            <tr>
              <th>{t.finance.statements.runCutoff}</th>
              <th>{t.finance.common.stream}</th>
              <th>{t.finance.statements.runTrigger}</th>
              <th>{t.finance.common.status}</th>
              <th className="ws-end">{t.finance.statements.runCount}</th>
              <th className="ws-end">{t.finance.statements.runSkipped}</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((r) => (
              <tr key={r.id}>
                <td>
                  <bdi>{formatTime(r.cutoffAt)}</bdi>
                </td>
                <td>{t.finance.streamName[r.stream] ?? r.stream}</td>
                <td>{r.trigger}</td>
                <td>{r.status}</td>
                <td className="ws-end whitespace-nowrap">{r.statementCount}</td>
                <td className="ws-end whitespace-nowrap">{r.skippedPartyIds.length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ListState list={list} empty={t.finance.statements.noRuns} />
    </Card>
  );
}
