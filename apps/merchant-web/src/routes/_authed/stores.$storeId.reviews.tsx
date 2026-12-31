import { useInfiniteQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Stars } from '../../components/stars';
import { Alert, Badge, Button, Card, Empty, Loading } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { said, SaidError } from '../../lib/outcome';
import { useBranch } from '../../lib/branch';
import { orderRef } from '../../lib/order-ref';
import { listReviews } from '../../server/reviews.functions';

/**
 * What customers said about this branch's delivered orders, newest first. Read only: a merchant
 * cannot edit or hide a review, and sees the order reference, never who the customer is.
 */
export const Route = createFileRoute('/_authed/stores/$storeId/reviews')({
  component: ReviewsPage,
});

function ReviewsPage() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const { storeId } = Route.useParams();
  const { store, can } = useBranch(storeId);
  const fetchReviews = useServerFn(listReviews);
  const allowed = can('reviews.view');
  const query = useInfiniteQuery({
    queryKey: ['reviews', storeId],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const r = await fetchReviews({
        data: { storeId, ...(pageParam ? { cursor: pageParam } : {}) },
      });
      if (!r.ok) throw new SaidError(describe(r.error));
      return r.value;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: allowed,
    retry: false,
  });

  if (!store.data?.ok) return null;
  if (!allowed) return <Alert>{t.reviews.notAllowed}</Alert>;
  if (query.isPending) return <Loading>{t.common.loading}</Loading>;
  if (query.isError) return <Alert>{said(query.error, t.reviews.loadFailed)}</Alert>;

  const items = query.data.pages.flatMap((p) => p.items);
  const rating = query.data.pages[0]?.rating ?? null;
  const timeZone = store.data.value.timezone;
  const day = (iso: string) =>
    new Date(iso).toLocaleDateString(locale === 'ar' ? 'ar' : 'en-GB', { timeZone });

  return (
    <div className="space-y-4">
      <p className="max-w-3xl ws-body-sm text-text-muted">{t.reviews.intro}</p>
      <p className="ws-title-lg" data-testid="reviews-summary">
        {rating ? t.reviews.summary(rating.average, rating.count) : t.reviews.noRating}
      </p>
      {items.length === 0 ? (
        <Card>
          <Empty icon="star" data-testid="reviews-empty">
            {t.reviews.empty}
          </Empty>
        </Card>
      ) : (
        <Card>
          <ul className="divide-y divide-border" data-testid="reviews-list">
            {items.map((r) => (
              <li key={r.id} className="space-y-1 py-3" data-testid="review">
                <div className="flex flex-wrap items-center gap-3 ws-body-sm">
                  <Stars value={r.storeRating} label={t.reviews.stars(r.storeRating)} />
                  <span className="text-text-muted">
                    {t.reviews.order} <bdi dir="ltr">{orderRef(r.orderNumber)}</bdi>
                  </span>
                  <span className="text-text-muted">
                    <bdi>{day(r.createdAt)}</bdi>
                  </span>
                  {r.edited && <Badge tone="slate">{t.reviews.edited}</Badge>}
                </div>
                {r.comment ? (
                  // The customer's own words: their direction, their line breaks, never markup.
                  <p dir="auto" className="ws-body-sm whitespace-pre-line">
                    {r.comment}
                  </p>
                ) : (
                  <p className="ws-body-sm text-text-muted">{t.reviews.noComment}</p>
                )}
              </li>
            ))}
          </ul>
          {query.hasNextPage && (
            <Button
              variant="ghost"
              onClick={() => void query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
            >
              {t.reviews.loadMore}
            </Button>
          )}
        </Card>
      )}
    </div>
  );
}
