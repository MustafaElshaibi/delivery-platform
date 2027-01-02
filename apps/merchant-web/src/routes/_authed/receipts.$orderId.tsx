import { useQuery } from '@tanstack/react-query';
import { createFileRoute, useRouter } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { ReceiptDocument } from '../../components/receipt-document';
import { Alert, Button, buttonClass, Loading } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import type { Locale } from '../../i18n/locale';
import { useHydrated } from '../../lib/use-hydrated';
import { getReceipt } from '../../server/orders.functions';

/** The receipt of one delivered order, to print or save as a PDF in the platform's design (T-ORDER-014). */
export const Route = createFileRoute('/_authed/receipts/$orderId')({
  component: ReceiptPage,
});

function ReceiptPage() {
  const t = useT();
  const describe = useDescribeError();
  const locale = useLocale();
  const hydrated = useHydrated();
  const router = useRouter();
  const { orderId } = Route.useParams();
  const [chosen, setChosen] = useState<Locale | null>(null);
  const lang = chosen ?? locale;
  const other: Locale = lang === 'ar' ? 'en' : 'ar';
  const getFn = useServerFn(getReceipt);
  const receipt = useQuery({
    queryKey: ['receipt', orderId],
    queryFn: () => getFn({ data: { orderId } }),
  });
  const pdf = (inline: boolean) => `/api/receipts/${orderId}?language=${lang}&inline=${inline}`;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-between gap-3 print:hidden">
        <Button variant="ghost" size="sm" onClick={() => router.history.back()}>
          {t.receipt.back}
        </Button>
        <Button
          variant="quiet"
          size="sm"
          lang={other}
          disabled={!hydrated}
          onClick={() => setChosen(other)}
          data-testid="receipt-language"
        >
          {t.common.otherLanguage}
        </Button>
        {receipt.data?.ok && (
          <>
            <a
              href={pdf(true)}
              target="_blank"
              rel="noreferrer"
              className={buttonClass({ size: 'sm' })}
              data-testid="receipt-print"
            >
              {t.receipt.print}
            </a>
            <a
              href={pdf(false)}
              download
              className={buttonClass({ variant: 'ghost', size: 'sm' })}
              data-testid="receipt-download"
            >
              {t.receipt.download}
            </a>
          </>
        )}
      </div>
      {receipt.isPending && <Loading>{t.common.loading}</Loading>}
      {receipt.isError && <Alert>{t.orders.loadOrderFailed}</Alert>}
      {receipt.data && !receipt.data.ok && <Alert>{describe(receipt.data.error)}</Alert>}
      {receipt.data?.ok && <ReceiptDocument receipt={receipt.data.value} lang={lang} />}
    </div>
  );
}
