import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import {
  type ActionRow,
  type ActionSpec,
  buildBody,
  moneyText,
  needsInput,
  sameActor,
  shortId,
  STALE_CODES,
} from '../lib/finance';
import { toMinor } from '../lib/money';
import { askStepUp } from '../lib/step-up';
import { type ApiFailure } from '../server/api';
import { finAct, type Page, type Result } from '../server/finance.functions';
import { policySubjects, policyView } from '../server/policies.functions';
import { Alert, Button, Card, TextField } from './ui';

/** Key prefix of every finance query: a successful write refreshes them all. */
export const FIN = 'fin';

/** A market's currency and minor-unit digits (the policy view carries them, as the cash page uses). */
export function useMarketMoney(marketId: string | undefined) {
  const view = useServerFn(policyView);
  const q = useQuery({
    queryKey: [FIN, 'market-money', marketId],
    enabled: Boolean(marketId),
    staleTime: 60_000,
    queryFn: () =>
      view({ data: { key: 'courier.cash_limit', scope: 'MARKET', subjectId: marketId as string } }),
  });
  const v = q.data?.ok ? q.data.value : null;
  return v?.currency ? { currency: v.currency, exponent: v.currencyExponent ?? 0 } : null;
}

export function Money({
  minor,
  currency,
  exponent,
}: {
  minor: string;
  currency: string;
  exponent?: number | null;
}) {
  return (
    <bdi dir="ltr" data-testid="money">
      {moneyText(minor, currency, exponent)}
    </bdi>
  );
}

const TONES: Record<string, string> = {
  good: 'bg-emerald-50 text-emerald-800',
  warn: 'bg-amber-50 text-amber-800',
  bad: 'bg-red-50 text-red-700',
  plain: 'bg-slate-100 text-slate-700',
};
const TONE_OF: Record<string, string> = {
  APPROVED: 'good',
  PAID: 'good',
  SUCCEEDED: 'good',
  VERIFIED: 'good',
  CONFIRMED: 'good',
  PENDING_APPROVAL: 'warn',
  PREPARED: 'warn',
  PROPOSED: 'warn',
  RECORDED: 'warn',
  PENDING_VERIFICATION: 'warn',
  PROCESSING: 'warn',
  PAYOUT_PROCESSING: 'warn',
  PARTIALLY_PAID: 'warn',
  UNKNOWN: 'bad',
  PAYOUT_UNKNOWN: 'bad',
  FAILED: 'bad',
  PAYOUT_FAILED: 'bad',
  REJECTED: 'bad',
  RETURNED: 'bad',
};

export function StatusBadge({ status, label }: { status: string; label: string }) {
  return (
    <span
      data-testid="status"
      data-status={status}
      className={`rounded px-2 py-0.5 text-xs font-medium ${TONES[TONE_OF[status] ?? 'plain']}`}
    >
      {label}
    </span>
  );
}

/** A party or record id: names are not available to Finance (G1), so the id can be copied. */
export function IdRef({ id }: { id: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex items-center gap-1">
      <bdi dir="ltr" title={id} className="font-mono text-xs">
        {shortId(id)}
      </bdi>
      <button
        type="button"
        className="text-xs text-slate-500 underline"
        onClick={() => {
          void navigator.clipboard?.writeText(id);
          setCopied(true);
        }}
      >
        {copied ? t.finance.common.copied : t.finance.common.copy}
      </button>
    </span>
  );
}

/** A staff member id as "you" or the short id (actor names need another permission, G2). */
export function Actor({ id, viewerId }: { id?: string | null; viewerId: string }) {
  const t = useT();
  if (!id) return <span>—</span>;
  return id === viewerId ? (
    <span>{t.finance.common.you}</span>
  ) : (
    <bdi dir="ltr" className="font-mono text-xs" title={id}>
      {shortId(id)}
    </bdi>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

export function MarketSelect({
  value,
  onChange,
  optional,
}: {
  value: string | undefined;
  onChange: (id: string | undefined) => void;
  optional?: string;
}) {
  const t = useT();
  const describe = useDescribeError();
  const id = useId();
  const subjects = useServerFn(policySubjects);
  const markets = useQuery({
    queryKey: ['admin-policy-subjects', 'MARKET'],
    queryFn: () => subjects({ data: { scope: 'MARKET' } }),
  });
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium">
        {t.finance.common.market}
      </label>
      {markets.data && !markets.data.ok ? (
        <Alert>{describe(markets.data.error)}</Alert>
      ) : (
        <select
          id={id}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value || undefined)}
          className="w-full max-w-md rounded-md border border-slate-300 px-3 py-2"
        >
          <option value="">{optional ?? t.finance.common.chooseMarket}</option>
          {markets.data?.ok &&
            markets.data.value.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
        </select>
      )}
    </div>
  );
}

class FinanceError extends Error {
  constructor(readonly failure: ApiFailure) {
    super(failure.code);
  }
}

/** A cursor-paged list: `items`, an error text, and "load more". */
export function useFinList<T>(
  key: unknown[],
  fetchPage: (cursor: string | undefined) => Promise<Result<Page<T>>>,
  enabled = true,
) {
  const describe = useDescribeError();
  const query = useInfiniteQuery({
    queryKey: [FIN, ...key],
    enabled,
    staleTime: 0,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const result = await fetchPage(pageParam);
      if (!result.ok) throw new FinanceError(result.error);
      return result.value;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  return {
    items: (query.data?.pages ?? []).flatMap((p) => p.items),
    loading: enabled && query.isPending,
    error:
      query.error instanceof FinanceError
        ? describe(query.error.failure)
        : query.error
          ? String(query.error.message)
          : '',
    hasMore: Boolean(query.hasNextPage),
    loadMore: () => void query.fetchNextPage(),
    loadingMore: query.isFetchingNextPage,
    refetch: () => void query.refetch(),
  };
}

export interface FinListState {
  items: readonly unknown[];
  loading: boolean;
  error: string;
  hasMore: boolean;
  loadMore: () => void;
  loadingMore: boolean;
  refetch: () => void;
}

/** The list footer shared by every finance list. */
export function ListState({ list, empty }: { list: FinListState; empty: string }) {
  const t = useT();
  if (list.loading) return <p className="text-sm text-slate-500">{t.finance.common.loading}</p>;
  if (list.error) {
    return (
      <div className="space-y-2">
        <Alert>{list.error}</Alert>
        <Button variant="ghost" onClick={list.refetch}>
          {t.finance.common.retry}
        </Button>
      </div>
    );
  }
  if (list.items.length === 0) return <p className="text-sm text-slate-500">{empty}</p>;
  return list.hasMore ? (
    <Button variant="ghost" onClick={list.loadMore} disabled={list.loadingMore}>
      {t.finance.common.loadMore}
    </Button>
  ) : null;
}

/**
 * Runs a finance write. One Idempotency-Key per form: the same key is reused when the same
 * request is repeated (after step-up or a network failure) and renewed when the content changes.
 * A refusal because identity was not proved recently opens the step-up dialog.
 */
export function useFinanceAct(onDone?: (value: unknown) => void) {
  const t = useT();
  const describe = useDescribeError();
  const act = useServerFn(finAct);
  const client = useQueryClient();
  const last = useRef<{ sig: string; key: string } | null>(null);
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: async (p: { action: string; id?: string; body: Record<string, unknown> }) => {
      const sig = JSON.stringify([p.action, p.id, p.body]);
      if (!last.current || last.current.sig !== sig) {
        last.current = { sig, key: crypto.randomUUID() };
      }
      return (await act({
        data: {
          action: p.action as never,
          ...(p.id ? { id: p.id } : {}),
          idempotencyKey: last.current.key,
          body: p.body,
        },
      })) as Result<unknown>;
    },
    onSuccess: (result) => {
      if (result.ok) {
        last.current = null;
        setError('');
        void client.invalidateQueries({ queryKey: [FIN] });
        onDone?.(result.value);
        return;
      }
      askStepUp(result);
      setError(describe(result.error));
      if (STALE_CODES.has(result.error.code)) void client.invalidateQueries({ queryKey: [FIN] });
    },
    onError: () => setError(t.common.unexpected('NETWORK')),
  });
  return {
    error,
    pending: mutation.isPending,
    run: (action: string, id: string | undefined, body: Record<string, unknown>) =>
      mutation.mutate({ action, id, body }),
  };
}

export type ActionTarget = ActionRow & {
  id: string;
  /** The person who did the first half of a pair (see lib/finance `firstActor`). */
  firstActorId?: string | null;
};

/**
 * One action of a record. When the viewer did the first half of a four-eyes pair, the button is
 * disabled with a note that a different person must act; the API enforces it as well.
 */
export function ActionButton({
  spec,
  target,
  viewerId,
  currency,
  exponent,
  extraBlockedBy,
}: {
  spec: ActionSpec;
  target: ActionTarget;
  viewerId: string;
  currency?: string;
  exponent?: number | null;
  /** Another person that must not act (the proposer of a "not found", for example). */
  extraBlockedBy?: (string | null | undefined)[];
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [fee, setFee] = useState('');
  const [localError, setLocalError] = useState('');
  const need = needsInput(spec.action);
  const mutation = useFinanceAct(() => {
    setOpen(false);
    setReason('');
    setReference('');
    setFee('');
  });
  const label = t.finance.actions[spec.action] ?? spec.action;
  const blocked =
    sameActor(viewerId, target.firstActorId) ||
    (extraBlockedBy ?? []).some((id) => sameActor(viewerId, id));
  if (blocked) {
    return (
      <div data-testid={`four-eyes-${spec.action}`} className="space-y-1">
        <Button disabled>{label}</Button>
        <p role="note" className="max-w-sm text-xs text-amber-700">
          {t.finance.fourEyes[spec.action] ?? t.finance.waiting.approval}
        </p>
      </div>
    );
  }
  if (!open) {
    return (
      <Button
        variant={spec.danger ? 'danger' : 'primary'}
        data-testid={`act-${spec.action}`}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
    );
  }
  const submit = () => {
    setLocalError('');
    if (need.reason && reason.trim().length < 3)
      return setLocalError(t.finance.payouts.reasonLabel);
    if (need.reference && reference.trim().length < 3) {
      return setLocalError(t.finance.payouts.evidenceLabel);
    }
    let feeMinor: string | undefined;
    if (need.fee) {
      const minor = currency ? toMinor(fee, exponent ?? 2) : null;
      if (!minor || minor === '0') return setLocalError(t.finance.payouts.amountInvalid);
      feeMinor = minor;
    }
    mutation.run(
      spec.action,
      target.id,
      buildBody(spec.action, target, {
        reason,
        reference,
        feeMinor,
      }),
    );
  };
  return (
    <form
      className="space-y-2 rounded-md border border-slate-200 p-3"
      data-testid={`form-${spec.action}`}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="text-sm font-medium">{label}</p>
      {need.reason && (
        <TextField
          label={t.finance.payouts.reasonLabel}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      )}
      {need.reference && (
        <TextField
          label={
            spec.action === 'payout.markSent'
              ? t.finance.payouts.referenceLabel
              : t.finance.payouts.evidenceLabel
          }
          value={reference}
          onChange={(e) => setReference(e.target.value)}
        />
      )}
      {need.fee && (
        <TextField
          label={t.finance.payouts.feeLabel}
          inputMode="decimal"
          value={fee}
          onChange={(e) => setFee(e.target.value)}
        />
      )}
      {(localError || mutation.error) && <Alert>{localError || mutation.error}</Alert>}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant={spec.danger ? 'danger' : 'primary'}
          disabled={mutation.pending}
          data-testid={`submit-${spec.action}`}
        >
          {t.finance.common.send}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          {t.finance.common.cancel}
        </Button>
      </div>
    </form>
  );
}

/** "The platform owes the party 5.00 YER": the sign is said in words. */
export function Position({
  net,
  currency,
  exponent,
}: {
  net: string;
  currency: string;
  exponent: number;
}) {
  const t = useT();
  if (net === '0') return <span>{t.finance.statements.settled}</span>;
  const owes = !net.startsWith('-');
  return (
    <span>
      <Money minor={owes ? net : net.slice(1)} currency={currency} exponent={exponent} />{' '}
      <span className="text-xs text-slate-500">
        {owes ? t.finance.statements.platformOwes : t.finance.statements.partyOwes}
      </span>
    </span>
  );
}

export function Period({ start, end }: { start?: string | null; end: string }) {
  const t = useT();
  const locale = useLocale();
  const fmt = (iso: string) => new Date(iso).toLocaleDateString(locale === 'ar' ? 'ar' : 'en-GB');
  return (
    <bdi dir="ltr">
      {start ? fmt(start) : t.finance.statements.firstStatement} → {fmt(end)}
    </bdi>
  );
}

export { Card, Alert, Button, TextField };
