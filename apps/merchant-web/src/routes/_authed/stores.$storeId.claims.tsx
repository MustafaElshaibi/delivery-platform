import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Badge, Button, Card, Empty, Loading, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { said, SaidError } from '../../lib/outcome';
import { useBranch } from '../../lib/branch';
import { formatMoney } from '../../lib/money';
import { orderRef } from '../../lib/order-ref';
import { useHydrated } from '../../lib/use-hydrated';
import {
  answerClaim,
  claimPhoto,
  listClaims,
  offerReplacement,
  type StoreClaim,
  withdrawReplacement,
} from '../../server/claims.functions';
import type { Result } from '../../server/call';

/** Items customers reported as wrong or missing; the store answers and may send the item. */
export const Route = createFileRoute('/_authed/stores/$storeId/claims')({
  component: ClaimsPage,
});

function ClaimsPage() {
  const t = useT();
  const describe = useDescribeError();
  const { storeId } = Route.useParams();
  const { store, can } = useBranch(storeId);
  const fetchClaims = useServerFn(listClaims);
  const allowed = can('orders.handle');
  const query = useInfiniteQuery({
    queryKey: ['claims', storeId],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const r = await fetchClaims({
        data: { storeId, ...(pageParam ? { cursor: pageParam } : {}) },
      });
      if (!r.ok) throw new SaidError(describe(r.error));
      return r.value;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: allowed,
    retry: false,
    staleTime: 0,
  });

  if (!store.data?.ok || !allowed) return null;
  if (query.isPending) return <Loading>{t.common.loading}</Loading>;
  if (query.isError) return <Alert>{said(query.error, t.branch.loadFailed)}</Alert>;
  const items = query.data.pages.flatMap((p) => p.items);
  const { timezone: timeZone, currency } = store.data.value;

  return (
    <div className="space-y-4">
      <p className="max-w-3xl ws-body-sm text-text-muted">{t.claims.intro}</p>
      {items.length === 0 ? (
        <Card>
          <Empty icon="receipt" data-testid="claims-empty">
            {t.claims.none}
          </Empty>
        </Card>
      ) : (
        <Card>
          <ul className="divide-y divide-border" data-testid="claims">
            {items.map((claim) => (
              <ClaimRow
                key={claim.id}
                claim={claim}
                storeId={storeId}
                timeZone={timeZone}
                currency={currency}
              />
            ))}
          </ul>
          {query.hasNextPage && (
            <Button
              variant="ghost"
              onClick={() => void query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
            >
              {t.claims.loadMore}
            </Button>
          )}
        </Card>
      )}
    </div>
  );
}

function ClaimRow({
  claim,
  storeId,
  timeZone,
  currency,
}: {
  claim: StoreClaim;
  storeId: string;
  timeZone: string;
  currency: { code: string; exponent: number };
}) {
  const t = useT();
  const c = t.claims;
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const client = useQueryClient();
  const answerFn = useServerFn(answerClaim);
  const offerFn = useServerFn(offerReplacement);
  const withdrawFn = useServerFn(withdrawReplacement);
  const photoFn = useServerFn(claimPhoto);
  const [response, setResponse] = useState<'AGREE' | 'DISAGREE' | 'UNSURE'>('AGREE');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const path = { storeId, claimId: claim.id };
  const act = useMutation({
    mutationFn: (send: () => Promise<Result<unknown>>) => send(),
    onSuccess: (result) => setError(result.ok ? '' : describe(result.error)),
    onSettled: () => client.invalidateQueries({ queryKey: ['claims', storeId] }),
  });
  const photo = useMutation({
    meta: { quiet: true },
    mutationFn: () => photoFn({ data: path }),
    onSuccess: (result) => {
      if (result.ok) window.open(result.value.url, '_blank', 'noopener');
      else setError(describe(result.error));
    },
  });
  const busy = !hydrated || act.isPending;
  const money = (minor: string) => <bdi dir="ltr">{formatMoney(minor, currency)}</bdi>;
  const when = (iso: string) =>
    new Date(iso).toLocaleString(locale === 'ar' ? 'ar' : 'en-GB', {
      timeZone,
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  const open = claim.status !== 'DECIDED' && claim.status !== 'REPLACED';
  const offer = claim.replacement;
  const offered = claim.status === 'REPLACEMENT_OFFERED' || claim.status === 'REPLACEMENT_ACCEPTED';

  return (
    <li className="space-y-3 py-4" data-testid={`claim-${claim.id}`}>
      <div className="flex flex-wrap items-center gap-3 ws-body-sm">
        <Badge tone={open ? 'amber' : 'slate'}>{c.status[claim.status] ?? claim.status}</Badge>
        <span className="font-medium">{c.kind[claim.kind] ?? claim.kind}</span>
        <span>
          {c.order} <bdi dir="ltr">{orderRef(claim.orderNumber)}</bdi>
        </span>
        <span className="text-text-muted">{when(claim.createdAt)}</span>
      </div>
      <ul className="ws-body-sm">
        {claim.items.map((item) => (
          <li key={item.orderItemId} className="flex flex-wrap gap-x-3">
            <span>
              {item.quantity} × {(locale === 'ar' && item.nameAr) || item.name}
              {item.variantName ? ` (${item.variantName})` : ''}
            </span>
            {money(item.amountMinor)}
          </li>
        ))}
      </ul>
      {claim.note && (
        <p dir="auto" className="ws-body-sm whitespace-pre-line">
          {c.note}: {claim.note}
        </p>
      )}
      <Button variant="ghost" disabled={photo.isPending} onClick={() => photo.mutate()}>
        {c.photo}
      </Button>

      {claim.answer ? (
        <p className="ws-body-sm">
          {c.yourAnswer}: {c.response[claim.answer.response]}
          {claim.answer.note ? ` — ${claim.answer.note}` : ''}
        </p>
      ) : (
        open && (
          <form
            className="grid max-w-lg gap-2"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              act.mutate(() =>
                answerFn({
                  data: { ...path, response, ...(note.trim() ? { note: note.trim() } : {}) },
                }),
              );
            }}
          >
            <p className="ws-caption text-text-muted">
              {c.answerBy} {when(claim.answersDueAt)}
            </p>
            <fieldset className="flex flex-wrap gap-4 ws-body-sm">
              <legend className="ws-field__label">{c.yourAnswer}</legend>
              {(['AGREE', 'DISAGREE', 'UNSURE'] as const).map((code) => (
                <label key={code} className="ws-choice">
                  <input
                    type="radio"
                    name={`response-${claim.id}`}
                    checked={response === code}
                    onChange={() => setResponse(code)}
                  />
                  <span>{c.response[code]}</span>
                </label>
              ))}
            </fieldset>
            <TextField
              label={c.answerNote}
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
            />
            <Button type="submit" disabled={busy}>
              {c.send}
            </Button>
          </form>
        )
      )}

      {offer && (
        <p className="ws-body-sm">
          {offer.outcome
            ? c.replacement[offer.outcome as 'DELIVERED' | 'NOT_DELIVERED' | 'WITHDRAWN']
            : offer.accepted === null
              ? c.replacement.waiting
              : offer.accepted
                ? c.replacement.accepted
                : c.replacement.declined}
        </p>
      )}
      {claim.status === 'OPEN' && !offer && (
        <form
          className="grid max-w-lg gap-2"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            act.mutate(() =>
              offerFn({
                data: { ...path, ...(message.trim() ? { note: message.trim() } : {}) },
              }),
            );
          }}
        >
          <p className="ws-body-sm font-medium">{c.replacement.title}</p>
          <p className="ws-caption text-text-muted">{c.replacement.help}</p>
          <TextField
            label={c.replacement.note}
            value={message}
            maxLength={500}
            onChange={(e) => setMessage(e.target.value)}
          />
          <Button type="submit" variant="ghost" disabled={busy}>
            {c.replacement.offer}
          </Button>
        </form>
      )}
      {offered && (
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => act.mutate(() => withdrawFn({ data: path }))}
        >
          {c.replacement.withdraw}
        </Button>
      )}

      {claim.result && <p className="ws-body-sm font-medium">{c.result[claim.result]}</p>}
      {claim.storeDebitMinor && claim.storeDebitMinor !== '0' && (
        <p className="ws-body-sm">
          {c.storeDebit}: {money(claim.storeDebitMinor)}
        </p>
      )}
      {error && <Alert>{error}</Alert>}
    </li>
  );
}
