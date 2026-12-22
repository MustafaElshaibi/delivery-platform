import type { components } from '@dp/api-client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import {
  assignableCouriers,
  custodyTransfers,
  reassignDelivery,
} from '../server/deliveries.functions';
import { Alert, Button, Card, TextField } from './ui';

/**
 * T-DELIVERY-007: after pickup, staff with deliveries.manage move a delivery to another courier
 * and read who held the goods before. The API checks eligibility and custody under lock.
 */
type Order = components['schemas']['StaffOrderDto'];
type OnMoved = (message: string) => Promise<void>;

export function CustodyCard({ order, onMoved }: { order: Order; onMoved: OnMoved }) {
  const t = useT();
  const delivery = order.delivery!;
  const listFn = useServerFn(custodyTransfers);
  const history = useQuery({
    queryKey: ['admin-custody', delivery.deliveryId],
    queryFn: () => listFn({ data: { deliveryId: delivery.deliveryId } }),
    staleTime: 0,
  });
  const transfers = history.data?.ok ? history.data.value : [];
  const movable =
    (delivery.status === 'PICKED_UP' || delivery.status === 'EN_ROUTE') && delivery.assignmentId;
  if (!movable && transfers.length === 0) return null;
  return (
    <>
      {transfers.length > 0 && (
        <Card title={t.orders.custody.history}>
          <ol className="space-y-2 text-sm" data-testid="custody-history">
            {transfers.map((x) => (
              <li key={x.id}>
                {t.orders.custody.from} <bdi>{x.fromCourierName}</bdi> {t.orders.custody.to}{' '}
                <bdi>{x.toCourierName}</bdi> · <bdi>“{x.reason}”</bdi> · <bdi>“{x.evidence}”</bdi>
              </li>
            ))}
          </ol>
        </Card>
      )}
      {movable && (
        <ReassignForm
          leg={delivery.leg}
          key={delivery.assignmentId}
          deliveryId={delivery.deliveryId}
          assignmentId={delivery.assignmentId!}
          onMoved={async (message) => {
            await onMoved(message);
            await history.refetch();
          }}
        />
      )}
    </>
  );
}

function ReassignForm({
  deliveryId,
  assignmentId,
  leg,
  onMoved,
}: {
  deliveryId: string;
  assignmentId: string;
  leg: string;
  onMoved: OnMoved;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const listFn = useServerFn(assignableCouriers);
  const reassignFn = useServerFn(reassignDelivery);
  const candidates = useQuery({
    queryKey: ['admin-assignable', deliveryId],
    queryFn: () => listFn({ data: { deliveryId } }),
    staleTime: 0,
  });
  const list = candidates.data?.ok ? candidates.data.value : [];
  const [courierId, setCourierId] = useState('');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const move = useMutation({
    mutationFn: () =>
      reassignFn({
        data: { deliveryId, courierId, expectedAssignmentId: assignmentId, reason, evidence },
      }),
    onSuccess: async (result) => {
      if (result.ok) await onMoved(t.orders.custody.moved(result.value.toCourierName));
      else await candidates.refetch();
    },
  });
  const ready = courierId && reason.trim().length >= 3 && evidence.trim().length >= 3;
  return (
    <Card title={t.orders.custody.title}>
      <form
        className="space-y-3 text-sm"
        noValidate
        data-testid="reassign-form"
        onSubmit={(e) => {
          e.preventDefault();
          move.mutate();
        }}
      >
        <p className="text-slate-600">{t.orders.custody.help}</p>
        {/* After pickup the delivery cannot change leg: couriers of this leg only. */}
        <p className="text-slate-600" data-testid="picker-fits">
          {t.merchantCouriers.fits[leg === 'PLATFORM' ? 'PLATFORM' : 'STORE_CUSTODY']}
        </p>
        {candidates.data && !candidates.data.ok && <Alert>{describe(candidates.data.error)}</Alert>}
        {candidates.data?.ok && list.length === 0 && (
          <p className="text-slate-600">
            {leg === 'STORE' ? t.merchantCouriers.noStoreCourier : t.deliveries.noneAssignable}
          </p>
        )}
        {list.length > 0 && (
          <fieldset>
            <legend className="mb-2 font-medium text-slate-700">{t.deliveries.nearestFirst}</legend>
            {list.map((c) => (
              <label key={c.courierId} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="new-courier"
                  value={c.courierId}
                  checked={courierId === c.courierId}
                  onChange={() => setCourierId(c.courierId)}
                />
                <bdi>{c.displayName || t.deliveries.unnamed}</bdi>
                {c.employerName && (
                  <bdi className="text-slate-600">
                    {t.merchantCouriers.worksFor(c.employerName)}
                  </bdi>
                )}
              </label>
            ))}
          </fieldset>
        )}
        <TextField
          label={t.orders.custody.reason}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <TextField
          label={t.orders.custody.evidence}
          value={evidence}
          onChange={(e) => setEvidence(e.target.value)}
        />
        {move.data && !move.data.ok && <Alert>{describe(move.data.error)}</Alert>}
        <Button type="submit" disabled={!hydrated || move.isPending || !ready}>
          {t.orders.custody.move}
        </Button>
      </form>
    </Card>
  );
}
