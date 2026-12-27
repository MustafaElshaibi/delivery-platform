import { useMutation, useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { formatAge, formatDistance, orderRef } from '../lib/delivery-labels';
import { pickerFits } from '../lib/delivery-leg';
import { useHydrated } from '../lib/use-hydrated';
import { assignableCouriers, assignDelivery } from '../server/deliveries.functions';
import { Alert, Button, TextField } from './ui';

/** Gives a waiting delivery to a courier; the API checks again that they may take it. */
export function AssignForm({
  delivery,
  onAssigned,
}: {
  delivery: { deliveryId: string; orderNumber: string } & Parameters<typeof pickerFits>[0];
  onAssigned: (message: string) => void | Promise<void>;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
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
        await onAssigned(t.deliveries.assigned(orderRef(delivery.orderNumber), name));
      } else {
        // Eligibility may have changed since the list was loaded.
        await candidates.refetch();
      }
    },
  });

  return (
    <form
      className="space-y-3 rounded-control bg-surface-sunken p-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        assign.mutate();
      }}
    >
      <p className="text-text-muted" data-testid="picker-fits">
        {t.merchantCouriers.fits[pickerFits(delivery)]}
      </p>
      {candidates.isPending && <p className="text-text-muted">{t.deliveries.findingCouriers}</p>}
      {candidates.data && !candidates.data.ok && <Alert>{describe(candidates.data.error)}</Alert>}
      {candidates.data?.ok && list.length === 0 && (
        <p className="text-text-muted" data-testid="no-assignable">
          {delivery.leg === 'STORE'
            ? t.merchantCouriers.noStoreCourier
            : t.deliveries.noneAssignable}
        </p>
      )}
      {list.length > 0 && (
        <fieldset>
          <legend className="ws-field__label">{t.deliveries.nearestFirst}</legend>
          <ul className="space-y-1">
            {list.map((c) => (
              <li key={c.courierId}>
                <label className="ws-choice">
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
                    <bdi className="text-text-muted">
                      {t.merchantCouriers.worksFor(c.employerName)}
                    </bdi>
                  )}
                  <span className="text-text-muted">{formatDistance(t, c.distanceM)}</span>
                  {c.locationAt && (
                    <span className="ws-caption text-text-muted">
                      {t.deliveries.locationAge(formatAge(t, String(c.locationAt)))}
                    </span>
                  )}
                  {c.pendingOffer && (
                    <span className="ws-caption text-warning">{t.deliveries.hasOffer}</span>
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
