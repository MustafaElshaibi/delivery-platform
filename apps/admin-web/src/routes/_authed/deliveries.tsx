import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { IncidentEvidencePanel } from '../../components/incident-evidence';
import { PlatformLegForm } from '../../components/platform-leg-form';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { formatAge, formatDistance, shortRef } from '../../lib/delivery-labels';
import { canGiveToPlatform, pickerFits } from '../../lib/delivery-leg';
import { formatMinor, toMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  assignableCouriers,
  assignDelivery,
  confirmHandover,
  listEscalated,
  listPendingHandovers,
  listIncidents,
  resolveIncident,
} from '../../server/deliveries.functions';

/**
 * Dispatch exceptions for Operations and Support (T-WEB-013): deliveries nobody accepted
 * (D-008 escalation) with manual assignment, and failed deliveries after pickup (D-009) to
 * resolve. The API re-checks eligibility under locks and audits every action.
 */
export const Route = createFileRoute('/_authed/deliveries')({
  // Navigation UX only: the API refuses every call without deliveries.manage.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'deliveries.manage')) throw redirect({ to: '/' });
  },
  component: DeliveriesPage,
});

type Escalated = components['schemas']['EscalatedDeliveryDto'];
type PendingHandover = components['schemas']['PendingHandoverDto'];
type Incident = components['schemas']['IncidentDto'];
type Resolution = 'RETURNED_TO_STORE' | 'DISPOSED' | 'LOST' | 'DELIVERED_LATER_BY_SUPPORT';
type Party = 'CUSTOMER' | 'COURIER' | 'MERCHANT' | 'PLATFORM' | 'UNDETERMINED';
const PARTIES: Party[] = ['UNDETERMINED', 'CUSTOMER', 'COURIER', 'MERCHANT', 'PLATFORM'];

/** Until live updates exist for the console. Operational lists are always refetched when shown. */
const REFRESH_MS = 15_000;
const LIVE = { staleTime: 0, refetchInterval: REFRESH_MS } as const;
const ESCALATED_KEY = ['admin-deliveries-escalated'];
const HANDOVERS_KEY = ['admin-deliveries-handover-pending'];
const incidentsKey = (status: 'OPEN' | 'RESOLVED') => ['admin-delivery-incidents', status];

const label = (map: Record<string, string>, code: string | null | undefined) =>
  code ? (map[code] ?? code) : '';

function DeliveriesPage() {
  const t = useT();
  const describe = useDescribeError();
  const escalatedFn = useServerFn(listEscalated);
  const escalated = useQuery({
    queryKey: ESCALATED_KEY,
    queryFn: () => escalatedFn(),
    ...LIVE,
  });
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.deliveries.title}</h1>
      <Card title={t.deliveries.waiting}>
        <p className="mb-4 text-sm text-slate-500">{t.deliveries.waitingIntro}</p>
        {notice?.ok && (
          <p role="status" className="mb-3 text-sm text-green-700">
            {notice.message}
          </p>
        )}
        {notice && !notice.ok && (
          <div className="mb-3">
            <Alert>{notice.message}</Alert>
          </div>
        )}
        {escalated.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {escalated.data && !escalated.data.ok && <Alert>{describe(escalated.data.error)}</Alert>}
        {escalated.data?.ok && escalated.data.value.length === 0 && (
          <p className="text-sm text-slate-500" data-testid="no-escalations">
            {t.deliveries.nothingWaiting}
          </p>
        )}
        {escalated.data?.ok && escalated.data.value.length > 0 && (
          <ul className="divide-y divide-slate-100" data-testid="escalated">
            {escalated.data.value.map((d) => (
              <EscalatedRow key={d.deliveryId} delivery={d} onResult={setNotice} />
            ))}
          </ul>
        )}
      </Card>
      <HandoversCard />
      <IncidentsCard />
    </div>
  );
}

/** D-025 support fallback: handovers waiting for the customer's code, locked first. */
function HandoversCard() {
  const t = useT();
  const describe = useDescribeError();
  const listFn = useServerFn(listPendingHandovers);
  const pending = useQuery({ queryKey: HANDOVERS_KEY, queryFn: () => listFn(), ...LIVE });
  const [done, setDone] = useState<string | null>(null);
  return (
    <Card title={t.deliveries.codes}>
      <p className="mb-4 text-sm text-slate-500">{t.deliveries.codesIntro}</p>
      {done && (
        <p role="status" className="mb-3 text-sm text-green-700">
          {done}
        </p>
      )}
      {pending.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
      {pending.data && !pending.data.ok && <Alert>{describe(pending.data.error)}</Alert>}
      {pending.data?.ok && pending.data.value.length === 0 && (
        <p className="text-sm text-slate-500" data-testid="no-handovers">
          {t.deliveries.noCodes}
        </p>
      )}
      {pending.data?.ok && pending.data.value.length > 0 && (
        <ul className="divide-y divide-slate-100" data-testid="handovers">
          {pending.data.value.map((h) => (
            <HandoverRow key={h.deliveryId} handover={h} onConfirmed={setDone} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function HandoverRow({
  handover,
  onConfirmed,
}: {
  handover: PendingHandover;
  onConfirmed: (message: string) => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const confirmFn = useServerFn(confirmHandover);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const confirm = useMutation({
    mutationFn: () => confirmFn({ data: { deliveryId: handover.deliveryId, reason } }),
    onSuccess: async (result) => {
      if (result.ok) onConfirmed(t.deliveries.handoverConfirmed(shortRef(handover.orderId)));
      await queryClient.invalidateQueries({ queryKey: HANDOVERS_KEY });
    },
  });
  return (
    <li className="space-y-3 py-4 text-sm" data-testid={`handover-${handover.orderId}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span dir="ltr" className="font-mono font-semibold">
          {shortRef(handover.orderId)}
        </span>
        <bdi>{handover.storeName}</bdi>
        <span
          data-status={handover.state}
          className={handover.state === 'LOCKED' ? 'text-red-700' : 'text-slate-600'}
        >
          {label(t.deliveries.codeState, handover.state)}
        </span>
        <span className="text-slate-600">{t.deliveries.attemptsLeft(handover.attemptsLeft)}</span>
        <Button variant="ghost" className="ms-auto" onClick={() => setOpen((v) => !v)}>
          {open ? t.common.close : t.deliveries.confirmHandover}
        </Button>
      </div>
      {open && (
        <form
          className="space-y-3 rounded-lg bg-slate-50 p-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            confirm.mutate();
          }}
        >
          <TextField
            label={t.deliveries.verification}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          {confirm.data && !confirm.data.ok && <Alert>{describe(confirm.data.error)}</Alert>}
          <Button
            type="submit"
            disabled={!hydrated || confirm.isPending || reason.trim().length < 3}
          >
            {t.deliveries.confirmHandover}
          </Button>
        </form>
      )}
    </li>
  );
}

function EscalatedRow({
  delivery,
  onResult,
}: {
  delivery: Escalated;
  onResult: (result: { ok: boolean; message: string }) => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  return (
    <li className="space-y-3 py-4 text-sm" data-testid={`escalated-${delivery.orderId}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span dir="ltr" className="font-mono font-semibold">
          {shortRef(delivery.orderId)}
        </span>
        <bdi>{delivery.storeName}</bdi>
        <span data-testid="delivery-leg" data-leg={delivery.leg} className="font-medium">
          {t.merchantCouriers.leg[delivery.leg] ?? delivery.leg}
        </span>
        <span className="text-slate-600">
          {delivery.searchingSince
            ? t.deliveries.searchingFor(formatAge(t, String(delivery.searchingSince)))
            : t.deliveries.notStarted}
        </span>
        <span className="text-slate-600">{t.deliveries.offers(delivery.offersMade)}</span>
        <span className="text-xs text-amber-700">
          {label(t.deliveries.escalation, delivery.escalationReason)}
        </span>
        <Button variant="ghost" className="ms-auto" onClick={() => setOpen((v) => !v)}>
          {open ? t.common.close : t.deliveries.assignCourier}
        </Button>
      </div>
      {canGiveToPlatform(delivery) && (
        <PlatformLegForm
          deliveryId={delivery.deliveryId}
          orderId={delivery.orderId}
          version={delivery.version}
          onResult={onResult}
          onChanged={async () => {
            await queryClient.invalidateQueries({ queryKey: ESCALATED_KEY });
            await queryClient.invalidateQueries({
              queryKey: ['admin-assignable', delivery.deliveryId],
            });
          }}
        />
      )}
      {open && (
        <AssignForm delivery={delivery} onAssigned={(message) => onResult({ ok: true, message })} />
      )}
    </li>
  );
}

function AssignForm({
  delivery,
  onAssigned,
}: {
  delivery: Escalated;
  onAssigned: (message: string) => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const listFn = useServerFn(assignableCouriers);
  const assignFn = useServerFn(assignDelivery);
  const candidates = useQuery({
    queryKey: ['admin-assignable', delivery.deliveryId],
    queryFn: () => listFn({ data: { deliveryId: delivery.deliveryId } }),
    staleTime: 0,
  });
  const [courierId, setCourierId] = useState('');
  const [reason, setReason] = useState('');
  const list = candidates.data?.ok ? candidates.data.value : [];
  const assign = useMutation({
    mutationFn: () => assignFn({ data: { deliveryId: delivery.deliveryId, courierId, reason } }),
    onSuccess: async (result) => {
      if (result.ok) {
        const name =
          list.find((c) => c.courierId === courierId)?.displayName ?? t.deliveries.theCourier;
        onAssigned(t.deliveries.assigned(shortRef(delivery.orderId), name));
        await queryClient.invalidateQueries({ queryKey: ESCALATED_KEY });
      } else {
        // Eligibility may have changed since the list was loaded.
        await candidates.refetch();
      }
    },
  });

  return (
    <form
      className="space-y-3 rounded-lg bg-slate-50 p-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        assign.mutate();
      }}
    >
      <p className="text-slate-600" data-testid="picker-fits">
        {t.merchantCouriers.fits[pickerFits(delivery)]}
      </p>
      {candidates.isPending && <p className="text-slate-500">{t.deliveries.findingCouriers}</p>}
      {candidates.data && !candidates.data.ok && <Alert>{describe(candidates.data.error)}</Alert>}
      {candidates.data?.ok && list.length === 0 && (
        <p className="text-slate-600" data-testid="no-assignable">
          {delivery.leg === 'STORE'
            ? t.merchantCouriers.noStoreCourier
            : t.deliveries.noneAssignable}
        </p>
      )}
      {list.length > 0 && (
        <fieldset>
          <legend className="mb-2 font-medium text-slate-700">{t.deliveries.nearestFirst}</legend>
          <ul className="space-y-1">
            {list.map((c) => (
              <li key={c.courierId}>
                <label className="flex items-center gap-3">
                  <input
                    type="radio"
                    name={`courier-${delivery.deliveryId}`}
                    value={c.courierId}
                    checked={courierId === c.courierId}
                    onChange={() => setCourierId(c.courierId)}
                    aria-label={c.displayName || c.courierId}
                  />
                  <span className="font-medium">{c.displayName || t.deliveries.unnamed}</span>
                  {c.employerName && (
                    <bdi className="text-slate-600">
                      {t.merchantCouriers.worksFor(c.employerName)}
                    </bdi>
                  )}
                  <span className="text-slate-600">{formatDistance(t, c.distanceM)}</span>
                  {c.locationAt && (
                    <span className="text-xs text-slate-500">
                      {t.deliveries.locationAge(formatAge(t, String(c.locationAt)))}
                    </span>
                  )}
                  {c.pendingOffer && (
                    <span className="text-xs text-amber-700">{t.deliveries.hasOffer}</span>
                  )}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      <TextField
        label={t.deliveries.auditReason}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      {assign.data && !assign.data.ok && <Alert>{describe(assign.data.error)}</Alert>}
      <Button
        type="submit"
        disabled={!hydrated || assign.isPending || !courierId || reason.trim().length < 3}
      >
        {t.deliveries.assign}
      </Button>
    </form>
  );
}

function IncidentsCard() {
  const t = useT();
  const describe = useDescribeError();
  const [status, setStatus] = useState<'OPEN' | 'RESOLVED'>('OPEN');
  const listFn = useServerFn(listIncidents);
  const incidents = useQuery({
    queryKey: incidentsKey(status),
    queryFn: () => listFn({ data: { status } }),
    ...LIVE,
  });
  return (
    <Card title={t.deliveries.failed}>
      <div className="mb-4 flex gap-2" role="tablist" aria-label={t.deliveries.incidentTabs}>
        {(['OPEN', 'RESOLVED'] as const).map((s) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={status === s}
            onClick={() => setStatus(s)}
            className={`rounded-full px-4 py-1.5 text-sm ${
              status === s ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'
            }`}
          >
            {s === 'OPEN' ? t.deliveries.open : t.deliveries.resolved}
          </button>
        ))}
      </div>
      {incidents.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
      {incidents.data && !incidents.data.ok && <Alert>{describe(incidents.data.error)}</Alert>}
      {incidents.data?.ok && incidents.data.value.length === 0 && (
        <p className="text-sm text-slate-500">
          {status === 'OPEN' ? t.deliveries.noOpen : t.deliveries.noneResolved}
        </p>
      )}
      {incidents.data?.ok && incidents.data.value.length > 0 && (
        <ul className="divide-y divide-slate-100" data-testid="incidents">
          {incidents.data.value.map((i) => (
            <IncidentRow key={i.id} incident={i} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function IncidentRow({ incident }: { incident: Incident }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const resolveFn = useServerFn(resolveIncident);
  const [resolution, setResolution] = useState<Resolution | ''>('');
  const [party, setParty] = useState<Party | ''>('');
  const [note, setNote] = useState('');
  const [collected, setCollected] = useState('');
  const deliveredLater = resolution === 'DELIVERED_LATER_BY_SUPPORT';
  const needsCash = deliveredLater && incident.expectedCashMinor !== '0';
  const collectedMinor = toMinor(collected, incident.currencyExponent);
  const confirmed = incident.storeConfirmedAt !== null;
  const resolve = useMutation({
    mutationFn: () =>
      resolveFn({
        data: {
          incidentId: incident.id,
          resolution: resolution as Resolution,
          responsibleParty: party as Party,
          note,
          ...(needsCash && collectedMinor !== null ? { collectedMinor } : {}),
        },
      }),
    onSuccess: async (result) => {
      if (result.ok)
        await queryClient.invalidateQueries({ queryKey: ['admin-delivery-incidents'] });
    },
  });
  const id = incident.id;

  return (
    <li className="space-y-3 py-4 text-sm" data-testid={`incident-${incident.orderId}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span dir="ltr" className="font-mono font-semibold">
          {shortRef(incident.orderId)}
        </span>
        <bdi>{incident.storeName}</bdi>
        <span className="font-medium text-red-700">
          {label(t.deliveries.cause, incident.cause)}
        </span>
        <span className="text-slate-600">
          {t.deliveries.reported(formatAge(t, String(incident.createdAt)))}
        </span>
      </div>
      <p className="text-slate-600">
        {t.deliveries.contactAttempts(incident.contactAttempts)}
        {incident.note && t.deliveries.courierNote(incident.note)}
      </p>
      <p className="text-slate-600" data-testid="branch-confirmation">
        {confirmed
          ? t.deliveries.branchConfirmed(formatAge(t, String(incident.storeConfirmedAt)))
          : t.deliveries.notConfirmed}
      </p>
      {/* This page already needs deliveries.manage. */}
      <IncidentEvidencePanel incidentId={incident.id} canAttach />
      {incident.status === 'RESOLVED' ? (
        <p data-testid="incident-resolution">
          {label(t.deliveries.resolution, incident.resolution)} · {t.deliveries.responsible}{' '}
          {label(t.deliveries.party, incident.responsibleParty)}
          {incident.resolutionNote && <> · “{incident.resolutionNote}”</>}
        </p>
      ) : (
        <form
          className="grid gap-3 rounded-lg bg-slate-50 p-4 md:grid-cols-2"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            resolve.mutate();
          }}
        >
          <div>
            <label htmlFor={`resolution-${id}`} className="mb-1 block font-medium text-slate-700">
              {t.deliveries.outcome}
            </label>
            <select
              id={`resolution-${id}`}
              value={resolution}
              onChange={(e) => setResolution(e.target.value as Resolution)}
              className="w-full rounded-md border border-slate-300 px-3 py-2"
            >
              <option value="">{t.deliveries.choose}</option>
              <option value="RETURNED_TO_STORE" disabled={!confirmed}>
                {label(t.deliveries.resolution, 'RETURNED_TO_STORE')}
                {confirmed ? '' : t.deliveries.needsConfirmation}
              </option>
              <option value="DISPOSED">{label(t.deliveries.resolution, 'DISPOSED')}</option>
              <option value="LOST">{label(t.deliveries.resolution, 'LOST')}</option>
              <option value="DELIVERED_LATER_BY_SUPPORT" disabled={confirmed}>
                {label(t.deliveries.resolution, 'DELIVERED_LATER_BY_SUPPORT')}
              </option>
            </select>
          </div>
          <div>
            <label htmlFor={`party-${id}`} className="mb-1 block font-medium text-slate-700">
              {t.deliveries.responsibleParty}
            </label>
            <select
              id={`party-${id}`}
              value={party}
              onChange={(e) => setParty(e.target.value as Party)}
              className="w-full rounded-md border border-slate-300 px-3 py-2"
            >
              <option value="">{t.deliveries.chooseAfterReview}</option>
              {PARTIES.map((value) => (
                <option key={value} value={value}>
                  {label(t.deliveries.party, value)}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2">
            <TextField
              label={t.deliveries.resolutionNote}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          {needsCash && (
            <div className="md:col-span-2">
              <TextField
                label={t.deliveries.collectedCash(
                  `${formatMinor(incident.expectedCashMinor, incident.currencyExponent)} ${incident.currency}`,
                )}
                inputMode="decimal"
                dir="ltr"
                value={collected}
                onChange={(e) => setCollected(e.target.value)}
              />
            </div>
          )}
          <p className="text-xs text-slate-500 md:col-span-2">
            {deliveredLater ? t.deliveries.deliveredLaterHelp : t.deliveries.resolveHelp}
          </p>
          {resolve.data && !resolve.data.ok && (
            <div className="md:col-span-2">
              <Alert>{describe(resolve.data.error)}</Alert>
            </div>
          )}
          <Button
            type="submit"
            className="justify-self-start"
            disabled={
              !hydrated ||
              resolve.isPending ||
              !resolution ||
              !party ||
              note.trim().length < 3 ||
              (needsCash && collectedMinor === null)
            }
          >
            {t.deliveries.resolve}
          </Button>
        </form>
      )}
    </li>
  );
}
