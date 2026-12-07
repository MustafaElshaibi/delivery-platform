import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Badge, Filter, LoadMore, useYesNo } from '../../components/directory';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { customerOptions, searchCustomers } from '../../server/directory.functions';

export const Route = createFileRoute('/_authed/customers/')({
  // Navigation UX only: the API refuses every call without users.read.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'users.read')) throw redirect({ to: '/' });
  },
  component: CustomersPage,
});

type Filters = Parameters<typeof searchCustomers>[0]['data'];

function CustomersPage() {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const yesNo = useYesNo();
  const optionsFn = useServerFn(customerOptions);
  const searchFn = useServerFn(searchCustomers);
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [filters, setFilters] = useState<Filters>({});
  const options = useQuery({ queryKey: ['customer-options'], queryFn: () => optionsFn() });
  const pages = useInfiniteQuery({
    queryKey: ['customer-directory', filters],
    queryFn: ({ pageParam }) => searchFn({ data: { ...filters, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.ok ? (last.value.nextCursor ?? undefined) : undefined),
    staleTime: 0,
  });
  const set = (name: string) => (value: string) => setDraft((d) => ({ ...d, [name]: value }));
  const failed = pages.data?.pages.find((p) => !p.ok);
  const rows = pages.data?.pages.flatMap((p) => (p.ok ? p.value.items : [])) ?? [];
  const markets = options.data?.ok ? options.data.value.markets : [];

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.directory.customersTitle}</h1>
      <Card>
        <form
          className="grid gap-3 sm:grid-cols-4"
          noValidate
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            const chosen = Object.entries({ ...draft, q: text.trim() }).filter(([, v]) => v);
            setFilters(Object.fromEntries(chosen) as Filters);
          }}
        >
          <div className="sm:col-span-4">
            <TextField
              label={t.directory.customerSearch}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          <Filter
            label={t.directory.market}
            value={draft.marketId ?? ''}
            onChange={set('marketId')}
            options={markets.map((m) => ({ value: m.id, label: `${m.name} (${m.code})` }))}
          />
          <Filter
            label={t.directory.phoneVerified}
            value={draft.phoneVerified ?? ''}
            onChange={set('phoneVerified')}
            options={yesNo}
          />
          <Filter
            label={t.directory.cashBlocked}
            value={draft.cashBlocked ?? ''}
            onChange={set('cashBlocked')}
            options={yesNo}
          />
          <Filter
            label={t.directory.accountSuspended}
            value={draft.suspended ?? ''}
            onChange={set('suspended')}
            options={yesNo}
          />
          <div>
            <Button type="submit" disabled={!hydrated}>
              {t.directory.search}
            </Button>
          </div>
        </form>
      </Card>
      <Card>
        {pages.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
        {pages.data && !failed && rows.length === 0 && (
          <p className="text-sm text-slate-500">{t.directory.none}</p>
        )}
        <ul className="divide-y divide-slate-100" data-testid="customer-directory">
          {rows.map((c) => (
            <li
              key={c.userId}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 text-sm"
              data-testid={`customer-row-${c.userId}`}
            >
              <Link
                to="/customers/$customerId"
                params={{ customerId: c.userId }}
                className="font-medium underline"
              >
                {c.displayName || t.couriers.unnamed}
              </Link>
              <bdi dir="ltr" className="font-mono text-slate-600">
                {c.phoneMasked ?? '—'}
              </bdi>
              <bdi dir="ltr" className="text-slate-600">
                {c.emailMasked ?? ''}
              </bdi>
              <Badge>{c.phoneVerified ? t.users.verified : t.users.unverified}</Badge>
              {c.cashBlocked && <Badge tone="warn">{t.directory.cashBlocked}</Badge>}
              {c.suspended && <Badge tone="warn">{t.directory.accountSuspended}</Badge>}
            </li>
          ))}
        </ul>
        <LoadMore
          show={pages.hasNextPage}
          busy={pages.isFetchingNextPage}
          onClick={() => void pages.fetchNextPage()}
        />
      </Card>
    </div>
  );
}
