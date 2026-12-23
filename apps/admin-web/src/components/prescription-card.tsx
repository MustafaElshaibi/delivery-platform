import { useMutation, useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import { clearPrescriptionMark, listPrescriptionProducts } from '../server/merchants.functions';
import { PrescriptionList } from './prescription-list';
import { Alert, Button, Card } from './ui';

/** The one place a prescription mark is removed: the merchant cannot (D-069). */
export function PrescriptionCard({
  storeId,
  storeName,
  onClose,
}: {
  storeId: string;
  storeName: string;
  onClose: () => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const listFn = useServerFn(listPrescriptionProducts);
  const clearFn = useServerFn(clearPrescriptionMark);
  const list = useQuery({
    queryKey: ['prescription-products', storeId],
    queryFn: () => listFn({ data: { storeId } }),
  });
  const [reason, setReason] = useState('');
  const clear = useMutation({
    mutationFn: (productId: string) => clearFn({ data: { storeId, productId, reason } }),
    onSuccess: async (r) => {
      if (r.ok) setReason('');
      await list.refetch();
    },
  });

  return (
    <Card title={`${t.prescription.title}: ${storeName}`}>
      <div className="space-y-3 text-sm" data-testid="prescription-products">
        <p className="text-slate-500">{t.prescription.explain}</p>
        {list.isPending && <p className="text-slate-500">{t.common.loading}</p>}
        {list.data && !list.data.ok && <Alert>{describe(list.data.error)}</Alert>}
        {clear.data && !clear.data.ok && <Alert>{describe(clear.data.error)}</Alert>}
        {clear.data?.ok && (
          <p role="status" className="text-green-700">
            {t.prescription.cleared}
          </p>
        )}
        {list.data?.ok && (
          <PrescriptionList
            products={list.data.products}
            reason={reason}
            busy={!hydrated || clear.isPending}
            texts={{
              none: t.prescription.none,
              reason: t.prescription.reason,
              clear: t.prescription.clear,
            }}
            onReason={setReason}
            onClear={(productId) => clear.mutate(productId)}
          />
        )}
        <Button type="button" variant="ghost" onClick={onClose}>
          {t.coverage.close}
        </Button>
      </div>
    </Card>
  );
}
