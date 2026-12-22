import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import {
  type ActionRow,
  type ActionSpec,
  amountToMinor,
  buildBody,
  exponentMap,
  moneyText,
  NEEDS_EVIDENCE_FILE,
  needsInput,
  sameActor,
  shortId,
  STALE_CODES,
} from '../lib/finance';
import { askStepUp } from '../lib/step-up';
import { type ApiFailure } from '../server/api';
import { completeUpload } from '../server/files.functions';
import {
  EVIDENCE_FILE_TYPES,
  EVIDENCE_MAX_BYTES,
  finAct,
  finStartEvidenceUpload,
  type Page,
  type Result,
} from '../server/finance.functions';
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
  return v?.currency && typeof v.currencyExponent === 'number'
    ? { currency: v.currency, exponent: v.currencyExponent }
    : null;
}

/**
 * Currency digits from the platform's own data, loaded once and shared by every amount: each
 * market's policy view carries its currency and minor-unit digits (the same source the cash pages
 * use; the Finance role cannot read the geography list). Unknown currencies stay as raw minor units.
 */
export function useCurrencyExponents(): Map<string, number> {
  const subjects = useServerFn(policySubjects);
  const view = useServerFn(policyView);
  const q = useQuery({
    queryKey: [FIN, 'currency-digits'],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const list = await subjects({ data: { scope: 'MARKET' } });
      if (!list.ok) return [];
      const views = await Promise.all(
        list.value.map((m) =>
          view({ data: { key: 'courier.cash_limit', scope: 'MARKET', subjectId: m.id } }),
        ),
      );
      return views.flatMap((v) =>
        v.ok && v.value.currency && typeof v.value.currencyExponent === 'number'
          ? [{ currencyCode: v.value.currency, currencyExponent: v.value.currencyExponent }]
          : [],
      );
    },
  });
  return exponentMap(q.data ?? []);
}

/**
 * Attaches an evidence file: the bytes go from the browser straight to private storage, the
 * server only starts and finishes the upload. Reports the finished file id (or null when removed).
 */
export function EvidenceUpload({
  purpose,
  required,
  onChange,
}: {
  purpose: 'PAYOUT_EVIDENCE' | 'LEDGER_ADJUSTMENT_EVIDENCE';
  required?: boolean;
  onChange: (fileId: string | null) => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const startFn = useServerFn(finStartEvidenceUpload);
  const completeFn = useServerFn(completeUpload);
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pick = async (file: File) => {
    setError('');
    if (!(EVIDENCE_FILE_TYPES as readonly string[]).includes(file.type)) {
      return setError(t.finance.evidence.wrongType);
    }
    if (file.size > EVIDENCE_MAX_BYTES) return setError(t.finance.evidence.tooLarge);
    setBusy(true);
    try {
      const ticket = await startFn({
        data: {
          purpose,
          contentType: file.type as (typeof EVIDENCE_FILE_TYPES)[number],
          sizeBytes: file.size,
          fileName: file.name.slice(0, 255),
        },
      });
      if (!ticket.ok) return setError(describe(ticket.error));
      const put = await fetch(ticket.value.uploadUrl, {
        method: 'PUT',
        body: file,
        headers: { 'Content-Type': file.type },
      });
      if (!put.ok) return setError(t.finance.evidence.failed);
      const done = await completeFn({ data: { fileId: ticket.value.fileId } });
      if (!done.ok) return setError(describe(done.error));
      setName(file.name);
      onChange(ticket.value.fileId);
    } catch {
      setError(t.finance.evidence.failed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1 text-sm" data-testid="evidence-upload">
      {name ? (
        <p>
          <span data-testid="evidence-attached">
            {t.finance.evidence.attached}: <bdi dir="ltr">{name}</bdi>
          </span>{' '}
          <button
            type="button"
            className="underline"
            onClick={() => {
              setName(null);
              onChange(null);
            }}
          >
            {t.finance.evidence.remove}
          </button>
        </p>
      ) : (
        <label className="block cursor-pointer underline">
          {busy
            ? t.finance.evidence.uploading
            : required
              ? t.finance.evidence.attach
              : t.finance.evidence.attachOptional}
          <input
            type="file"
            className="sr-only"
            data-testid="evidence-input"
            aria-label={t.finance.evidence.attach}
            accept={EVIDENCE_FILE_TYPES.join(',')}
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void pick(file);
              e.target.value = '';
            }}
          />
        </label>
      )}
      <p className="text-xs text-slate-500">{t.finance.evidence.rules}</p>
      {error && (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      )}
    </div>
  );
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
  const known = useCurrencyExponents();
  return (
    <bdi dir="ltr" data-testid="money">
      {moneyText(minor, currency, exponent ?? known.get(currency))}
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

export { IdRef, PartyRef } from './party-ref';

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
  const t = useT();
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
          ? t.common.unexpected('UNEXPECTED')
          : '',
    hasMore: Boolean(query.hasNextPage),
    loadMore: () => void query.fetchNextPage(),
    loadingMore: query.isFetchingNextPage,
    refetch: () => void query.refetch(),
  };
}

/** One finance report: the value, or an error text with a retry. */
export function useFinReport<T>(
  key: unknown[],
  fetchReport: () => Promise<Result<T>>,
  enabled: boolean,
) {
  const describe = useDescribeError();
  const t = useT();
  const query = useQuery({
    queryKey: [FIN, ...key],
    enabled,
    staleTime: 0,
    queryFn: async () => {
      const result = await fetchReport();
      if (!result.ok) throw new FinanceError(result.error);
      return result.value;
    },
    retry: false,
  });
  return {
    data: query.data,
    loading: enabled && query.isPending,
    error:
      query.error instanceof FinanceError
        ? describe(query.error.failure)
        : query.error
          ? t.common.unexpected('UNEXPECTED')
          : '',
    refetch: () => void query.refetch(),
  };
}

/** Loading and failure of a report; nothing once it is shown. */
export function ReportState({ report }: { report: ReturnType<typeof useFinReport> }) {
  const t = useT();
  if (report.loading) return <p className="text-sm text-slate-500">{t.finance.common.loading}</p>;
  if (!report.error) return null;
  return (
    <div className="space-y-2">
      <Alert>{report.error}</Alert>
      <Button variant="ghost" onClick={report.refetch}>
        {t.finance.common.retry}
      </Button>
    </div>
  );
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
  const [evidenceFileId, setEvidenceFileId] = useState<string | null>(null);
  const [localError, setLocalError] = useState('');
  const knownDigits = useCurrencyExponents();
  const need = needsInput(spec.action);
  const needFile = NEEDS_EVIDENCE_FILE.has(spec.action);
  const mutation = useFinanceAct(() => {
    setOpen(false);
    setReason('');
    setReference('');
    setFee('');
    setEvidenceFileId(null);
  });
  const label = t.finance.actions[spec.action] ?? spec.action;
  const blocked =
    (Boolean(spec.firstActor) && sameActor(viewerId, target.firstActorId)) ||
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
    if (needFile && !evidenceFileId) return setLocalError(t.finance.evidence.required);
    let feeMinor: string | undefined;
    if (need.fee) {
      const digits = exponent ?? (currency ? knownDigits.get(currency) : undefined);
      if (typeof digits !== 'number') return setLocalError(t.finance.payouts.digitsUnknown);
      const minor = amountToMinor(fee, digits);
      if (!minor) return setLocalError(t.finance.payouts.amountInvalid);
      feeMinor = minor;
    }
    mutation.run(
      spec.action,
      target.id,
      buildBody(spec.action, target, {
        reason,
        reference,
        feeMinor,
        evidenceFileId: evidenceFileId ?? undefined,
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
      {needFile && (
        <EvidenceUpload purpose="PAYOUT_EVIDENCE" required onChange={setEvidenceFileId} />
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
