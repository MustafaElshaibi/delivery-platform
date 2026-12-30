import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { hasPermission } from '../lib/permissions';
import {
  type Claim,
  CLAIM_RESULTS,
  claimDecide,
  type ClaimProposal,
  claimPhotoLink,
  claimPropose,
  claimReplacementOutcome,
  claimReviewDecide,
  claimReviewPropose,
  COURIER_FINDINGS,
} from '../server/claims.functions';
import { Actor, Field, Money, StatusBadge } from './finance';
import { ActionPanel, OrderRef, useRefundAct, When } from './refunds';
import { Alert, Button, CheckField, SelectField, TextArea } from './ui';

type Profile = { id: string; permissions: string[] };

const tone = (status: string) =>
  status === 'DECIDED' || status === 'REPLACED' ? 'CONFIRMED' : 'PENDING';

/** One claim: what was reported, what was answered, and the steps staff may take. */
export function ClaimCard({ claim, viewer }: { claim: Claim; viewer: Profile }) {
  const t = useT();
  const c = t.claims;
  const ar = useLocale() === 'ar';
  const money = (minor: string) => <Money minor={minor} currency={claim.currency} />;
  const open = claim.proposals.find((p) => p.status === 'PROPOSED');
  return (
    <li className="space-y-3 py-4" data-testid={`claim-${claim.id}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 ws-body-sm">
        <StatusBadge status={tone(claim.status)} label={c.status[claim.status] ?? claim.status} />
        <span className="font-medium">{c.kind[claim.kind] ?? claim.kind}</span>
        <span>
          {c.order}{' '}
          <OrderRef orderId={claim.orderId} orderNumber={claim.orderNumber} viewer={viewer} />
        </span>
        <span>
          {c.store}: {claim.storeName}
        </span>
        <When at={claim.createdAt} />
      </div>
      <div className="ws-body-sm">
        <p className="ws-caption text-text-muted">{c.items}</p>
        <ul>
          {claim.items.map((item) => (
            <li key={item.orderItemId} className="flex flex-wrap gap-x-3">
              <span>
                {item.quantity} × {(ar && item.nameAr) || item.name}
                {item.variantName ? ` (${item.variantName})` : ''}
              </span>
              {money(item.amountMinor)}
            </li>
          ))}
        </ul>
      </div>
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        <Field label={c.itemsTotal}>{money(claim.itemsMinor)}</Field>
        {claim.wholeOrder && <Field label={c.deliveryFee}>{money(claim.deliveryFeeMinor)}</Field>}
        {claim.note && <Field label={c.note}>{claim.note}</Field>}
        <Field label={c.storeAnswer}>
          <Answer answer={claim.storeAnswer} />
        </Field>
        <Field label={c.courierAnswer}>
          {claim.courierId ? <Answer answer={claim.courierAnswer} /> : c.noCourier}
        </Field>
        <Field label={c.answersDue}>
          <When at={claim.answersDueAt} />
        </Field>
      </dl>
      {claim.ownCourier && <p className="ws-caption text-text-muted">{c.ownCourier}</p>}
      <Photo claimId={claim.id} />
      <Replacement claim={claim} viewer={viewer} />
      {claim.proposals.length > 0 && (
        <div>
          <p className="ws-caption text-text-muted">{c.proposal.title}</p>
          <ul className="space-y-2">
            {claim.proposals.map((p) => (
              <Proposal key={p.id} proposal={p} claim={claim} viewer={viewer} />
            ))}
          </ul>
        </div>
      )}
      {claim.status === 'OPEN' && !claim.readyToPropose && (
        <p className="ws-caption text-text-muted">{c.waiting}</p>
      )}
      {!open &&
        hasPermission(viewer, 'refunds.propose') &&
        (claim.readyToPropose || claim.status === 'REPLACEMENT_OFFERED') && (
          <Propose claim={claim} />
        )}
      {claim.refundState && (
        <p className="ws-body-sm">
          {c.refund[claim.refundState]}{' '}
          <Link to="/finance/refunds" search={{ orderId: claim.orderId }} className="link">
            {c.payIt}
          </Link>
        </p>
      )}
      <Review claim={claim} viewer={viewer} />
    </li>
  );
}

function Answer({ answer }: { answer: Claim['storeAnswer'] }) {
  const t = useT();
  if (!answer) return <span>{t.claims.noAnswer}</span>;
  return (
    <span>
      {t.claims.response[answer.response]}
      {answer.note ? ` — ${answer.note}` : ''}
    </span>
  );
}

function Photo({ claimId }: { claimId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const linkFn = useServerFn(claimPhotoLink);
  const open = useMutation({
    mutationFn: () => linkFn({ data: { claimId } }),
    onSuccess: (result) => {
      if (result.ok) window.open(result.value.url, '_blank', 'noopener');
    },
  });
  return (
    <div className="space-y-1">
      <Button type="button" variant="ghost" disabled={open.isPending} onClick={() => open.mutate()}>
        {t.claims.photo}
      </Button>
      {open.data && !open.data.ok && <Alert>{describe(open.data.error)}</Alert>}
    </div>
  );
}

function Replacement({ claim, viewer }: { claim: Claim; viewer: Profile }) {
  const t = useT();
  const r = t.claims.replacement;
  const fn = useServerFn(claimReplacementOutcome);
  const [delivered, setDelivered] = useState(false);
  const [note, setNote] = useState('');
  const act = useRefundAct(
    'claim.replacement',
    (input: { claimId: string; delivered: boolean; note: string }) => fn({ data: input }),
  );
  const offer = claim.replacement;
  if (!offer) return null;
  const state = offer.outcome
    ? r[offer.outcome as 'DELIVERED' | 'NOT_DELIVERED' | 'WITHDRAWN']
    : offer.accepted === null
      ? r.waitingCustomer
      : offer.accepted
        ? r.accepted
        : r.declined;
  return (
    <div className="space-y-1 ws-body-sm">
      <p>
        {r.title}: {state}
        {offer.note ? ` — ${offer.note}` : ''}
      </p>
      <p className="ws-caption text-text-muted">{r.second}</p>
      {claim.status === 'REPLACEMENT_ACCEPTED' && hasPermission(viewer, 'refunds.propose') && (
        <ActionPanel
          id={`replacement-${claim.id}`}
          label={r.record}
          submitLabel={r.record}
          busy={act.busy}
          error={act.error}
          onSubmit={() => {
            if (note.trim().length < 3) return t.claims.replacement.how;
            act.run({ claimId: claim.id, delivered, note: note.trim() });
          }}
        >
          <CheckField
            label={r.delivered}
            checked={delivered}
            onChange={(e) => setDelivered(e.target.checked)}
          />
          <TextArea label={r.how} value={note} onChange={(e) => setNote(e.target.value)} />
        </ActionPanel>
      )}
    </div>
  );
}

function Propose({ claim }: { claim: Claim }) {
  const t = useT();
  const p = t.claims.propose;
  const fn = useServerFn(claimPropose);
  const [result, setResult] = useState<(typeof CLAIM_RESULTS)[number]>('STORE_AT_FAULT');
  const [goodwill, setGoodwill] = useState(false);
  const [note, setNote] = useState('');
  const act = useRefundAct(
    'claim.propose',
    (
      input: {
        claimId: string;
        result: (typeof CLAIM_RESULTS)[number];
        goodwill?: boolean;
        note: string;
      },
      idempotencyKey,
    ) => fn({ data: { ...input, idempotencyKey } }),
    () => p.done,
  );
  return (
    <ActionPanel
      id={`propose-${claim.id}`}
      label={p.button}
      help={p.help}
      submitLabel={p.submit}
      busy={act.busy}
      error={act.error}
      onSubmit={() => {
        if (note.trim().length < 3) return p.note;
        act.run({
          claimId: claim.id,
          result,
          ...(result === 'CAUSE_UNKNOWN' ? { goodwill } : {}),
          note: note.trim(),
        });
      }}
    >
      <SelectField
        label={p.result}
        value={result}
        onChange={(e) => setResult(e.target.value as typeof result)}
      >
        {CLAIM_RESULTS.map((code) => (
          <option key={code} value={code}>
            {t.claims.result[code]}
          </option>
        ))}
      </SelectField>
      {result === 'CAUSE_UNKNOWN' && !claim.ownCourier && (
        <CheckField
          label={p.goodwill}
          checked={goodwill}
          onChange={(e) => setGoodwill(e.target.checked)}
        />
      )}
      <TextArea label={p.note} value={note} onChange={(e) => setNote(e.target.value)} />
    </ActionPanel>
  );
}

function Proposal({
  proposal,
  claim,
  viewer,
}: {
  proposal: ClaimProposal;
  claim: Claim;
  viewer: Profile;
}) {
  const t = useT();
  const p = t.claims.proposal;
  const money = (minor: string) => <Money minor={minor} currency={claim.currency} />;
  const mine = proposal.proposedBy === viewer.id;
  const open = proposal.status === 'PROPOSED';
  return (
    <li className="space-y-2 rounded-control border border-border p-3">
      <p className="ws-body-sm font-medium">
        {t.claims.result[proposal.result]} · {p.status[proposal.status]}
      </p>
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        <Field label={p.refund}>{money(proposal.amountMinor)}</Field>
        {proposal.merchantDebitMinor !== '0' && (
          <Field label={p.storePays}>{money(proposal.merchantDebitMinor)}</Field>
        )}
        {proposal.commissionMinor !== '0' && (
          <Field label={p.commission}>{money(proposal.commissionMinor)}</Field>
        )}
        {proposal.expenseMinor !== '0' && (
          <Field label={p.platformPays}>{money(proposal.expenseMinor)}</Field>
        )}
        <Field label={p.by}>
          <Actor id={proposal.proposedBy} viewerId={viewer.id} />
        </Field>
        {proposal.decidedBy && (
          <Field label={p.decidedBy}>
            <Actor id={proposal.decidedBy} viewerId={viewer.id} />
          </Field>
        )}
      </dl>
      <p className="ws-body-sm">{proposal.note}</p>
      {proposal.decisionNote && <p className="ws-body-sm">{proposal.decisionNote}</p>}
      {open && !mine && hasPermission(viewer, 'refunds.approve') && (
        <div className="flex flex-wrap gap-2">
          <Decide proposalId={proposal.id} decision="approve" />
          <Decide proposalId={proposal.id} decision="reject" />
        </div>
      )}
      {open && mine && hasPermission(viewer, 'refunds.propose') && (
        <Decide proposalId={proposal.id} decision="withdraw" />
      )}
    </li>
  );
}

function Decide({
  proposalId,
  decision,
}: {
  proposalId: string;
  decision: 'approve' | 'reject' | 'withdraw';
}) {
  const t = useT();
  const p = t.claims.proposal;
  const fn = useServerFn(claimDecide);
  const [note, setNote] = useState('');
  const act = useRefundAct(
    `claim.${decision}`,
    (
      input: { proposalId: string; decision: 'approve' | 'reject' | 'withdraw'; note?: string },
      idempotencyKey,
    ) => fn({ data: { ...input, idempotencyKey } }),
    () => ({ approve: p.approved, reject: p.rejected, withdraw: p.withdrawn })[decision],
  );
  const label = { approve: p.approve, reject: p.reject, withdraw: p.withdraw }[decision];
  return (
    <ActionPanel
      id={`${decision}-${proposalId}`}
      label={label}
      {...(decision === 'approve' ? { help: p.approveHelp } : {})}
      danger={decision === 'reject'}
      submitLabel={label}
      busy={act.busy}
      error={act.error}
      onSubmit={() => {
        if (decision === 'reject' && note.trim().length < 3) return p.reason;
        act.run({ proposalId, decision, ...(note.trim() ? { note: note.trim() } : {}) });
      }}
    >
      {decision === 'reject' && (
        <TextArea label={p.reason} value={note} onChange={(e) => setNote(e.target.value)} />
      )}
    </ActionPanel>
  );
}

function Review({ claim, viewer }: { claim: Claim; viewer: Profile }) {
  const t = useT();
  const r = t.claims.review;
  const proposeFn = useServerFn(claimReviewPropose);
  const decideFn = useServerFn(claimReviewDecide);
  const [finding, setFinding] = useState<(typeof COURIER_FINDINGS)[number]>('AT_FAULT');
  const [note, setNote] = useState('');
  const propose = useRefundAct(
    'claim.review',
    (input: { claimId: string; finding: (typeof COURIER_FINDINGS)[number]; note: string }) =>
      proposeFn({ data: input }),
  );
  const decide = useRefundAct(
    'claim.review.decide',
    (input: { reviewId: string; confirm: boolean }) => decideFn({ data: input }),
  );
  const applies =
    claim.courierId !== null &&
    !claim.ownCourier &&
    claim.proposals.some((p) => p.status === 'APPROVED' && p.result === 'PLATFORM_AT_FAULT');
  if (!applies) return null;
  const may = hasPermission(viewer, 'deliveries.manage');
  const live = claim.courierReviews.some((x) => x.status !== 'REJECTED');
  return (
    <div className="space-y-2 ws-body-sm">
      <p className="font-medium">{r.title}</p>
      <p className="ws-caption text-text-muted">{r.help}</p>
      {claim.courierReviews.map((review) => (
        <div key={review.id} className="flex flex-wrap items-center gap-3">
          <span>
            {r.finding[review.finding]} · {r.status[review.status]} — {review.note}
          </span>
          {may && review.status === 'PROPOSED' && review.proposedBy !== viewer.id && (
            <>
              <Button
                type="button"
                disabled={decide.busy}
                onClick={() => decide.run({ reviewId: review.id, confirm: true })}
              >
                {r.confirm}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={decide.busy}
                onClick={() => decide.run({ reviewId: review.id, confirm: false })}
              >
                {r.reject}
              </Button>
            </>
          )}
        </div>
      ))}
      {decide.error && <Alert>{decide.error}</Alert>}
      {may && !live && (
        <ActionPanel
          id={`review-${claim.id}`}
          label={r.propose}
          submitLabel={r.propose}
          busy={propose.busy}
          error={propose.error}
          onSubmit={() => {
            if (note.trim().length < 3) return r.note;
            propose.run({ claimId: claim.id, finding, note: note.trim() });
          }}
        >
          <SelectField
            label={r.title}
            value={finding}
            onChange={(e) => setFinding(e.target.value as typeof finding)}
          >
            {COURIER_FINDINGS.map((code) => (
              <option key={code} value={code}>
                {r.finding[code]}
              </option>
            ))}
          </SelectField>
          <TextArea label={r.note} value={note} onChange={(e) => setNote(e.target.value)} />
        </ActionPanel>
      )}
    </div>
  );
}
