import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Filter, LoadMore, useYesNo } from '../../components/directory';
import { useKeptState } from '../../components/kept-state';
import { Alert, Badge, Button, Card, Loading, StatusTag, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { courierOptions, searchCouriers } from '../../server/directory.functions';

export const Route = createFileRoute('/_authed/courier-directory/')({
  // Navigation UX only: the API refuses every call without the permissions.
  beforeLoad: ({ context }) => {
    if (
      !hasPermission(context.profile, 'deliveries.manage') ||
      !hasPermission(context.profile, 'courier_cash.read')
    ) {
      throw redirect({ to: '/' });
    }
  },
  component: CourierDirectoryPage,
});

type Filters = Parameters<typeof searchCouriers>[0]['data'];

function CourierDirectoryPage() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const yesNo = useYesNo();
  const optionsFn = useServerFn(courierOptions);
  const searchFn = useServerFn(searchCouriers);
  const [text, setText] = useKeptState('search', '');
  const [draft, setDraft] = useKeptState<Record<string, string>>('draft', {});
  const [filters, setFilters] = useKeptState<Filters>('filters', text ? { q: text } : {});
  const options = useQuery({ queryKey: ['courier-options'], queryFn: () => optionsFn() });
  const pages = useInfiniteQuery({
    queryKey: ['courier-directory', filters],
    queryFn: ({ pageParam }) => searchFn({ data: { ...filters, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.ok ? (last.value.nextCursor ?? undefined) : undefined),
    staleTime: 0, // availability and cash change outside this page
  });
  const set = (name: string) => (value: string) => setDraft((d) => ({ ...d, [name]: value }));
  const failed = pages.data?.pages.find((p) => !p.ok);
  const rows = pages.data?.pages.flatMap((p) => (p.ok ? p.value.items : [])) ?? [];
  const markets = options.data?.ok ? options.data.value.markets : [];
  const cities = options.data?.ok ? options.data.value.cities : [];

  return (
    <div className="space-y-6">
      <h1 className="ws-title-lg">{t.directory.couriersTitle}</h1>
      <Card>
        <form
          className="grid items-end gap-3 sm:grid-cols-3"
          noValidate
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            const chosen = Object.entries({ ...draft, q: text.trim() }).filter(([, v]) => v);
            setFilters(Object.fromEntries(chosen) as Filters);
          }}
        >
          <div className="sm:col-span-3">
            <TextField
              label={t.directory.courierSearch}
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
            label={t.directory.city}
            value={draft.cityId ?? ''}
            onChange={set('cityId')}
            options={cities.map((c) => ({
              value: c.id,
              label: `${locale === 'ar' ? c.nameAr : c.nameEn} (${c.code})`,
            }))}
          />
          <Filter
            label={t.directory.approval}
            value={draft.status ?? ''}
            onChange={set('status')}
            options={['APPLIED', 'APPROVED', 'SUSPENDED', 'REJECTED'].map((s) => ({
              value: s,
              label: t.courierStatus[s] ?? s,
            }))}
          />
          <Filter
            label={t.merchantCouriers.kindFilter}
            value={draft.kind ?? ''}
            onChange={set('kind')}
            options={(['PLATFORM', 'MERCHANT'] as const).map((k) => ({
              value: k,
              label: t.merchantCouriers.kind[k] ?? k,
            }))}
          />
          <Filter
            label={t.couriers.online}
            value={draft.online ?? ''}
            onChange={set('online')}
            options={yesNo}
          />
          <Filter
            label={t.directory.accountSuspended}
            value={draft.suspended ?? ''}
            onChange={set('suspended')}
            options={yesNo}
          />
          <Filter
            label={t.directory.cashOverLimit}
            value={draft.cashOverLimit ?? ''}
            onChange={set('cashOverLimit')}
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
        {pages.isPending && <Loading>{t.common.loading}</Loading>}
        {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
        {pages.data && !failed && rows.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.directory.none}</p>
        )}
        <ul className="divide-y divide-border" data-testid="courier-directory">
          {rows.map((c) => (
            <li
              key={c.courierId}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3 ws-body-sm"
              data-testid={`courier-row-${c.courierId}`}
            >
              <Link
                to="/courier-directory/$courierId"
                params={{ courierId: c.courierId }}
                className="link"
              >
                {c.displayName || t.couriers.unnamed}
              </Link>
              <bdi dir="ltr" className="font-mono text-text-muted">
                {c.phoneMasked ?? '—'}
              </bdi>
              <span>{locale === 'ar' ? c.cityNameAr : c.cityNameEn}</span>
              <Badge>{t.merchantCouriers.kind[c.kind] ?? c.kind}</Badge>
              {c.employerName && <bdi>{t.merchantCouriers.worksFor(c.employerName)}</bdi>}
              <Badge tone={c.online ? 'good' : 'plain'}>
                {c.online ? t.couriers.online : t.couriers.offline}
              </Badge>
              {c.accountSuspended && <Badge tone="warn">{t.directory.accountSuspended}</Badge>}
              <span className="ms-auto" data-status={c.status}>
                <StatusTag status={c.status}>{t.courierStatus[c.status] ?? c.status}</StatusTag>
              </span>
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
