import { useInfiniteQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Alert, Badge, Button, Card } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { useMemberships } from '../../lib/branch';
import { signedMoney } from '../../lib/settlements';
import { listSettlements } from '../../server/settlements.functions';

/** The owner's statements, newest first. Read only; the API shows only statements that are final. */
export const Route = createFileRoute('/_authed/settlements/$merchantId/')({
  component: StatementsPage,
});

function StatementsPage() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const { merchantId } = Route.useParams();
  const memberships = useMemberships();
  const membership = memberships.data?.ok
    ? memberships.data.value.find((m) => m.merchantId === merchantId)
    : undefined;
  const fetchList = useServerFn(listSettlements);
  const query = useInfiniteQuery({
    queryKey: ['settlements', merchantId],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const r = await fetchList({
        data: { merchantId, ...(pageParam ? { cursor: pageParam } : {}) },
      });
      if (!r.ok) throw new Error(describe(r.error));
      return r.value;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const items = (query.data?.pages ?? []).flatMap((p) => p.items);
  const day = (iso: string) => new Date(iso).toLocaleDateString(locale === 'ar' ? 'ar' : 'en-GB');
  return (
    <div className="space-y-6">
      <Link to="/" className="text-sm underline">
        {t.settlements.backHome}
      </Link>
      <h1 className="text-2xl font-semibold">
        {membership?.merchantName} · {t.settlements.title}
      </h1>
      <p className="max-w-3xl text-sm text-slate-600">{t.settlements.intro}</p>
      {query.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
      {query.isError && <Alert>{query.error.message || t.settlements.loadFailed}</Alert>}
      {query.isSuccess && items.length === 0 && (
        <p className="text-sm text-slate-500" data-testid="settlements-empty">
          {t.settlements.empty}
        </p>
      )}
      {items.length > 0 && (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="settlements-table">
              <thead className="text-slate-500">
                <tr>
                  <th className="py-2 text-start font-medium">{t.settlements.period}</th>
                  <th className="py-2 text-start font-medium">{t.settlements.status}</th>
                  <th className="py-2 text-end font-medium">{t.settlements.payable}</th>
                  <th className="py-2 text-end font-medium">{t.settlements.receivable}</th>
                  <th className="py-2 text-end font-medium">{t.settlements.paid}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((s) => (
                  <tr key={s.id} data-testid={`settlement-${s.id}`}>
                    <td className="py-2">
                      <Link
                        to="/settlements/$merchantId/$statementId"
                        params={{ merchantId, statementId: s.id }}
                        className="underline"
                      >
                        <bdi dir="ltr">
                          {s.periodStart ? day(s.periodStart) : t.settlements.firstStatement} →{' '}
                          {day(s.periodEnd)}
                        </bdi>
                      </Link>
                    </td>
                    <td className="py-2">
                      <Badge tone={s.status === 'PAID' ? 'green' : 'slate'}>
                        {t.settlements.statusNames[s.status] ?? s.status}
                      </Badge>
                    </td>
                    <td className="py-2 text-end">
                      <bdi dir="ltr">{signedMoney(s.payableMinor, s.exponent, s.currency)}</bdi>
                    </td>
                    <td className="py-2 text-end">
                      <bdi dir="ltr">{signedMoney(s.receivableMinor, s.exponent, s.currency)}</bdi>
                    </td>
                    <td className="py-2 text-end">
                      <bdi dir="ltr">{signedMoney(s.paidMinor, s.exponent, s.currency)}</bdi>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {query.hasNextPage && (
            <Button
              variant="ghost"
              onClick={() => void query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
            >
              {t.settlements.loadMore}
            </Button>
          )}
        </Card>
      )}
    </div>
  );
}
