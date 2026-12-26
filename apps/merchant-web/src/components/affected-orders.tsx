import type { components } from '@dp/api-client';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { windowText } from '../lib/later';
import { orderRef } from '../lib/order-ref';
import { listAffectedOrders } from '../server/orders.functions';
import { Dialog } from './dialog';
import { Button } from './ui';

type Order = components['schemas']['MerchantOrderDto'];
type Period = { startsAt: string; endsAt: string };

export interface AffectedCheck {
  checking: boolean;
  /** Set while the member decides: the orders, or null when they could not be read. */
  found: { orders: Order[] | null } | null;
  run: (period?: Period) => Promise<void>;
  proceed: () => void;
  close: () => void;
}

/**
 * Before a closure or a pause is saved (D-104, D-108): reads the open later orders it affects.
 * With none, [save] runs at once, as before there were later orders; otherwise the member sees
 * them first.
 */
export function useAffectedCheck(storeId: string, save: () => void): AffectedCheck {
  const listFn = useServerFn(listAffectedOrders);
  const [checking, setChecking] = useState(false);
  const [found, setFound] = useState<AffectedCheck['found']>(null);
  return {
    checking,
    found,
    run: async (period) => {
      setChecking(true);
      const result = await listFn({ data: { storeId, ...(period ? { period } : {}) } }).catch(
        () => null,
      );
      setChecking(false);
      if (result?.ok && result.value.length === 0) save();
      else setFound({ orders: result?.ok ? result.value : null });
    },
    proceed: () => {
      setFound(null);
      save();
    },
    close: () => setFound(null),
  };
}

export function AffectedOrdersDialog({
  check,
  confirm,
}: {
  check: AffectedCheck;
  confirm: 'closure' | 'pause';
}) {
  const t = useT();
  const locale = intlLocale(useLocale());
  const words = t.later.affected;
  if (!check.found) return null;
  const { orders } = check.found;
  const title = orders ? words.title(orders.length) : words.uncheckedTitle;
  return (
    <Dialog kind="box" label={title} onClose={check.close} data-testid="affected-orders">
      <div className="max-h-[80dvh] space-y-4 overflow-y-auto p-5">
        <h2 className="ws-title">{title}</h2>
        <p>{orders ? words.notCancelled : words.unchecked}</p>
        {orders && (
          <ul className="divide-y divide-border ws-body-sm">
            {orders.map((o) => (
              <li key={o.id} className="py-2" data-testid={`affected-${o.id}`}>
                <p className="flex flex-wrap justify-between gap-x-3">
                  <bdi dir="ltr" className="font-semibold tabular-nums">
                    {orderRef(o.orderNumber)}
                  </bdi>
                  <span>{t.orders.status[o.status] ?? o.status}</span>
                </p>
                {o.deliveryWindow && <p>{windowText(t.later, o.deliveryWindow, locale)}</p>}
              </li>
            ))}
          </ul>
        )}
        <p>
          <Link to="/support" search={{}} className="link">
            {words.support}
          </Link>
        </p>
        <div className="flex flex-wrap justify-end gap-3">
          <Button variant="ghost" onClick={check.close}>
            {words.back}
          </Button>
          <Button variant="danger" onClick={check.proceed}>
            {confirm === 'closure' ? words.addClosure : words.pause}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
