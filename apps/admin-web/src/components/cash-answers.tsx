import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { canReview, type CashAnswerCode, type CashAnswerState } from '../lib/cash-answers';
import { orderRef } from '../lib/delivery-labels';
import { formatMinor } from '../lib/money';
import { useHydrated } from '../lib/use-hydrated';
import {
  type CashAnswer,
  courierOwnChange,
  listCashAnswers,
  reviewCashAnswer,
} from '../server/cash-answers.functions';
import { Alert, Button, Loading, SelectField, TextField } from './ui';

const ANSWERS: CashAnswerCode[] = ['CORRECT', 'TIP', 'NOT_TIP', 'WRONG'];

/** Finance's list of what customers said about recorded cash (T-PAY-CASH-005). */
export function CashAnswers({
  marketId,
  exponent,
  canRecord,
}: {
  marketId: string;
  exponent: number;
  canRecord: boolean;
}) {
  const t = useT();
  const describe = useDescribeError();
  const listFn = useServerFn(listCashAnswers);
  const [state, setState] = useState<CashAnswerState>('waiting');
  const [answer, setAnswer] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['admin-cash-answers', marketId, state, answer],
    queryFn: ({ pageParam }) =>
      listFn({
        data: {
          marketId,
          state,
          ...(answer ? { answer: answer as CashAnswerCode } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      }),
    initialPageParam: '',
    getNextPageParam: (last) => (last.ok ? (last.value.nextCursor ?? undefined) : undefined),
    staleTime: 0,
  });
  const failed = list.data?.pages.find((p) => !p.ok);
  const rows = list.data?.pages.flatMap((p) => (p.ok ? p.value.items : [])) ?? [];
  return (
    <div className="space-y-3" data-testid="cash-answers">
      <p className="max-w-3xl ws-body-sm text-text-muted">{t.cashAnswers.intro}</p>
      <div className="flex flex-wrap gap-3">
        <SelectField
          label={t.cashAnswers.filterState}
          value={state}
          onChange={(e) => setState(e.target.value as CashAnswerState)}
        >
          <option value="waiting">{t.cashAnswers.waiting}</option>
          <option value="reviewed">{t.cashAnswers.reviewed}</option>
          <option value="all">{t.cashAnswers.everything}</option>
        </SelectField>
        <SelectField
          label={t.cashAnswers.filterAnswer}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
        >
          <option value="">{t.cashAnswers.anyAnswer}</option>
          {ANSWERS.map((code) => (
            <option key={code} value={code}>
              {t.cashAnswers.answer[code]}
            </option>
          ))}
        </SelectField>
      </div>
      {list.isPending && <Loading>{t.common.loading}</Loading>}
      {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
      {list.data && !failed && rows.length === 0 && (
        <p className="ws-body-sm text-text-muted">{t.cashAnswers.none}</p>
      )}
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <AnswerRow key={row.id} row={row} exponent={exponent} canRecord={canRecord} />
        ))}
      </ul>
      {list.hasNextPage && (
        <Button type="button" onClick={() => void list.fetchNextPage()}>
          {t.cashAnswers.more}
        </Button>
      )}
    </div>
  );
}

function AnswerRow({
  row,
  exponent,
  canRecord,
}: {
  row: CashAnswer;
  exponent: number;
  canRecord: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const reviewFn = useServerFn(reviewCashAnswer);
  const [note, setNote] = useState('');
  const review = useMutation({
    mutationFn: () => reviewFn({ data: { id: row.id, note: note.trim() } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['admin-cash-answers'] }),
  });
  const money = (minor: string) => (
    <bdi dir="ltr">
      {formatMinor(minor, exponent)} {row.currency}
    </bdi>
  );
  const when = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(row.answeredAt));
  return (
    <li className="space-y-2 py-3 ws-body-sm" data-testid={`cash-answer-${row.id}`}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="font-medium">{t.cashAnswers.answer[row.answer] ?? row.answer}</span>
        <span>
          {t.cashAnswers.order}{' '}
          <Link to="/orders/$orderId" params={{ orderId: row.orderId }} className="link">
            <bdi dir="ltr">{orderRef(row.orderNumber)}</bdi>
          </Link>
        </span>
        <span>
          {t.cashAnswers.courier}: {row.courierName}
        </span>
        <span className="text-text-muted">{when}</span>
      </div>
      <dl className="flex flex-wrap gap-x-6 gap-y-1">
        <div>
          <dt className="inline text-text-muted">{t.cashAnswers.due}: </dt>
          <dd className="inline">{money(row.dueMinor)}</dd>
        </div>
        <div>
          <dt className="inline text-text-muted">{t.cashAnswers.recorded}: </dt>
          <dd className="inline">{money(row.recordedMinor)}</dd>
        </div>
        {row.customerAmountMinor !== null && (
          <div data-testid="cash-answer-amount">
            <dt className="inline text-text-muted">{t.cashAnswers.says}: </dt>
            <dd className="inline font-semibold">{money(row.customerAmountMinor)}</dd>
          </div>
        )}
        {row.tipAmountMinor !== null && (
          <div>
            <dt className="inline text-text-muted">{t.cashAnswers.tip}: </dt>
            <dd className="inline">{money(row.tipAmountMinor)}</dd>
          </div>
        )}
        <div>
          <dt className="inline text-text-muted">{t.cashAnswers.custodyLabel}: </dt>
          <dd className="inline">{t.merchantCouriers.custody[row.custody] ?? row.custody}</dd>
        </div>
      </dl>
      {row.reviewedAt && (
        <p className="text-text-muted">
          {t.cashAnswers.reviewedBy(row.reviewedByName ?? '', row.reviewNote ?? '')}
        </p>
      )}
      {canReview(row, canRecord) && (
        <form
          className="grid gap-2 md:grid-cols-[1fr_auto] md:items-end"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            review.mutate();
          }}
        >
          <TextField
            label={t.cashAnswers.note}
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
          />
          <Button type="submit" disabled={!hydrated || review.isPending || note.trim().length < 3}>
            {t.cashAnswers.markReviewed}
          </Button>
          {review.data && !review.data.ok && <Alert>{describe(review.data.error)}</Alert>}
        </form>
      )}
    </li>
  );
}

/** The courier's own change money as declared today, apart from platform cash (D-074f). */
export function CourierOwnChange({ courierId }: { courierId: string }) {
  const t = useT();
  const locale = useLocale();
  const viewFn = useServerFn(courierOwnChange);
  const view = useQuery({
    queryKey: ['admin-courier-own-change', courierId],
    queryFn: () => viewFn({ data: { courierId } }),
    staleTime: 0,
  });
  const v = view.data?.ok ? view.data.value : null;
  // Nothing to show for a merchant courier, or where the market never asks.
  if (!v || (v.maximumMinor === null && v.declaredMinor === null)) return null;
  return (
    <section
      className="mt-4 rounded-md border border-border p-3 ws-body-sm"
      data-testid="own-change"
      aria-label={t.cashAnswers.ownChange.title}
    >
      <h3 className="font-semibold">{t.cashAnswers.ownChange.title}</h3>
      <p>
        {v.declaredMinor !== null && v.declaredAt
          ? t.cashAnswers.ownChange.declared(
              `${formatMinor(v.declaredMinor, v.currencyExponent)} ${v.currency}`,
              new Intl.DateTimeFormat(intlLocale(locale), {
                dateStyle: 'medium',
                timeStyle: 'short',
              }).format(new Date(v.declaredAt)),
            )
          : t.cashAnswers.ownChange.nothing}
      </p>
      <p className="text-text-muted">{t.cashAnswers.ownChange.hint}</p>
    </section>
  );
}
