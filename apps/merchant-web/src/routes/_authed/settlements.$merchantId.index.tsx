import { useInfiniteQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { StoreAccount } from '../../components/store-account';
import { Alert, Badge, Button, Card, Empty, Loading, PageHead } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { said, SaidError } from '../../lib/outcome';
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
      if (!r.ok) throw new SaidError(describe(r.error));
      return r.value;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const items = (query.data?.pages ?? []).flatMap((p) => p.items);
  const day = (iso: string) => new Date(iso).toLocaleDateString(locale === 'ar' ? 'ar' : 'en-GB');
  return (
    <div className="space-y-6">
      <PageHead
        back={{ to: '/', label: t.branch.back }}
        title={
          <>
            {membership?.merchantName} · {t.settlements.title}
          </>
        }
        intro={t.settlements.intro}
      />
      <StoreAccount merchantId={merchantId} details />
      {query.isPending && <Loading shape="table">{t.common.loading}</Loading>}
      {query.isError && <Alert>{said(query.error, t.settlements.loadFailed)}</Alert>}
      {query.isSuccess && items.length === 0 && (
        <Card>
          <Empty icon="cash" data-testid="settlements-empty">
            {t.settlements.empty}
          </Empty>
        </Card>
      )}
      {items.length > 0 && (
        <Card>
          <div className="-mx-4 overflow-x-auto sm:mx-0">
            <table className="ws-table" data-testid="settlements-table">
              <thead className="text-text-muted">
                <tr>
                  <th>{t.settlements.period}</th>
                  <th>{t.settlements.status}</th>
                  <th className="ws-end whitespace-nowrap">{t.settlements.payable}</th>
                  <th className="ws-end whitespace-nowrap">{t.settlements.receivable}</th>
                  <th className="ws-end whitespace-nowrap">{t.settlements.paid}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((s) => (
                  <tr key={s.id} data-testid={`settlement-${s.id}`}>
                    <td>
                      <Link
                        to="/settlements/$merchantId/$statementId"
                        params={{ merchantId, statementId: s.id }}
                        className="link"
                      >
                        <bdi>
                          {s.periodStart ? day(s.periodStart) : t.settlements.firstStatement}
                        </bdi>
                        {' – '}
                        <bdi>{day(s.periodEnd)}</bdi>
                      </Link>
                    </td>
                    <td>
                      <Badge tone={s.status === 'PAID' ? 'green' : 'slate'}>
                        {t.settlements.statusNames[s.status] ?? s.status}
                      </Badge>
                    </td>
                    <td className="ws-end whitespace-nowrap">
                      <bdi dir="ltr">{signedMoney(s.payableMinor, s.exponent, s.currency)}</bdi>
                    </td>
                    <td className="ws-end whitespace-nowrap">
                      <bdi dir="ltr">{signedMoney(s.receivableMinor, s.exponent, s.currency)}</bdi>
                    </td>
                    <td className="ws-end whitespace-nowrap">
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
