import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { formatMinor } from '../lib/money';
import { useHydrated } from '../lib/use-hydrated';
import {
  cashAttention,
  type CashReceipt,
  reviewCashDispute,
} from '../server/cash-hand-ins.functions';
import { HandInAnswerTag, useDateTime } from './cash-hand-in';
import { Alert, Button, Card, Loading } from './ui';

/** A market's disputed and long-unanswered hand-ins (T-SETTLEMENT-009). */
export function CashAttentionCard({
  marketId,
  canReview,
  viewerId,
}: {
  marketId: string;
  canReview: boolean;
  viewerId: string;
}) {
  const t = useT();
  const describe = useDescribeError();
  const attentionFn = useServerFn(cashAttention);
  const list = useQuery({
    queryKey: ['admin-cash-attention', marketId],
    queryFn: () => attentionFn({ data: { marketId } }),
    staleTime: 0,
  });
  return (
    <Card title={t.handIns.attention.title}>
      {list.isPending ? (
        <Loading>{t.common.loading}</Loading>
      ) : list.data && !list.data.ok ? (
        <Alert>{describe(list.data.error)}</Alert>
      ) : list.data?.ok ? (
        <>
          <p className="mb-3 ws-body-sm text-text-muted">
            {t.handIns.attention.intro(list.data.value.unansweredAfterHours)}
          </p>
          {list.data.value.rows.length === 0 ? (
            <p className="ws-body-sm text-text-muted">{t.handIns.attention.none}</p>
          ) : (
            <ul className="divide-y divide-border" data-testid="cash-attention">
              {list.data.value.rows.map((row) => (
                <AttentionRow
                  key={row.id}
                  row={row}
                  canReview={canReview}
                  viewerId={viewerId}
                  marketId={marketId}
                />
              ))}
            </ul>
          )}
        </>
      ) : null}
    </Card>
  );
}

function AttentionRow({
  row,
  canReview,
  viewerId,
  marketId,
}: {
  row: CashReceipt;
  canReview: boolean;
  viewerId: string;
  marketId: string;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const when = useDateTime();
  const queryClient = useQueryClient();
  const reviewFn = useServerFn(reviewCashDispute);
  const [note, setNote] = useState('');
  const review = useMutation({
    mutationFn: () => reviewFn({ data: { id: row.id, note } }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['admin-cash-attention', marketId] }),
  });
  const money = (minor: string) => `${formatMinor(minor, row.currencyExponent)} ${row.currency}`;
  const disputed = row.answer?.answer === 'DISPUTED';
  return (
    <li className="space-y-2 py-3 ws-body-sm" data-testid={`attention-${row.id}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Link to="/cash-receipt" search={{ courierId: row.courierId, id: row.id }} className="link">
          <bdi dir="ltr">{row.receiptNumber}</bdi>
        </Link>
        <span>{row.courierName}</span>
        <bdi dir="ltr" className="font-semibold">
          {money(row.amountMinor)}
        </bdi>
        <span className="text-text-muted">{when(row.createdAt)}</span>
        <HandInAnswerTag
          answer={row.answer?.answer ?? null}
          claimed={row.answer?.claimedMinor ? money(row.answer.claimedMinor) : null}
          asked={row.answerRequested}
          reviewed={row.review !== null}
        />
      </div>
      {row.answer?.note && (
        <p className="text-text-muted">
          {t.handIns.receipt.courierNote}: “{row.answer.note}”
        </p>
      )}
      {row.review && (
        <p>{t.handIns.receipt.reviewNote(row.review.reviewedByName, row.review.note)}</p>
      )}
      {canReview && disputed && !row.review && row.receivedBy === viewerId && (
        <p className="text-text-muted">{t.handIns.attention.ownRecord}</p>
      )}
      {canReview && disputed && !row.review && row.receivedBy !== viewerId && (
        <form
          className="grid gap-2 md:grid-cols-[1fr_auto] md:items-end"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            review.mutate();
          }}
        >
          <input
            aria-label={t.handIns.attention.note}
            placeholder={t.handIns.attention.note}
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            className="ws-input"
          />
          <Button type="submit" disabled={!hydrated || review.isPending || note.trim().length < 3}>
            {t.handIns.attention.markReviewed}
          </Button>
          <p className="ws-caption text-text-muted md:col-span-2">
            {t.handIns.attention.reviewHint}
          </p>
        </form>
      )}
      {review.data && !review.data.ok && <Alert>{describe(review.data.error)}</Alert>}
    </li>
  );
}
