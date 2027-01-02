import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Badge, Button, Card, Notice, TextField } from '../../components/ui';
import { MarketSelect, useMarketSubjects } from '../../components/finance';
import { CountryField, ListField } from '../../components/choices';
import { StripeKeys } from '../../components/stripe-keys';
import { useDescribeError, useLocale } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { connectionResultText, healthText } from '../../lib/payment-connection';
import { hasPermission } from '../../lib/permissions';
import {
  createPaymentProvider,
  paymentOverview,
  setPaymentRoutes,
  testPaymentProvider,
  updatePaymentProvider,
} from '../../server/payment-providers.functions';

export const Route = createFileRoute('/_authed/payment-providers')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'payments.providers.read')) throw redirect({ to: '/' });
  },
  component: PaymentProvidersPage,
});
const selectStyle = 'ws-input';
/** Customers can pay by card today; a method an adapter adds later can be typed. */
const ownMethod = (typed: string) => {
  const id = typed.toUpperCase();
  return /^[A-Z][A-Z_]{1,31}$/.test(id) ? { id, name: id } : null;
};
function PaymentProvidersPage() {
  const ar = useLocale() === 'ar';
  const label = (en: string, arabic: string) => (ar ? arabic : en);
  const describe = useDescribeError();
  const client = useQueryClient();
  const overviewFn = useServerFn(paymentOverview);
  const createFn = useServerFn(createPaymentProvider);
  const updateFn = useServerFn(updatePaymentProvider);
  const routeFn = useServerFn(setPaymentRoutes);
  const testFn = useServerFn(testPaymentProvider);
  const overview = useQuery({ queryKey: ['payment-providers'], queryFn: () => overviewFn() });
  // One result at a time, under the provider it belongs to. A refused test says why too.
  const test = useMutation({
    mutationFn: (id: string) => testFn({ data: { id } }),
    onSuccess: () => overview.refetch(),
    // The result is written below, and may be bad news: no general "done".
    meta: { quiet: true },
  });
  const mutation = useMutation({
    mutationFn: (fn: () => Promise<Awaited<ReturnType<typeof updatePaymentProvider>>>) => fn(),
    onSuccess: (r) => {
      // The keys may have been replaced: an older result no longer speaks for them.
      if (r.ok) test.reset();
      if (r.ok && r.value) client.setQueryData(['payment-providers'], r);
    },
  });
  const [key, setKey] = useState('');
  const [mode, setMode] = useState<'SANDBOX' | 'PRODUCTION'>('SANDBOX');
  const [method, setMethod] = useState('CARD');
  const [country, setCountry] = useState('');
  const [marketId, setMarketId] = useState('');
  const [currency, setCurrency] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  /** The route asked to be removed, by its place in the list; it needs a second press. */
  const [removing, setRemoving] = useState<number | null>(null);
  const [secret, setSecret] = useState('');
  const subjects = useMarketSubjects().data;
  const markets = subjects?.ok ? subjects.value : [];
  const all = label('All', 'الكل');
  const methodName = (id: string) => (id === 'CARD' ? label('Card', 'بطاقة') : id);
  const currencyNames = new Intl.DisplayNames(intlLocale(ar ? 'ar' : 'en'), { type: 'currency' });
  const currencies = [...new Set(markets.flatMap((m) => (m.currency ? [m.currency] : [])))].sort();
  const data = overview.data?.ok ? overview.data.value : undefined;
  const methods = [...new Set(['CARD', ...(data?.routes ?? []).map((r) => r.method)])];
  const failure = overview.data && !overview.data.ok ? overview.data.error : undefined;
  const mutationFailure = mutation.data && !mutation.data.ok ? mutation.data.error : undefined;
  return (
    <div className="space-y-6" dir={ar ? 'rtl' : 'ltr'}>
      <h1 className="ws-title-lg">{label('Payment providers', 'مزودو الدفع')}</h1>
      <p className="ws-body-sm">
        {label(
          'Configure payment methods and ordered providers. Credentials are never shown again.',
          'إعداد طرق الدفع والمزودين بالترتيب. لا تُعرض بيانات الاعتماد مرة أخرى.',
        )}
      </p>
      {failure && <Alert>{describe(failure)}</Alert>}
      {mutationFailure && <Alert>{describe(mutationFailure)}</Alert>}
      {data && (
        <>
          <Card title={label('Providers', 'المزودون')}>
            <ul className="space-y-4">
              {data.providers.map((p) => (
                <li
                  key={p.id}
                  className="space-y-3 border-b border-border pb-4 last:border-b-0 last:pb-0"
                  data-testid={`payment-provider-${p.providerKey}`}
                >
                  <div className="flex flex-wrap gap-3 items-center">
                    <bdi className="ws-title-sm">{p.providerKey}</bdi>
                    <span>{p.mode}</span>
                    <Badge tone={p.enabled ? 'good' : 'plain'}>
                      {p.enabled ? label('Enabled', 'مفعّل') : label('Disabled', 'معطّل')}
                    </Badge>
                    <span>
                      {p.hasCredentials
                        ? label('Credentials saved', 'بيانات الاعتماد محفوظة')
                        : label('No credentials', 'لا توجد بيانات اعتماد')}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={mutation.isPending}
                      onClick={() =>
                        mutation.mutate(() => updateFn({ data: { id: p.id, enabled: !p.enabled } }))
                      }
                    >
                      {p.enabled ? label('Disable', 'تعطيل') : label('Enable', 'تفعيل')}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={mutation.isPending || test.isPending}
                      onClick={() => test.mutate(p.id)}
                    >
                      {test.isPending && test.variables === p.id
                        ? label('Testing…', 'جارٍ الاختبار…')
                        : label('Test connection', 'اختبار الاتصال')}
                    </Button>
                  </div>
                  {test.data &&
                    test.variables === p.id &&
                    (test.data.ok && test.data.value.result === 'OK' ? (
                      <Notice>{connectionResultText('OK', label)}</Notice>
                    ) : (
                      <Alert>
                        {test.data.ok
                          ? connectionResultText(test.data.value.result, label)
                          : describe(test.data.error)}
                      </Alert>
                    ))}
                  <p className="ws-body-sm">
                    {label('Health', 'الحالة')}: {healthText(p.healthStatus, label)}
                  </p>
                  {p.providerKey === 'stripe' ? (
                    <StripeKeys
                      configId={p.id}
                      label={label}
                      onSave={(credentials) =>
                        mutation.mutate(() => updateFn({ data: { id: p.id, credentials } }))
                      }
                    />
                  ) : (
                    <form
                      className="flex flex-wrap items-end gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        mutation.mutate(() =>
                          updateFn({ data: { id: p.id, credentials: { secret } } }),
                        );
                        setSecret('');
                      }}
                    >
                      <TextField
                        label={label('Replace secret', 'استبدال السر')}
                        type="password"
                        value={secret}
                        onChange={(e) => setSecret(e.target.value)}
                      />
                      <Button type="submit" disabled={!secret}>
                        {label('Save', 'حفظ')}
                      </Button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          </Card>
          <Card title={label('Add provider', 'إضافة مزود')}>
            <form
              className="grid items-end gap-3 sm:grid-cols-3"
              onSubmit={(e) => {
                e.preventDefault();
                mutation.mutate(() => createFn({ data: { providerKey: key, mode } }));
              }}
            >
              <label className="ws-field">
                <span className="ws-field__label">{label('Adapter', 'المحول')}</span>
                <select
                  className={selectStyle}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                >
                  <option value="" />
                  {data.adapters.map((a) => (
                    <option key={a.key} value={a.key}>
                      {a.key}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ws-field">
                <span className="ws-field__label">{label('Mode', 'الوضع')}</span>
                <select
                  className={selectStyle}
                  value={mode}
                  onChange={(e) => setMode(e.target.value as 'SANDBOX' | 'PRODUCTION')}
                >
                  <option>SANDBOX</option>
                  <option>PRODUCTION</option>
                </select>
              </label>
              <Button
                type="submit"
                className="justify-self-start"
                disabled={!key || mutation.isPending}
              >
                {label('Add', 'إضافة')}
              </Button>
            </form>
          </Card>
          <Card title={label('Method routes', 'مسارات طرق الدفع')}>
            <ul>
              {data.routes.map((r, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2 py-1">
                  <span>
                    {[
                      methodName(r.method),
                      r.country,
                      r.marketId && (markets.find((m) => m.id === r.marketId)?.label ?? r.marketId),
                      r.currency,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    : {r.priority}. {data.providers.find((p) => p.id === r.providerId)?.providerKey}
                  </span>
                  {/* Removing is for the whole route, so it stands on its first provider. */}
                  {r.priority === 0 &&
                    (removing === i ? (
                      <>
                        <span>
                          {label(
                            'Remove this route? Online payment may stop there.',
                            'هل تريد إزالة هذا المسار؟ قد يتوقف الدفع الإلكتروني هناك.',
                          )}
                        </span>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={mutation.isPending}
                          onClick={() => {
                            setRemoving(null);
                            const {
                              method: of,
                              country: at,
                              marketId: market,
                              currency: money,
                            } = r;
                            mutation.mutate(() =>
                              routeFn({
                                data: {
                                  method: of,
                                  country: at,
                                  marketId: market,
                                  currency: money,
                                  providerIds: [],
                                },
                              }),
                            );
                          }}
                        >
                          {label('Yes, remove', 'نعم، إزالة')}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>
                          {label('Keep', 'إبقاء')}
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" variant="quiet" onClick={() => setRemoving(i)}>
                        {label('Remove', 'إزالة')}
                      </Button>
                    ))}
                </li>
              ))}
            </ul>
            <form
              className="grid items-end gap-3 sm:grid-cols-3"
              onSubmit={(e) => {
                e.preventDefault();
                mutation.mutate(() =>
                  routeFn({
                    data: {
                      method,
                      country: country || null,
                      marketId: marketId || null,
                      currency: currency || null,
                      providerIds: selected,
                    },
                  }),
                );
              }}
            >
              <ListField
                label={label('Method', 'الطريقة')}
                options={methods.map((id) => ({ id, name: methodName(id), detail: id }))}
                own={ownMethod}
                data-testid="route-method"
                value={method || undefined}
                onChange={(id) => setMethod(id ?? '')}
              />
              <CountryField
                empty={all}
                data-testid="route-country"
                value={country || undefined}
                onChange={(id) => setCountry(id ?? '')}
              />
              <MarketSelect
                optional={all}
                value={marketId || undefined}
                onChange={(id) => setMarketId(id ?? '')}
              />
              <ListField
                label={label('Currency', 'العملة')}
                options={currencies.map((id) => ({ id, name: id, detail: currencyNames.of(id) }))}
                empty={all}
                data-testid="route-currency"
                value={currency || undefined}
                onChange={(id) => setCurrency(id ?? '')}
              />
              <label className="ws-field">
                <span className="ws-field__label">
                  {label('Ordered providers', 'المزودون بالترتيب')}
                </span>
                <select
                  className={selectStyle}
                  multiple
                  value={selected}
                  onChange={(e) =>
                    setSelected(Array.from(e.target.selectedOptions, (o) => o.value))
                  }
                >
                  {data.providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.providerKey} ({p.mode})
                    </option>
                  ))}
                </select>
                {/* Saving a route with no provider would remove it (the API's rule). */}
                {selected.length === 0 && (
                  <span id="route-needs-provider" className="ws-body-sm">
                    {label(
                      'Click a provider in this list to select it.',
                      'اضغط على مزود في هذه القائمة لاختياره.',
                    )}
                  </span>
                )}
              </label>
              <Button
                type="submit"
                className="justify-self-start"
                aria-describedby={selected.length === 0 ? 'route-needs-provider' : undefined}
                disabled={mutation.isPending || selected.length === 0}
              >
                {label('Save route', 'حفظ المسار')}
              </Button>
            </form>
          </Card>
        </>
      )}
    </div>
  );
}
