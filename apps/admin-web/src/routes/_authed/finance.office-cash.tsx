import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../../lib/zod';
import {
  Actor,
  Alert,
  Button,
  Card,
  EvidenceUpload,
  ListState,
  MarketSelect,
  Money,
  ReportState,
  StatusBadge,
  TextField,
  useFinanceAct,
  useFinList,
  useFinReport,
  useMarketChoice,
  useMarketMoney,
} from '../../components/finance';
import { Dialog } from '../../components/dialog';
import { AccountField, CourierField } from '../../components/choices';
import { Notice } from '../../components/ui';
import { useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { toMinor } from '../../lib/money';
import {
  finOfficeCashEvidence,
  finOfficeCashOverview,
  finOfficeCashRecords,
  type OfficeCashOverview,
  type OfficeCashRecord,
} from '../../server/finance.functions';

const TYPES = [
  'BANK_DEPOSIT',
  'OFFICE_COUNT',
  'SHORTAGE_RESOLUTION',
  'OVERAGE_RETURN',
  'DEBT_REPAYMENT',
  'SHORTAGE_PAYMENT',
  'EXTRA_CASH',
  'EXTRA_CASH_RETURN',
  'COMPANY_TRANSFER',
  'BANK_CHARGE',
  'REVERSAL',
] as const;
type RecordType = (typeof TYPES)[number];
const STATUSES = ['PROPOSED', 'CONFIRMED', 'REJECTED'] as const;

/** What the new-record form is about: a type, and the record or difference it completes. */
interface Draft {
  type: RecordType;
  parentId?: string;
  discrepancyId?: string;
  /** What the form is about, in words. */
  about?: string;
}

/** The types a person starts from the form; the others start from the row they complete. */
const STARTABLE: readonly RecordType[] = [
  'BANK_DEPOSIT',
  'OFFICE_COUNT',
  'DEBT_REPAYMENT',
  'EXTRA_CASH',
  'COMPANY_TRANSFER',
  'BANK_CHARGE',
];
const FLOW: Partial<Record<RecordType, keyof OfficeCashOverview['enabled']>> = {
  BANK_DEPOSIT: 'bankDeposits',
  OFFICE_COUNT: 'officeCounts',
  DEBT_REPAYMENT: 'debtRepayments',
  EXTRA_CASH: 'extraCash',
  COMPANY_TRANSFER: 'companyTransfers',
  BANK_CHARGE: 'bankCharges',
};

export const Route = createFileRoute('/_authed/finance/office-cash')({
  validateSearch: z.object({
    marketId: z.uuid().optional(),
    type: z.enum(TYPES).optional(),
    status: z.enum(STATUSES).optional(),
  }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'accounting.read')) throw redirect({ to: '/' });
  },
  component: OfficeCashPage,
});

function OfficeCashPage() {
  const t = useT();
  const o = t.officeCash;
  const search = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const { marketId } = useMarketChoice(search.marketId);
  const overviewFn = useServerFn(finOfficeCashOverview);
  const overview = useFinReport(
    ['office-cash-overview', marketId],
    () => overviewFn({ data: { marketId: marketId as string } }),
    Boolean(marketId),
  );
  const [draft, setDraft] = useState<Draft | null>(null);
  const [sent, setSent] = useState(false);
  const mayRecord = hasPermission(profile, 'office_cash.record');
  const start = (next: Draft) => {
    setSent(false);
    setDraft(next);
  };
  return (
    <div className="space-y-5">
      <Card title={o.title}>
        <p className="mb-3 ws-body-sm text-text-muted">{o.intro}</p>
        <MarketSelect
          value={marketId}
          onChange={(id) => {
            setDraft(null);
            void navigate({ search: (now) => ({ ...now, marketId: id }) });
          }}
        />
        {!marketId && <p className="ws-body-sm text-text-muted">{o.marketFirst}</p>}
        {marketId && <ReportState report={overview} />}
      </Card>
      {marketId && overview.data && (
        <>
          <Overview data={overview.data} mayRecord={mayRecord} onStart={start} />
          {sent && <Notice data-testid="office-cash-sent">{o.sent}</Notice>}
          {mayRecord &&
            (draft ? (
              <RecordForm
                key={`${draft.type}-${draft.parentId ?? draft.discrepancyId ?? ''}`}
                marketId={marketId}
                draft={draft}
                enabled={overview.data.enabled}
                onType={(type) => setDraft({ type })}
                onClose={() => setDraft(null)}
                onSent={() => {
                  setDraft(null);
                  setSent(true);
                }}
              />
            ) : (
              <Button data-testid="office-cash-new" onClick={() => start({ type: 'BANK_DEPOSIT' })}>
                {o.newButton}
              </Button>
            ))}
          <Records marketId={marketId} onStart={start} />
        </>
      )}
    </div>
  );
}

function Overview({
  data,
  mayRecord,
  onStart,
}: {
  data: OfficeCashOverview;
  mayRecord: boolean;
  onStart: (draft: Draft) => void;
}) {
  const t = useT();
  const o = t.officeCash;
  const money = (minor: string) => <Money minor={minor} currency={data.currency} />;
  const anyFlow = Object.values(data.enabled).some(Boolean);
  return (
    <>
      {!data.approvedForThisEnvironment && <Notice>{o.notApproved}</Notice>}
      {!anyFlow && <Notice data-testid="office-cash-off">{o.noFlows}</Notice>}
      <Card title={o.balancesTitle}>
        <p className="mb-3 ws-caption text-text-muted">
          {data.bankName ? o.bank(data.bankName) : o.noBank}
        </p>
        <dl className="grid gap-3 sm:grid-cols-4" data-testid="office-cash-balances">
          {(Object.keys(o.balances) as (keyof typeof o.balances)[]).map((key) => (
            <div key={key}>
              <dt className="ws-caption text-text-muted">{o.balances[key]}</dt>
              <dd className="ws-body-sm" data-testid={`balance-${key}`}>
                {money(data.balances[key])}
              </dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card title={o.limitTitle}>
        <dl className="grid gap-3 sm:grid-cols-3" data-testid="office-cash-limit">
          {(Object.keys(o.limit) as (keyof typeof o.limit)[]).map((key) => (
            <div key={key}>
              <dt className="ws-caption text-text-muted">{o.limit[key]}</dt>
              <dd className="ws-body-sm" data-testid={`limit-${key}`}>
                {money(data.transferLimit[key])}
              </dd>
            </div>
          ))}
        </dl>
        <p className="ws-caption text-text-muted">{o.limitNote}</p>
      </Card>
      <Card title={o.shortagesTitle}>
        {data.shortages.length === 0 && <p className="ws-body-sm text-text-muted">{o.none}</p>}
        <ul data-testid="office-cash-shortages">
          {data.shortages.map((s) => (
            <li key={s.recordId} className="flex flex-wrap items-center gap-3 py-1 ws-body-sm">
              <span>{o.types[s.type]}</span>
              {money(s.amountMinor)}
              {mayRecord && (
                <Button
                  variant="ghost"
                  onClick={() =>
                    onStart({
                      type: 'SHORTAGE_RESOLUTION',
                      parentId: s.recordId,
                      about: o.types[s.type],
                    })
                  }
                >
                  {o.review}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <Card title={o.heldTitle}>
        {data.held.length === 0 && <p className="ws-body-sm text-text-muted">{o.none}</p>}
        <ul data-testid="office-cash-held">
          {data.held.map((h) => (
            <li key={h.recordId} className="flex flex-wrap items-center gap-3 py-1 ws-body-sm">
              <span>{o.types[h.type]}</span>
              {h.courierName && <span>{h.courierName}</span>}
              {money(h.remainingMinor)}
              {mayRecord && (
                <Button
                  variant="ghost"
                  onClick={() =>
                    onStart({
                      type: h.type === 'EXTRA_CASH' ? 'EXTRA_CASH_RETURN' : 'OVERAGE_RETURN',
                      parentId: h.recordId,
                      about: h.courierName ?? o.types[h.type],
                    })
                  }
                >
                  {o.payOut}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <Card title={o.courierTitle}>
        {data.courierShortages.length === 0 && (
          <p className="ws-body-sm text-text-muted">{o.none}</p>
        )}
        <ul data-testid="office-cash-courier-shortages">
          {data.courierShortages.map((s) => (
            <li key={s.discrepancyId} className="flex flex-wrap items-center gap-3 py-1 ws-body-sm">
              <span>{s.courierName}</span>
              {money(s.remainingMinor)}
              {mayRecord && data.enabled.shortagePayments && (
                <Button
                  variant="ghost"
                  onClick={() =>
                    onStart({
                      type: 'SHORTAGE_PAYMENT',
                      discrepancyId: s.discrepancyId,
                      about: s.courierName ?? undefined,
                    })
                  }
                >
                  {o.bring}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}

function RecordForm({
  marketId,
  draft,
  enabled,
  onType,
  onClose,
  onSent,
}: {
  marketId: string;
  draft: Draft;
  enabled: OfficeCashOverview['enabled'];
  onType: (type: RecordType) => void;
  onClose: () => void;
  onSent: () => void;
}) {
  const t = useT();
  const o = t.officeCash;
  const money = useMarketMoney(marketId);
  const act = useFinanceAct(onSent);
  const [amount, setAmount] = useState('');
  const [courierId, setCourierId] = useState<string | undefined>();
  const [employeeId, setEmployeeId] = useState<string | undefined>();
  const [resolution, setResolution] = useState<'LOSS' | 'EMPLOYEE_DEBT'>('LOSS');
  const [direction, setDirection] = useState<'OUT' | 'IN'>('OUT');
  const [moneyPlace, setMoneyPlace] = useState<'OFFICE' | 'BANK'>('BANK');
  const [bankReference, setBankReference] = useState('');
  const [beneficiary, setBeneficiary] = useState('');
  const [reason, setReason] = useState('');
  const [evidenceFileId, setEvidenceFileId] = useState<string | null>(null);
  const [localError, setLocalError] = useState('');

  const { type } = draft;
  const startable = STARTABLE.includes(type);
  const counted = type === 'OFFICE_COUNT';
  const resolving = type === 'SHORTAGE_RESOLUTION';
  const reversal = type === 'REVERSAL';
  const hasAmount = !counted && !resolving && !reversal;
  const needsCourier = type === 'DEBT_REPAYMENT' || type === 'EXTRA_CASH';
  const paidOut = type === 'OVERAGE_RETURN' || type === 'EXTRA_CASH_RETURN';
  const transfer = type === 'COMPANY_TRANSFER';
  const needsReference = transfer || type === 'BANK_CHARGE';
  const debt = resolving && resolution === 'EMPLOYEE_DEBT';
  const needsEvidence = paidOut || needsReference || debt;

  const submit = () => {
    setLocalError('');
    const body: Record<string, unknown> = { type, marketId, reason: reason.trim() };
    if (reason.trim().length < 3) return setLocalError(o.missing);
    if (hasAmount || counted) {
      const minor = money ? toMinor(amount, money.exponent) : null;
      if (minor === null || (hasAmount && minor === '0')) return setLocalError(o.badAmount);
      body[counted ? 'countedMinor' : 'amountMinor'] = minor;
    }
    if (needsCourier) {
      if (!courierId) return setLocalError(o.missing);
      body.courierId = courierId;
    }
    if (draft.parentId) body.parentId = draft.parentId;
    if (draft.discrepancyId) body.discrepancyId = draft.discrepancyId;
    if (resolving) {
      body.resolution = resolution;
      if (debt) {
        if (!employeeId) return setLocalError(o.missing);
        body.employeeId = employeeId;
      }
    }
    if (paidOut) {
      if (beneficiary.trim().length < 3) return setLocalError(o.missing);
      body.beneficiary = beneficiary.trim();
    }
    if (needsReference) {
      if (bankReference.trim().length < 3) return setLocalError(o.missing);
      body.bankReference = bankReference.trim();
    }
    if (transfer) {
      body.direction = direction;
      body.moneyPlace = moneyPlace;
    }
    if (needsEvidence && !evidenceFileId) return setLocalError(t.finance.evidence.required);
    if (evidenceFileId) body.evidenceFileId = evidenceFileId;
    act.run('officeCash.propose', undefined, body);
  };

  return (
    <Card title={reversal ? o.reverseTitle : startable ? o.newTitle : o.types[type]}>
      <form
        className="grid gap-3 sm:grid-cols-2"
        data-testid="office-cash-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {startable ? (
          <label className="ws-field">
            <span className="ws-field__label">{o.type}</span>
            <select
              className="ws-input"
              data-testid="office-cash-type"
              value={type}
              onChange={(e) => onType(e.target.value as RecordType)}
            >
              {STARTABLE.map((k) => (
                <option key={k} value={k} disabled={!enabled[FLOW[k]!]}>
                  {o.types[k]}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="ws-body-sm sm:col-span-2">{draft.about}</p>
        )}
        {needsCourier && (
          <CourierField
            marketId={marketId}
            value={courierId}
            onChange={setCourierId}
            data-testid="office-cash-courier"
          />
        )}
        {(hasAmount || counted) && (
          <TextField
            label={`${counted ? o.counted : o.amount}${money ? ` (${money.currency})` : ''}`}
            inputMode="decimal"
            dir="ltr"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            data-testid="office-cash-amount"
          />
        )}
        {resolving && (
          <label className="ws-field">
            <span className="ws-field__label">{o.resolution}</span>
            <select
              className="ws-input"
              data-testid="office-cash-resolution"
              value={resolution}
              onChange={(e) => setResolution(e.target.value as 'LOSS' | 'EMPLOYEE_DEBT')}
            >
              <option value="LOSS">{o.resolutions.LOSS}</option>
              <option value="EMPLOYEE_DEBT">{o.resolutions.EMPLOYEE_DEBT}</option>
            </select>
          </label>
        )}
        {debt && (
          <div className="space-y-1">
            <AccountField
              role="STAFF"
              value={employeeId}
              onChange={setEmployeeId}
              data-testid="office-cash-employee"
            />
            <p className="ws-caption text-text-muted">{o.employeeNote}</p>
          </div>
        )}
        {transfer && (
          <>
            <label className="ws-field">
              <span className="ws-field__label">{o.direction}</span>
              <select
                className="ws-input"
                data-testid="office-cash-direction"
                value={direction}
                onChange={(e) => setDirection(e.target.value as 'OUT' | 'IN')}
              >
                <option value="OUT">{o.directions.OUT}</option>
                <option value="IN">{o.directions.IN}</option>
              </select>
            </label>
            <label className="ws-field">
              <span className="ws-field__label">{o.place}</span>
              <select
                className="ws-input"
                data-testid="office-cash-place"
                value={moneyPlace}
                onChange={(e) => setMoneyPlace(e.target.value as 'OFFICE' | 'BANK')}
              >
                <option value="BANK">{o.places.BANK}</option>
                <option value="OFFICE">{o.places.OFFICE}</option>
              </select>
            </label>
          </>
        )}
        {paidOut && (
          <TextField
            label={o.beneficiary}
            value={beneficiary}
            maxLength={200}
            onChange={(e) => setBeneficiary(e.target.value)}
            data-testid="office-cash-beneficiary"
          />
        )}
        {needsReference && (
          <TextField
            label={o.reference}
            dir="ltr"
            value={bankReference}
            maxLength={100}
            onChange={(e) => setBankReference(e.target.value)}
            data-testid="office-cash-reference"
          />
        )}
        <div className="space-y-3 sm:col-span-2">
          {type === 'EXTRA_CASH' && <p className="ws-caption text-text-muted">{o.extraNote}</p>}
          <TextField
            label={o.reason}
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            data-testid="office-cash-reason"
          />
          <EvidenceUpload
            purpose="OFFICE_CASH_EVIDENCE"
            required={needsEvidence}
            onChange={setEvidenceFileId}
          />
        </div>
        {(localError || act.error) && (
          <div className="sm:col-span-2">
            <Alert>{localError || act.error}</Alert>
          </div>
        )}
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" disabled={act.pending} data-testid="office-cash-submit">
            {t.finance.common.send}
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t.finance.common.cancel}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function Records({ marketId, onStart }: { marketId: string; onStart: (draft: Draft) => void }) {
  const t = useT();
  const o = t.officeCash;
  const search = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const fetchFn = useServerFn(finOfficeCashRecords);
  const list = useFinList(['office-cash-records', marketId, search.type, search.status], (cursor) =>
    fetchFn({
      data: {
        marketId,
        type: search.type,
        status: search.status,
        ...(cursor ? { cursor } : {}),
      },
    }),
  );
  const filter = (key: 'type' | 'status', values: readonly string[], all: string) => (
    <label className="ws-field">
      <span className="ws-field__label">{key === 'type' ? o.type : t.finance.common.status}</span>
      <select
        className="ws-input"
        data-testid={`office-cash-filter-${key}`}
        value={search[key] ?? ''}
        onChange={(e) =>
          void navigate({
            search: (now) => ({ ...now, [key]: e.target.value || undefined }) as typeof now,
          })
        }
      >
        <option value="">{all}</option>
        {values.map((v) => (
          <option key={v} value={v}>
            {key === 'type' ? o.types[v] : o.status[v]}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <Card title={o.recordsTitle}>
      <div className="grid gap-3 sm:grid-cols-2">
        {filter('type', TYPES, o.allTypes)}
        {filter('status', STATUSES, t.finance.common.allStatuses)}
      </div>
      <div className="overflow-x-auto">
        <table className="ws-table" data-testid="office-cash-table">
          <thead>
            <tr>
              <th>{o.type}</th>
              <th>{o.details}</th>
              <th className="ws-end">{o.amount}</th>
              <th>{t.finance.common.status}</th>
              <th>{o.recordedBy}</th>
              <th>{t.finance.statements.actions}</th>
            </tr>
          </thead>
          <tbody>
            {list.items.map((r) => (
              <tr key={r.id} data-testid={`office-cash-${r.id}`} data-type={r.type}>
                <td className="min-w-40">
                  <div>{o.types[r.type]}</div>
                  <div className="max-w-xs ws-caption text-text-muted">{r.reason}</div>
                </td>
                <td className="min-w-52 ws-caption">
                  <Details record={r} />
                </td>
                <td className="ws-end whitespace-nowrap">
                  <Money minor={r.amountMinor} currency={r.currency} />
                </td>
                <td>
                  <StatusBadge status={r.status} label={o.status[r.status] ?? r.status} />
                  {r.reversed && <div className="ws-caption text-warning">{o.reversed}</div>}
                  {r.rejectReason && <div className="ws-caption text-danger">{r.rejectReason}</div>}
                </td>
                <td>
                  <Actor id={r.proposedBy} viewerId={profile.id} />
                </td>
                <td>
                  <RowActions record={r} onStart={onStart} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ListState list={list} empty={o.empty} />
    </Card>
  );
}

function Details({ record: r }: { record: OfficeCashRecord }) {
  const t = useT();
  const o = t.officeCash;
  const sum = (label: string, minor: string | null) =>
    minor !== null && (
      <div>
        {label}: <Money minor={minor} currency={r.currency} />
      </div>
    );
  return (
    <>
      {r.courierName && <div>{r.courierName}</div>}
      {r.employeeName && <div>{r.employeeName}</div>}
      {sum(o.counted, r.countedMinor)}
      {sum(o.book, r.bookMinor)}
      {sum(o.received, r.bankReceivedMinor)}
      {sum(o.returned, r.returnedMinor)}
      {r.resolution && <div>{o.resolutions[r.resolution]}</div>}
      {r.direction && <div>{o.directions[r.direction]}</div>}
      {r.moneyPlace && <div>{o.places[r.moneyPlace]}</div>}
      {r.bankName && <div>{r.bankName}</div>}
      {r.bankReference && (
        <div>
          {o.reference}: <bdi dir="ltr">{r.bankReference}</bdi>
        </div>
      )}
      {r.beneficiary && (
        <div>
          {o.beneficiary}: {r.beneficiary}
        </div>
      )}
      {r.parentType && <div>{o.types[r.parentType]}</div>}
      {r.hasEvidence && <EvidenceLink id={r.id} which="PROPOSAL" label={o.evidence} />}
      {r.hasDecisionEvidence && <EvidenceLink id={r.id} which="DECISION" label={o.bankEvidence} />}
    </>
  );
}

function EvidenceLink({
  id,
  which,
  label,
}: {
  id: string;
  which: 'PROPOSAL' | 'DECISION';
  label: string;
}) {
  const t = useT();
  const fetchFn = useServerFn(finOfficeCashEvidence);
  const [failed, setFailed] = useState(false);
  return (
    <div>
      <button
        type="button"
        className="link"
        onClick={async () => {
          setFailed(false);
          const link = await fetchFn({ data: { recordId: id, which } });
          if (link.ok) window.open(link.value.url, '_blank', 'noopener');
          else setFailed(true);
        }}
      >
        {label}
      </button>
      {failed && <span className="ws-caption text-danger"> {t.finance.evidence.failed}</span>}
    </div>
  );
}

function RowActions({
  record: r,
  onStart,
}: {
  record: OfficeCashRecord;
  onStart: (draft: Draft) => void;
}) {
  const t = useT();
  const o = t.officeCash;
  const { profile } = Route.useRouteContext();
  const [open, setOpen] = useState<'confirm' | 'reject' | null>(null);
  const mayApprove = hasPermission(profile, 'office_cash.approve');
  if (r.status === 'CONFIRMED') {
    const reversible = r.type !== 'REVERSAL' && !r.reversed && r.amountMinor !== '0';
    return reversible && hasPermission(profile, 'office_cash.record') ? (
      <Button
        variant="ghost"
        data-testid="office-cash-reverse"
        onClick={() => onStart({ type: 'REVERSAL', parentId: r.id, about: o.types[r.type] })}
      >
        {o.reverse}
      </Button>
    ) : null;
  }
  if (r.status !== 'PROPOSED' || !mayApprove) return null;
  if ([r.proposedBy, r.courierId, r.employeeId].includes(profile.id)) {
    return (
      <p
        role="note"
        className="max-w-xs ws-caption text-warning"
        data-testid="office-cash-four-eyes"
      >
        {o.fourEyes}
      </p>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {open && (
        <Dialog
          kind="box"
          label={`${open === 'confirm' ? o.confirm : o.reject}: ${o.types[r.type]}`}
          onClose={() => setOpen(null)}
        >
          <Decision record={r} action={open} onClose={() => setOpen(null)} />
        </Dialog>
      )}
      <Button data-testid="office-cash-confirm" onClick={() => setOpen('confirm')}>
        {o.confirm}
      </Button>
      {r.type !== 'BANK_DEPOSIT' && (
        <Button variant="ghost" data-testid="office-cash-reject" onClick={() => setOpen('reject')}>
          {o.reject}
        </Button>
      )}
    </div>
  );
}

function Decision({
  record: r,
  action,
  onClose,
}: {
  record: OfficeCashRecord;
  action: 'confirm' | 'reject';
  onClose: () => void;
}) {
  const t = useT();
  const o = t.officeCash;
  const money = useMarketMoney(r.marketId);
  const act = useFinanceAct(onClose);
  const [received, setReceived] = useState('');
  const [returned, setReturned] = useState('');
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const [evidenceFileId, setEvidenceFileId] = useState<string | null>(null);
  const [localError, setLocalError] = useState('');
  const deposit = action === 'confirm' && r.type === 'BANK_DEPOSIT';
  const submit = () => {
    setLocalError('');
    const body: Record<string, unknown> = { expectedVersion: r.version };
    if (action === 'reject') {
      if (reason.trim().length < 3) return setLocalError(o.missing);
      body.reason = reason.trim();
    }
    if (deposit) {
      const inBank = money ? toMinor(received, money.exponent) : null;
      const back = money ? toMinor(returned || '0', money.exponent) : null;
      if (inBank === null || back === null) return setLocalError(o.badAmount);
      if (reference.trim().length < 3) return setLocalError(o.missing);
      if (!evidenceFileId) return setLocalError(t.finance.evidence.required);
      body.bankReceivedMinor = inBank;
      body.returnedMinor = back;
      body.bankReference = reference.trim();
      body.evidenceFileId = evidenceFileId;
    }
    act.run(`officeCash.${action}`, r.id, body);
  };
  return (
    <form
      className="space-y-3 p-4"
      data-testid={`office-cash-${action}-form`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="ws-body-sm font-medium">
        {action === 'confirm' ? o.confirm : o.reject}: {o.types[r.type]}{' '}
        <Money minor={r.amountMinor} currency={r.currency} />
      </p>
      {action === 'reject' && (
        <TextField label={o.reason} value={reason} onChange={(e) => setReason(e.target.value)} />
      )}
      {deposit && (
        <>
          <TextField
            label={o.received}
            inputMode="decimal"
            dir="ltr"
            value={received}
            onChange={(e) => setReceived(e.target.value)}
            data-testid="office-cash-received"
          />
          <TextField
            label={o.returned}
            inputMode="decimal"
            dir="ltr"
            value={returned}
            onChange={(e) => setReturned(e.target.value)}
            data-testid="office-cash-returned"
          />
          <TextField
            label={o.reference}
            dir="ltr"
            value={reference}
            maxLength={100}
            onChange={(e) => setReference(e.target.value)}
            data-testid="office-cash-bank-reference"
          />
          <EvidenceUpload purpose="OFFICE_CASH_EVIDENCE" required onChange={setEvidenceFileId} />
        </>
      )}
      {(localError || act.error) && <Alert>{localError || act.error}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" disabled={act.pending} data-testid="office-cash-decide">
          {t.finance.common.send}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t.finance.common.cancel}
        </Button>
      </div>
    </form>
  );
}
