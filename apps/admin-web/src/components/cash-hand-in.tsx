import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { handInRequest, selectionTotal } from '../lib/cash-hand-in';
import { orderRef } from '../lib/delivery-labels';
import { formatMinor, toMinor } from '../lib/money';
import { useHydrated } from '../lib/use-hydrated';
import { recordHandIn } from '../server/cash-hand-ins.functions';
import type { CourierCash } from '../server/cash.functions';
import { Icon } from './icon';
import { Alert, Badge, Button, CheckField, Notice, TextField } from './ui';

export const useDateTime = () => {
  const locale = useLocale();
  const format = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return (iso: string) => format.format(new Date(iso));
};

/**
 * The open orders of a courier with a tick box each, and the hand-in of the ticked ones
 * (T-SETTLEMENT-009). The selection is kept by the page so that a close can use it too.
 */
export function CashHandInForm({
  cash,
  exponent,
  selected,
  onSelect,
}: {
  cash: CourierCash;
  exponent: number;
  selected: ReadonlySet<string>;
  onSelect: (next: Set<string>) => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const when = useDateTime();
  const queryClient = useQueryClient();
  const recordFn = useServerFn(recordHandIn);
  const [less, setLess] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const record = useMutation({
    mutationFn: (input: NonNullable<ReturnType<typeof handInRequest>>) =>
      recordFn({
        data: { courierId: cash.courierId, ...input, ...(note.trim() ? { note } : {}) },
      }),
    onSuccess: (result) => {
      if (result.ok) {
        onSelect(new Set());
        setLess('');
        setNote('');
      }
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin-courier-cash', cash.courierId] }),
        queryClient.invalidateQueries({ queryKey: ['admin-cash-reconciliation'] }),
      ]),
  });
  const orders = cash.openOrders;
  const total = selectionTotal(orders, selected);
  const money = (minor: string) => (
    <bdi dir="ltr">
      {formatMinor(minor, exponent)} {cash.currency}
    </bdi>
  );
  const all = orders.length > 0 && orders.every((o) => selected.has(o.paymentId));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    onSelect(next);
  };

  return (
    <form
      className="mt-6 space-y-3 rounded-control bg-surface-sunken p-4"
      noValidate
      data-testid="hand-in"
      onSubmit={(e) => {
        e.preventDefault();
        if (selected.size === 0) return setProblem(t.handIns.chooseOrders);
        const lessMinor = less.trim() ? toMinor(less, exponent) : null;
        const input =
          less.trim() && lessMinor === null ? null : handInRequest(orders, selected, lessMinor);
        if (!input) return setProblem(t.handIns.badAmount);
        setProblem(null);
        record.mutate(input);
      }}
    >
      <div>
        <h3 className="font-semibold">{t.handIns.title}</h3>
        <p className="ws-body-sm text-text-muted">{t.handIns.intro}</p>
      </div>
      {record.data?.ok && record.data.value.recordedHandInId && (
        <Notice data-testid="hand-in-recorded">
          {t.handIns.recorded}{' '}
          <Link
            to="/cash-receipt"
            search={{ courierId: cash.courierId, id: record.data.value.recordedHandInId }}
            className="link"
          >
            {t.handIns.openReceipt}
          </Link>
        </Notice>
      )}
      {orders.length === 0 ? (
        <p className="ws-body-sm text-text-muted">{t.handIns.noOpen}</p>
      ) : (
        <>
          <CheckField
            label={t.handIns.selectAll}
            checked={all}
            onChange={(e) =>
              onSelect(new Set(e.target.checked ? orders.map((o) => o.paymentId) : []))
            }
          />
          <div className="overflow-x-auto">
            <table className="ws-table" data-testid="open-orders">
              <thead>
                <tr>
                  <th>{t.handIns.order}</th>
                  <th>{t.handIns.delivered}</th>
                  <th className="ws-end">{t.handIns.collected}</th>
                  <th className="ws-end">{t.handIns.open}</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.paymentId}>
                    <td>
                      <label className="ws-choice">
                        <input
                          type="checkbox"
                          aria-label={t.handIns.selectOrder(orderRef(o.orderNumber))}
                          checked={selected.has(o.paymentId)}
                          onChange={(e) => toggle(o.paymentId, e.target.checked)}
                        />
                        <bdi dir="ltr">{orderRef(o.orderNumber)}</bdi>
                      </label>
                    </td>
                    <td>{when(o.deliveredAt)}</td>
                    <td className="ws-end whitespace-nowrap">{money(o.collectedMinor)}</td>
                    <td className="ws-end whitespace-nowrap">{money(o.openMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {cash.openOrderCount > orders.length && (
            <p className="ws-caption text-text-muted">
              {t.handIns.more(orders.length, cash.openOrderCount)}
            </p>
          )}
          <p className="font-semibold" aria-live="polite">
            {t.handIns.total}: <span data-testid="hand-in-total">{money(total)}</span>
          </p>
          <div className="grid gap-3 md:grid-cols-[18rem_1fr_auto] md:items-end">
            <TextField
              label={t.handIns.lessLabel(cash.currency)}
              inputMode="decimal"
              dir="ltr"
              value={less}
              onChange={(e) => setLess(e.target.value)}
            />
            <TextField
              label={t.handIns.note}
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
            />
            <Button type="submit" disabled={!hydrated || record.isPending || selected.size === 0}>
              {t.handIns.record}
            </Button>
          </div>
          <p className="ws-caption text-text-muted">{t.handIns.lessHint}</p>
        </>
      )}
      {problem && <Alert>{problem}</Alert>}
      {record.data && !record.data.ok && <Alert>{describe(record.data.error)}</Alert>}
    </form>
  );
}

/** The courier's answer as words with an icon; a dispute stands out. */
export function HandInAnswerTag({
  answer,
  claimed,
  asked,
  reviewed,
}: {
  answer: string | null;
  /** The formatted amount the courier says they gave. */
  claimed?: string | null;
  asked: boolean;
  reviewed: boolean;
}) {
  const t = useT();
  const disputed = answer === 'DISPUTED';
  const text = disputed
    ? claimed
      ? t.handIns.disputedClaim(claimed)
      : t.handIns.disputed
    : answer === 'CONFIRMED'
      ? t.handIns.confirmed
      : asked
        ? t.handIns.waiting
        : t.handIns.notAsked;
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-answer={answer ?? 'NONE'}>
      <Badge tone={disputed ? 'bad' : answer === 'CONFIRMED' ? 'good' : 'warn'}>
        <Icon name={disputed ? 'alert' : answer === 'CONFIRMED' ? 'check' : 'clock'} small />
        {text}
      </Badge>
      {reviewed && <Badge>{t.handIns.reviewed}</Badge>}
    </span>
  );
}

/** The courier's hand-ins, newest first, each with its receipt. */
export function HandInList({ cash, exponent }: { cash: CourierCash; exponent: number }) {
  const t = useT();
  const when = useDateTime();
  if (cash.handovers.length === 0) {
    return <p className="ws-body-sm text-text-muted">{t.handIns.none}</p>;
  }
  const money = (minor: string) => `${formatMinor(minor, exponent)} ${cash.currency}`;
  return (
    <ul className="divide-y divide-border ws-body-sm" data-testid="handovers">
      {cash.handovers.map((h) => (
        <li key={h.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
          <Link
            to="/cash-receipt"
            search={{ courierId: cash.courierId, id: h.id }}
            className="link"
          >
            <bdi dir="ltr">{h.receiptNumber}</bdi>
          </Link>
          <bdi dir="ltr" className="font-medium">
            {money(h.amountMinor)}
          </bdi>
          <span className="text-text-muted">{when(h.createdAt)}</span>
          <span className="text-text-muted">{t.handIns.orders(h.orderCount)}</span>
          <HandInAnswerTag
            answer={h.answer}
            claimed={h.claimedMinor === null ? null : money(h.claimedMinor)}
            asked={h.answerRequested}
            reviewed={h.reviewed}
          />
          {h.note && <span>“{h.note}”</span>}
        </li>
      ))}
    </ul>
  );
}
