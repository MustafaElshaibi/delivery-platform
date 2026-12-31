import { useMutation } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { useHydrated } from '../lib/use-hydrated';
import { listDeliveryMessages } from '../server/deliveries.functions';
import { Alert, Button, Card } from './ui';

/**
 * What the customer and the courier wrote to each other (T-DELIVERY-015). Private words: they are
 * read only when someone asks for them here, and each reading goes to the audit log.
 */
export function DeliveryMessages({ deliveryId }: { deliveryId: string }) {
  const t = useT();
  const s = t.deliveryMessages;
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const listFn = useServerFn(listDeliveryMessages);
  const read = useMutation({
    meta: { quiet: true },
    mutationFn: () => listFn({ data: { deliveryId } }),
  });
  const when = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const messages = read.data?.ok ? read.data.value : null;

  return (
    <Card title={s.title}>
      <div className="space-y-3 ws-body-sm" data-testid="delivery-messages">
        <p className="text-text-muted">{s.recorded}</p>
        {read.data && !read.data.ok && <Alert>{describe(read.data.error)}</Alert>}
        {read.isError && <Alert>{t.common.unexpected('NETWORK')}</Alert>}
        {messages?.length === 0 && <p>{s.none}</p>}
        {messages && messages.length > 0 && (
          <ul className="divide-y divide-border">
            {messages.map((m) => (
              <li key={m.id} className="space-y-1 py-2">
                <p className="flex flex-wrap items-center gap-3">
                  <strong>{m.author === 'CUSTOMER' ? s.customer : s.courier}</strong>
                  <span className="text-text-muted">{when.format(new Date(m.createdAt))}</span>
                </p>
                {m.body === null ? (
                  <p className="text-text-muted">{s.erased}</p>
                ) : (
                  <p dir="auto" className="whitespace-pre-wrap break-words">
                    {m.body}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        <Button
          variant="ghost"
          disabled={!hydrated || read.isPending}
          onClick={() => read.mutate()}
        >
          {read.isPending ? t.common.loading : messages ? s.again : s.show}
        </Button>
      </div>
    </Card>
  );
}
