import { useMutation } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { orderRef } from '../lib/delivery-labels';
import { useHydrated } from '../lib/use-hydrated';
import { moveToPlatformLeg } from '../server/deliveries.functions';
import { Button, TextField } from './ui';

/**
 * "Give to platform couriers" (D-014): a STORE_FIRST delivery still waiting for a store courier.
 * Sends the version the page showed, so a delivery that changed meanwhile is refused and reloaded.
 */
export function PlatformLegForm({
  deliveryId,
  orderNumber,
  version,
  onResult,
  onChanged,
}: {
  deliveryId: string;
  orderNumber: string;
  version: number;
  /** Shown by the page: after a refusal the delivery, and this form with it, may be gone. */
  onResult: (result: { ok: boolean; message: string }) => void;
  /** Reload whatever showed the delivery, after success or refusal. */
  onChanged: () => Promise<unknown>;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const moveFn = useServerFn(moveToPlatformLeg);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const move = useMutation({
    mutationFn: () => moveFn({ data: { deliveryId, reason, expectedVersion: version } }),
    onSuccess: async (result) => {
      onResult(
        result.ok
          ? { ok: true, message: t.merchantCouriers.toPlatformDone(orderRef(orderNumber)) }
          : { ok: false, message: describe(result.error) },
      );
      await onChanged();
    },
  });
  return (
    <div className="space-y-2">
      <Button variant="ghost" onClick={() => setOpen((v) => !v)}>
        {open ? t.common.close : t.merchantCouriers.toPlatform}
      </Button>
      {open && (
        <form
          className="space-y-3 rounded-control bg-surface-sunken p-4"
          noValidate
          data-testid="platform-leg-form"
          onSubmit={(e) => {
            e.preventDefault();
            move.mutate();
          }}
        >
          <p className="text-text-muted">{t.merchantCouriers.toPlatformHelp}</p>
          <TextField
            label={t.merchantCouriers.toPlatformReason}
            value={reason}
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button type="submit" disabled={!hydrated || move.isPending || reason.trim().length < 3}>
            {t.merchantCouriers.toPlatform}
          </Button>
        </form>
      )}
    </div>
  );
}
