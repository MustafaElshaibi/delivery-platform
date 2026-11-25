import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, describeFailure, TextField } from '../../components/ui';
import {
  ESCALATION_REASON,
  formatAge,
  formatDistance,
  INCIDENT_CAUSE,
  RESOLUTION,
  RESPONSIBLE_PARTY,
  shortRef,
} from '../../lib/delivery-labels';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  assignableCouriers,
  assignDelivery,
  listEscalated,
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
type Incident = components['schemas']['IncidentDto'];
type Resolution = 'RETURNED_TO_STORE' | 'DISPOSED' | 'LOST';
type Party = 'CUSTOMER' | 'COURIER' | 'MERCHANT' | 'PLATFORM' | 'UNDETERMINED';

/** Until live updates exist (T-RT-001). Operational lists are always refetched when shown. */
const REFRESH_MS = 15_000;
const LIVE = { staleTime: 0, refetchInterval: REFRESH_MS } as const;
const ESCALATED_KEY = ['admin-deliveries-escalated'];
const incidentsKey = (status: 'OPEN' | 'RESOLVED') => ['admin-delivery-incidents', status];

function DeliveriesPage() {
  const escalatedFn = useServerFn(listEscalated);
  const escalated = useQuery({
    queryKey: ESCALATED_KEY,
    queryFn: () => escalatedFn(),
    ...LIVE,
  });
  const [assigned, setAssigned] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Deliveries</h1>
      <Card title="Waiting for a courier">
        <p className="mb-4 text-sm text-slate-500">
          Deliveries the automatic search could not place. The search keeps going; assigning a
          courier here stops it.
        </p>
        {assigned && (
          <p role="status" className="mb-3 text-sm text-green-700">
            {assigned}
          </p>
        )}
        {escalated.isPending && <p className="text-sm text-slate-500">Loading…</p>}
        {escalated.data && !escalated.data.ok && (
          <Alert>{describeFailure(escalated.data.error)}</Alert>
        )}
        {escalated.data?.ok && escalated.data.value.length === 0 && (
          <p className="text-sm text-slate-500" data-testid="no-escalations">
            Nothing waiting.
          </p>
        )}
        {escalated.data?.ok && escalated.data.value.length > 0 && (
          <ul className="divide-y divide-slate-100" data-testid="escalated">
            {escalated.data.value.map((d) => (
              <EscalatedRow key={d.deliveryId} delivery={d} onAssigned={setAssigned} />
            ))}
          </ul>
        )}
      </Card>
      <IncidentsCard />
    </div>
  );
}

function EscalatedRow({
  delivery,
  onAssigned,
}: {
  delivery: Escalated;
  onAssigned: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li className="space-y-3 py-4 text-sm" data-testid={`escalated-${delivery.orderId}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="font-mono font-semibold">{shortRef(delivery.orderId)}</span>
        <span>{delivery.storeName}</span>
        <span className="text-slate-600">
          {delivery.searchingSince
            ? `searching for ${formatAge(String(delivery.searchingSince))}`
            : 'not started'}
        </span>
        <span className="text-slate-600">
          {delivery.offersMade} offer{delivery.offersMade === 1 ? '' : 's'}
        </span>
        <span className="text-xs text-amber-700">
          {delivery.escalationReason
            ? (ESCALATION_REASON[delivery.escalationReason] ?? delivery.escalationReason)
            : ''}
        </span>
        <Button variant="ghost" className="ml-auto" onClick={() => setOpen((v) => !v)}>
          {open ? 'Close' : 'Assign a courier'}
        </Button>
      </div>
      {open && <AssignForm delivery={delivery} onAssigned={onAssigned} />}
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
        const name = list.find((c) => c.courierId === courierId)?.displayName ?? 'the courier';
        onAssigned(`Order ${shortRef(delivery.orderId)} assigned to ${name}.`);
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
      {candidates.isPending && <p className="text-slate-500">Finding couriers…</p>}
      {candidates.data && !candidates.data.ok && (
        <Alert>{describeFailure(candidates.data.error)}</Alert>
      )}
      {candidates.data?.ok && list.length === 0 && (
        <p className="text-slate-600" data-testid="no-assignable">
          No courier in this market is online and free right now.
        </p>
      )}
      {list.length > 0 && (
        <fieldset>
          <legend className="mb-2 font-medium text-slate-700">
            Online couriers, nearest first
          </legend>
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
                  <span className="font-medium">{c.displayName || 'Unnamed'}</span>
                  <span className="text-slate-600">{formatDistance(c.distanceM)}</span>
                  {c.locationAt && (
                    <span className="text-xs text-slate-500">
                      location {formatAge(String(c.locationAt))} old
                    </span>
                  )}
                  {c.pendingOffer && (
                    <span className="text-xs text-amber-700">
                      has another offer (assigning withdraws it)
                    </span>
                  )}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      <TextField
        label="Reason (recorded in the audit log)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      {assign.data && !assign.data.ok && <Alert>{describeFailure(assign.data.error)}</Alert>}
      <Button
        type="submit"
        disabled={!hydrated || assign.isPending || !courierId || reason.trim().length < 3}
      >
        Assign
      </Button>
    </form>
  );
}

function IncidentsCard() {
  const [status, setStatus] = useState<'OPEN' | 'RESOLVED'>('OPEN');
  const listFn = useServerFn(listIncidents);
  const incidents = useQuery({
    queryKey: incidentsKey(status),
    queryFn: () => listFn({ data: { status } }),
    ...LIVE,
  });
  return (
    <Card title="Failed deliveries">
      <div className="mb-4 flex gap-2" role="tablist" aria-label="Incident status">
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
            {s === 'OPEN' ? 'Open' : 'Resolved'}
          </button>
        ))}
      </div>
      {incidents.isPending && <p className="text-sm text-slate-500">Loading…</p>}
      {incidents.data && !incidents.data.ok && (
        <Alert>{describeFailure(incidents.data.error)}</Alert>
      )}
      {incidents.data?.ok && incidents.data.value.length === 0 && (
        <p className="text-sm text-slate-500">
          {status === 'OPEN' ? 'No open failed deliveries.' : 'None resolved yet.'}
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
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const resolveFn = useServerFn(resolveIncident);
  const [resolution, setResolution] = useState<Resolution | ''>('');
  const [party, setParty] = useState<Party | ''>('');
  const [note, setNote] = useState('');
  const confirmed = incident.storeConfirmedAt !== null;
  const resolve = useMutation({
    mutationFn: () =>
      resolveFn({
        data: {
          incidentId: incident.id,
          resolution: resolution as Resolution,
          responsibleParty: party as Party,
          note,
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
        <span className="font-mono font-semibold">{shortRef(incident.orderId)}</span>
        <span>{incident.storeName}</span>
        <span className="font-medium text-red-700">
          {INCIDENT_CAUSE[incident.cause] ?? incident.cause}
        </span>
        <span className="text-slate-600">reported {formatAge(String(incident.createdAt))} ago</span>
      </div>
      <p className="text-slate-600">
        Contact attempts: {incident.contactAttempts}
        {incident.note && <> · Courier note: “{incident.note}”</>}
      </p>
      <p className="text-slate-600" data-testid="branch-confirmation">
        {confirmed
          ? `The branch confirmed the goods are back (${formatAge(String(incident.storeConfirmedAt))} ago).`
          : 'The courier still holds the goods; the branch has not confirmed a return.'}
      </p>
      {incident.status === 'RESOLVED' ? (
        <p data-testid="incident-resolution">
          {RESOLUTION[incident.resolution ?? ''] ?? incident.resolution} · responsible:{' '}
          {RESPONSIBLE_PARTY[incident.responsibleParty ?? ''] ?? incident.responsibleParty}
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
              Outcome
            </label>
            <select
              id={`resolution-${id}`}
              value={resolution}
              onChange={(e) => setResolution(e.target.value as Resolution)}
              className="w-full rounded-md border border-slate-300 px-3 py-2"
            >
              <option value="">Choose…</option>
              <option value="RETURNED_TO_STORE" disabled={!confirmed}>
                {RESOLUTION.RETURNED_TO_STORE}
                {confirmed ? '' : ' (needs the branch confirmation)'}
              </option>
              <option value="DISPOSED">{RESOLUTION.DISPOSED}</option>
              <option value="LOST">{RESOLUTION.LOST}</option>
            </select>
          </div>
          <div>
            <label htmlFor={`party-${id}`} className="mb-1 block font-medium text-slate-700">
              Responsible party
            </label>
            <select
              id={`party-${id}`}
              value={party}
              onChange={(e) => setParty(e.target.value as Party)}
              className="w-full rounded-md border border-slate-300 px-3 py-2"
            >
              <option value="">Choose after review…</option>
              {Object.entries(RESPONSIBLE_PARTY).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2">
            <TextField
              label="Resolution note (recorded in the audit log)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <p className="text-xs text-slate-500 md:col-span-2">
            Resolving closes the order as failed and marks its cash as not collected. Nothing goes
            back into stock automatically.
          </p>
          {resolve.data && !resolve.data.ok && (
            <div className="md:col-span-2">
              <Alert>{describeFailure(resolve.data.error)}</Alert>
            </div>
          )}
          <Button
            type="submit"
            className="justify-self-start"
            disabled={
              !hydrated || resolve.isPending || !resolution || !party || note.trim().length < 3
            }
          >
            Resolve
          </Button>
        </form>
      )}
    </li>
  );
}
