import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  ActionButton,
  Alert,
  Button,
  Card,
  Field,
  FIN,
  PartyRef,
  Money,
  Period,
  Position,
  StatusBadge,
  TextField,
  useFinanceAct,
} from '../../components/finance';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { payableLeft, receivableLeft, statementActions } from '../../lib/finance';
import { formatMinor, toMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import {
  finCollections,
  finDestinations,
  finPayouts,
  finStatement,
  finStatementLines,
  type Payout,
  type Statement,
} from '../../server/finance.functions';

export const Route = createFileRoute('/_authed/finance/statements/$statementId')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'settlements.read')) throw redirect({ to: '/' });
  },
  component: StatementDetail,
});

function StatementDetail() {
  const t = useT();
  const [notice, setNotice] = useState('');
  const describe = useDescribeError();
  const { statementId } = Route.useParams();
  const { profile } = Route.useRouteContext();
  const fetchOne = useServerFn(finStatement);
  const query = useQuery({
    queryKey: [FIN, 'statement', statementId],
    queryFn: () => fetchOne({ data: { statementId } }),
    staleTime: 0,
  });
  if (query.isPending) return <p className="text-sm text-slate-500">{t.finance.common.loading}</p>;
  if (!query.data?.ok) {
    return (
      <div className="space-y-3">
        <Alert>{query.data ? describe(query.data.error) : t.finance.common.notFound}</Alert>
        <Link to="/finance/statements" className="underline">
          {t.finance.common.back}
        </Link>
      </div>
    );
  }
  const s = query.data.value;
  const left = payableLeft(s);
  const recLeft = receivableLeft(s);
  const actions = statementActions(s.status, {
    payableLeft: left > 0n,
    receivableLeft: recLeft > 0n,
  }).filter((a) => hasPermission(profile, a.permission));
  const target = {
    id: s.id,
    version: s.version,
    contentHash: s.contentHash,
    firstActorId: s.submittedBy,
  };
  const money = (minor: string) => (
    <Money minor={minor} currency={s.currency} exponent={s.exponent} />
  );
  return (
    <div className="space-y-5">
      <Link to="/finance/statements" className="text-sm underline">
        {t.finance.common.back}
      </Link>
      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-semibold">{t.finance.streamName[s.stream] ?? s.stream}</h2>
          <StatusBadge status={s.status} label={t.finance.statementStatus[s.status] ?? s.status} />
          <span className="text-sm">
            <Period start={s.periodStart} end={s.periodEnd} />
          </span>
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Field label={t.finance.common.party}>
            <PartyRef id={s.partyId} name={s.partyName} />
          </Field>
          <Field label={t.finance.statements.net}>
            <span data-testid="statement-net">
              <Position net={s.netMinor} currency={s.currency} exponent={s.exponent} />
            </span>
          </Field>
          <Field label={t.finance.statements.broughtForward}>{money(s.broughtForwardMinor)}</Field>
          <Field label={t.finance.statements.periodNet}>{money(s.periodNetMinor)}</Field>
          <Field label={t.finance.statements.payable}>{money(s.payableMinor)}</Field>
          <Field label={t.finance.statements.receivable}>{money(s.receivableMinor)}</Field>
          <Field label={t.finance.statements.reserved}>
            <span data-testid="statement-reserved">{money(s.reservedMinor)}</span>
          </Field>
          <Field label={t.finance.statements.paid}>
            <span data-testid="statement-paid">{money(s.paidMinor)}</span>
          </Field>
          <Field label={t.finance.statements.collected}>{money(s.collectedMinor)}</Field>
          <Field label={t.finance.statements.outstanding}>
            <span data-testid="statement-outstanding">{money(left.toString())}</span>
          </Field>
          <Field label={t.finance.common.version}>{s.version}</Field>
          <Field label={t.finance.common.hash}>
            <bdi dir="ltr" className="font-mono text-xs">
              {s.contentHash.slice(0, 12)}
            </bdi>
          </Field>
          <Field label={t.finance.statements.submittedBy}>
            <bdi dir="ltr" className="font-mono text-xs">
              {s.submittedBy
                ? s.submittedBy === profile.id
                  ? t.finance.common.you
                  : s.submittedBy.slice(0, 8)
                : '—'}
            </bdi>
          </Field>
          <Field label={t.finance.statements.approvedBy}>
            <bdi dir="ltr" className="font-mono text-xs">
              {s.approvedBy
                ? s.approvedBy === profile.id
                  ? t.finance.common.you
                  : s.approvedBy.slice(0, 8)
                : '—'}
            </bdi>
          </Field>
        </dl>
        {s.returnedReason && (
          <p className="mt-3 text-sm text-amber-700">
            {t.finance.statements.returnedReason}: {s.returnedReason}
          </p>
        )}
        {s.voidReason && (
          <p className="mt-3 text-sm text-red-700">
            {t.finance.statements.voidReason}: {s.voidReason}
          </p>
        )}
      </Card>
      {notice && (
        <p role="status" className="text-sm text-emerald-700" data-testid="payout-prepared">
          {notice}
        </p>
      )}
      <Card title={t.finance.statements.actions}>
        {actions.length === 0 ? (
          <p className="text-sm text-slate-500">{t.finance.statements.noActions}</p>
        ) : (
          <div className="flex flex-wrap items-start gap-3">
            {actions.map((a) =>
              a.action === 'payout.prepare' ? (
                <PrepareButton
                  key={a.action}
                  statement={s}
                  left={left}
                  onDone={() => setNotice(t.finance.payouts.prepared)}
                />
              ) : a.action === 'collection.record' ? (
                <CollectionButton
                  key={a.action}
                  statement={s}
                  left={recLeft}
                  onDone={() => setNotice(t.finance.collections.recorded)}
                />
              ) : (
                <ActionButton key={a.action} spec={a} target={target} viewerId={profile.id} />
              ),
            )}
          </div>
        )}
      </Card>
      <Related statement={s} viewerId={profile.id} />
      <Lines statement={s} />
    </div>
  );
}

function Related({ statement, viewerId }: { statement: Statement; viewerId: string }) {
  const t = useT();
  const fetchPayouts = useServerFn(finPayouts);
  const fetchCollections = useServerFn(finCollections);
  const payouts = useQuery({
    queryKey: [FIN, 'statement-payouts', statement.id],
    queryFn: async () => {
      // The API filters by statement; pages are followed until there are no more.
      const items: Payout[] = [];
      let cursor: string | undefined;
      // 100 pages of 50 is far above any real statement; the cap only stops a runaway loop
      // (a cursor that never ends), it is not a limit users should meet.
      for (let page = 0; page < 100; page += 1) {
        const r = await fetchPayouts({ data: { statementId: statement.id, cursor } });
        if (!r.ok) return r;
        items.push(...r.value.items);
        if (!r.value.nextCursor) break;
        cursor = r.value.nextCursor;
      }
      return { ok: true as const, value: { items } };
    },
    staleTime: 0,
  });
  const collections = useQuery({
    queryKey: [FIN, 'statement-collections', statement.id],
    queryFn: () => fetchCollections({ data: { statementId: statement.id } }),
    staleTime: 0,
  });
  const mine = payouts.data?.ok ? payouts.data.value.items : [];
  const recs = collections.data?.ok ? collections.data.value.items : [];
  void viewerId;
  return (
    <Card title={t.finance.statements.payoutsOfStatement}>
      {mine.length === 0 && recs.length === 0 ? (
        <p className="text-sm text-slate-500">{t.finance.statements.none}</p>
      ) : (
        <ul className="space-y-2 text-sm" data-testid="statement-related">
          {mine.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3">
              <Link
                to="/finance/payouts/$payoutId"
                params={{ payoutId: p.id }}
                className="underline"
              >
                {t.finance.method[p.method] ?? p.method}
              </Link>
              <StatusBadge status={p.status} label={t.finance.payoutStatus[p.status] ?? p.status} />
              <Money
                minor={
                  p.allocations.find((a) => a.statementId === statement.id)?.amountMinor ??
                  p.amountMinor
                }
                currency={p.currency}
                exponent={statement.exponent}
              />
            </li>
          ))}
          {recs.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3">
              <span>{t.finance.tabs.collections}</span>
              <StatusBadge
                status={c.status}
                label={t.finance.collectionStatus[c.status] ?? c.status}
              />
              <Money
                minor={c.amountMinor}
                currency={statement.currency}
                exponent={statement.exponent}
              />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Lines({ statement }: { statement: Statement }) {
  const t = useT();
  const locale = useLocale();
  const fetchLines = useServerFn(finStatementLines);
  const describe = useDescribeError();
  const q = useInfiniteQuery({
    queryKey: [FIN, 'lines', statement.id, statement.version],
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const r = await fetchLines({ data: { statementId: statement.id, afterLine: pageParam } });
      if (!r.ok) throw new Error(describe(r.error));
      return r.value;
    },
    getNextPageParam: (last) => last.nextAfterLine ?? undefined,
    retry: false,
  });
  const lines = (q.data?.pages ?? []).flatMap((p) => p.lines);
  return (
    <Card title={t.finance.statements.lines}>
      <p className="mb-3">
        <a
          className="text-sm underline"
          href={`/api/settlement-lines/csv?statementId=${statement.id}`}
          data-testid="lines-csv"
        >
          {t.finance.statements.csv}
        </a>
      </p>
      {q.error && <Alert>{q.error.message}</Alert>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm" data-testid="lines-table">
          <thead className="text-slate-500">
            <tr>
              <th className="py-2 text-start font-medium">{t.finance.statements.lineNo}</th>
              <th className="py-2 text-start font-medium">{t.finance.statements.time}</th>
              <th className="py-2 text-start font-medium">{t.finance.statements.kind}</th>
              <th className="py-2 text-start font-medium">{t.finance.statements.account}</th>
              <th className="py-2 text-end font-medium">{t.finance.statements.effect}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l) => (
              <tr key={l.lineNo}>
                <td className="py-2">{l.lineNo}</td>
                <td className="py-2">
                  <bdi dir="ltr">
                    {new Date(l.occurredAt ?? 0).toLocaleString(locale === 'ar' ? 'ar' : 'en-GB')}
                  </bdi>
                  {l.postedBeforePeriod && (
                    <span className="ms-2 text-xs text-amber-700">
                      {t.finance.statements.postedBefore}
                    </span>
                  )}
                </td>
                <td className="py-2">
                  {t.finance.lineType[l.lineType] ?? l.lineType} · {l.kind}
                </td>
                <td className="py-2">
                  <bdi dir="ltr">{l.accountCode}</bdi> {l.side}
                </td>
                <td className="py-2 text-end">
                  <bdi dir="ltr">
                    {formatMinor(l.effectMinor, statement.exponent)} {statement.currency}
                  </bdi>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {q.hasNextPage && (
        <Button
          variant="ghost"
          onClick={() => void q.fetchNextPage()}
          disabled={q.isFetchingNextPage}
        >
          {t.finance.statements.moreLines}
        </Button>
      )}
    </Card>
  );
}

const METHODS = ['BANK_TRANSFER', 'CASH', 'PROVIDER'] as const;

function PrepareButton({
  statement,
  left,
  onDone,
}: {
  statement: Statement;
  left: bigint;
  onDone: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<(typeof METHODS)[number]>('BANK_TRANSFER');
  const [destinationId, setDestinationId] = useState('');
  const [amount, setAmount] = useState(
    formatMinor(left.toString(), statement.exponent).replace(/,/g, ''),
  );
  const [localError, setLocalError] = useState('');

  const fetchDestinations = useServerFn(finDestinations);
  const destinations = useQuery({
    queryKey: [FIN, 'destinations-for', statement.marketId, statement.partyId],
    queryFn: () =>
      fetchDestinations({ data: { marketId: statement.marketId, partyId: statement.partyId } }),
    enabled: open,
    staleTime: 0,
  });
  const usable = destinations.data?.ok
    ? destinations.data.value.items.filter((d) => d.status === 'VERIFIED' && d.method === method)
    : [];
  const act = useFinanceAct(() => {
    onDone();
    setOpen(false);
  });
  if (!open) {
    return (
      <Button data-testid="act-payout.prepare" onClick={() => setOpen(true)}>
        {t.finance.actions['payout.prepare']}
      </Button>
    );
  }
  const submit = () => {
    setLocalError('');
    const minor = toMinor(amount, statement.exponent);
    if (!minor || minor === '0') return setLocalError(t.finance.payouts.amountInvalid);
    if (BigInt(minor) > left) return setLocalError(t.finance.payouts.amountOverMax);
    if (!destinationId) return setLocalError(t.finance.payouts.noDestination);
    act.run('payout.prepare', undefined, {
      partyType: statement.partyType,
      partyId: statement.partyId,
      marketId: statement.marketId,
      method,
      destinationId,
      allocations: [{ statementId: statement.id, amountMinor: minor }],
    });
  };
  return (
    <form
      className="w-full max-w-md space-y-3 rounded-md border border-slate-200 p-3"
      data-testid="form-payout.prepare"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="text-sm font-medium">{t.finance.payouts.prepareTitle}</p>
      <label className="block text-sm">
        <span className="mb-1 block font-medium">{t.finance.payouts.methodLabel}</span>
        <select
          value={method}
          onChange={(e) => {
            setMethod(e.target.value as (typeof METHODS)[number]);
            setDestinationId('');
          }}
          className="w-full rounded-md border border-slate-300 px-3 py-2"
        >
          {METHODS.map((m) => (
            <option key={m} value={m}>
              {t.finance.method[m]}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        <span className="mb-1 block font-medium">{t.finance.payouts.destinationLabel}</span>
        <select
          value={destinationId}
          onChange={(e) => setDestinationId(e.target.value)}
          className="w-full rounded-md border border-slate-300 px-3 py-2"
          data-testid="prepare-destination"
        >
          <option value="" />
          {usable.map((d) => (
            <option key={d.id} value={d.id}>
              {d.maskedDetails} (v{d.version})
            </option>
          ))}
        </select>
        {destinations.data?.ok && usable.length === 0 && (
          <span className="mt-1 block text-xs text-amber-700">
            {t.finance.payouts.noDestination}
          </span>
        )}
      </label>
      <TextField
        label={t.finance.payouts.amountLabel}
        inputMode="decimal"
        dir="ltr"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        data-testid="prepare-amount"
      />
      <p className="text-xs text-slate-500">
        {t.finance.payouts.amountHint(
          `${formatMinor(left.toString(), statement.exponent)} ${statement.currency}`,
        )}
      </p>
      {(localError || act.error) && <Alert>{localError || act.error}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" disabled={act.pending} data-testid="submit-payout.prepare">
          {t.finance.common.send}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          {t.finance.common.cancel}
        </Button>
      </div>
    </form>
  );
}

function CollectionButton({
  statement,
  left,
  onDone,
}: {
  statement: Statement;
  left: bigint;
  onDone: () => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(
    formatMinor(left.toString(), statement.exponent).replace(/,/g, ''),
  );
  const [channel, setChannel] = useState('');
  const [reference, setReference] = useState('');
  const [localError, setLocalError] = useState('');

  const act = useFinanceAct(() => {
    onDone();
    setOpen(false);
  });
  if (!open) {
    return (
      <Button data-testid="act-collection.record" onClick={() => setOpen(true)}>
        {t.finance.actions['collection.record']}
      </Button>
    );
  }
  return (
    <form
      className="w-full max-w-md space-y-3 rounded-md border border-slate-200 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        setLocalError('');
        const minor = toMinor(amount, statement.exponent);
        if (!minor || minor === '0') return setLocalError(t.finance.payouts.amountInvalid);
        if (BigInt(minor) > left) return setLocalError(t.finance.payouts.amountOverMax);
        if (channel.trim().length < 2 || reference.trim().length < 2) {
          return setLocalError(t.finance.collections.externalReference);
        }
        act.run('collection.record', undefined, {
          statementId: statement.id,
          amountMinor: minor,
          channel: channel.trim(),
          externalReference: reference.trim(),
        });
      }}
    >
      <p className="text-sm font-medium">{t.finance.collections.recordTitle}</p>
      <TextField
        label={t.finance.payouts.amountLabel}
        inputMode="decimal"
        dir="ltr"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
      <TextField
        label={t.finance.collections.channel}
        placeholder={t.finance.collections.channelHint}
        value={channel}
        onChange={(e) => setChannel(e.target.value)}
      />
      <TextField
        label={t.finance.collections.externalReference}
        value={reference}
        onChange={(e) => setReference(e.target.value)}
      />
      {(localError || act.error) && <Alert>{localError || act.error}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" disabled={act.pending} data-testid="submit-collection.record">
          {t.finance.common.send}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          {t.finance.common.cancel}
        </Button>
      </div>
    </form>
  );
}
