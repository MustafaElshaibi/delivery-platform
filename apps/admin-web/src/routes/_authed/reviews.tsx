import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useKeptState } from '../../components/kept-state';
import { Filter, LoadMore, useYesNo } from '../../components/directory';
import { useFormatTime } from '../../components/support';
import { Alert, Badge, Button, Card, Loading, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { orderRef } from '../../lib/delivery-labels';
import { listMarkets } from '../../server/geo.functions';
import { listReviews, moderateReview, type AdminReview } from '../../server/reviews.functions';

/** Customer reviews (T-REVIEW-001): filters, and hiding or restoring one with a reason. */
export const Route = createFileRoute('/_authed/reviews')({
  // Navigation UX only: the API refuses every call without reviews.read.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'reviews.read')) throw redirect({ to: '/' });
  },
  component: ReviewsPage,
});

interface Filters {
  marketId: string;
  rating: string;
  hidden: string;
  store: { id: string; name: string } | null;
}

const EMPTY: Filters = { marketId: '', rating: '', hidden: '', store: null };

function ReviewsPage() {
  const t = useT();
  const r = t.reviews;
  const ar = useLocale() === 'ar';
  const describe = useDescribeError();
  const { profile } = Route.useRouteContext();
  const listFn = useServerFn(listReviews);
  const marketsFn = useServerFn(listMarkets);
  const [filters, setFilters] = useKeptState<Filters>('filters', EMPTY);
  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const hidden = useYesNo();
  // Market names need geo.manage; without it the filter is simply not offered.
  const canListMarkets = hasPermission(profile, 'geo.manage');
  const markets = useQuery({
    queryKey: ['markets'],
    queryFn: () => marketsFn(),
    enabled: canListMarkets,
  });

  const reviews = useInfiniteQuery({
    queryKey: ['admin-reviews', filters],
    queryFn: ({ pageParam }) =>
      listFn({
        data: {
          ...(filters.store ? { storeId: filters.store.id } : {}),
          ...(filters.marketId ? { marketId: filters.marketId } : {}),
          ...(filters.rating ? { rating: Number(filters.rating) } : {}),
          ...(filters.hidden ? { hidden: filters.hidden as 'true' } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      }),
    initialPageParam: '' as string,
    getNextPageParam: (last) => (last.ok ? (last.value.nextCursor ?? undefined) : undefined),
    staleTime: 0,
  });
  const failed = reviews.data?.pages.find((p) => !p.ok);
  const rows: AdminReview[] = (reviews.data?.pages ?? []).flatMap((p) =>
    p.ok ? p.value.items : [],
  );

  return (
    <div className="space-y-6">
      <h1 className="ws-title-lg">{r.title}</h1>
      <Card>
        <p className="mb-4 ws-body-sm text-text-muted">{r.intro}</p>
        <div className="grid items-end gap-3 sm:grid-cols-3">
          <Filter
            label={r.ratingFilter}
            value={filters.rating}
            onChange={(rating) => set({ rating })}
            options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))}
          />
          <Filter
            label={r.hiddenFilter}
            value={filters.hidden}
            onChange={(value) => set({ hidden: value })}
            options={hidden}
          />
          {markets.data?.ok && (
            <Filter
              label={r.marketFilter}
              value={filters.marketId}
              onChange={(marketId) => set({ marketId })}
              options={markets.data.markets.map((m) => ({ value: m.id, label: m.name }))}
            />
          )}
        </div>
        {filters.store && (
          <p
            className="mt-3 flex flex-wrap items-center gap-2 ws-body-sm"
            data-testid="store-filter"
          >
            {r.oneStore} <bdi className="font-medium">{filters.store.name}</bdi>
            <Button type="button" variant="ghost" onClick={() => set({ store: null })}>
              {r.allStores}
            </Button>
          </p>
        )}
      </Card>
      <Card>
        {reviews.isPending && <Loading>{t.common.loading}</Loading>}
        {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
        {reviews.data && !failed && rows.length === 0 && (
          <p className="ws-body-sm text-text-muted" data-testid="no-reviews">
            {r.none}
          </p>
        )}
        {rows.length > 0 && (
          <ul className="divide-y divide-border" data-testid="reviews">
            {rows.map((review) => (
              <ReviewRow
                key={review.id}
                review={review}
                canModerate={hasPermission(profile, 'reviews.moderate')}
                canSeeOrders={hasPermission(profile, 'orders.read')}
                separator={ar ? '،' : ','}
                onStore={() => set({ store: { id: review.storeId, name: review.storeName } })}
              />
            ))}
          </ul>
        )}
        <div className="mt-4">
          <LoadMore
            show={reviews.hasNextPage}
            busy={reviews.isFetchingNextPage}
            onClick={() => void reviews.fetchNextPage()}
          />
        </div>
      </Card>
    </div>
  );
}

function ReviewRow({
  review,
  canModerate,
  canSeeOrders,
  separator,
  onStore,
}: {
  review: AdminReview;
  canModerate: boolean;
  canSeeOrders: boolean;
  separator: string;
  onStore: () => void;
}) {
  const t = useT();
  const r = t.reviews;
  const describe = useDescribeError();
  const formatTime = useFormatTime();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const moderateFn = useServerFn(moderateReview);
  const [reason, setReason] = useState('');
  const isHidden = review.hiddenAt !== null;
  const moderate = useMutation({
    mutationFn: () =>
      moderateFn({
        data: { reviewId: review.id, action: isHidden ? 'restore' : 'hide', reason },
      }),
    // Refetched also after a refusal: someone else may have hidden or restored it meanwhile.
    onSuccess: async (result) => {
      if (result.ok) setReason('');
      await queryClient.invalidateQueries({ queryKey: ['admin-reviews'] });
    },
  });
  const reference = orderRef(review.orderNumber);

  return (
    <li className="space-y-2 py-4 ws-body-sm" data-testid={`review-${review.orderId}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <button type="button" className="link" onClick={onStore}>
          <bdi>{review.storeName}</bdi>
        </button>
        <span data-testid="store-rating">{r.storeRating(review.storeRating)}</span>
        {review.courierRating !== null && (
          <span data-testid="courier-rating">
            {r.courierRating(review.courierRating)}
            {review.courierName && (
              <>
                {separator} <bdi>{review.courierName}</bdi>
              </>
            )}
          </span>
        )}
        {canSeeOrders ? (
          <Link to="/orders/$orderId" params={{ orderId: review.orderId }} className="link">
            {r.order} <bdi dir="ltr">{reference}</bdi>
          </Link>
        ) : (
          <span>
            {r.order} <bdi dir="ltr">{reference}</bdi>
          </span>
        )}
        <span className="text-text-muted">{formatTime(review.createdAt)}</span>
        {review.edited && <Badge>{r.edited}</Badge>}
        {isHidden && <Badge tone="warn">{r.hidden}</Badge>}
      </div>
      {review.comment ? (
        // The customer's own words: their direction, their line breaks, never markup.
        <p dir="auto" className="whitespace-pre-line" data-testid="review-comment">
          {review.comment}
        </p>
      ) : (
        <p className="text-text-muted">{r.noComment}</p>
      )}
      {isHidden && (
        <p className="text-text-muted" data-testid="hidden-note">
          {r.hiddenNote(review.hiddenByName ?? '—', formatTime(String(review.hiddenAt)))}{' '}
          <bdi>{review.hiddenReason}</bdi>
        </p>
      )}
      {canModerate && (
        <form
          className="flex flex-wrap items-end gap-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim().length >= 3 && !moderate.isPending) moderate.mutate();
          }}
        >
          <div className="min-w-64 flex-1">
            <TextField
              label={r.reason}
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <Button
            type="submit"
            variant={isHidden ? 'primary' : 'danger'}
            disabled={!hydrated || moderate.isPending || reason.trim().length < 3}
          >
            {isHidden ? r.restore : r.hide}
          </Button>
        </form>
      )}
      {moderate.data && !moderate.data.ok && <Alert>{describe(moderate.data.error)}</Alert>}
    </li>
  );
}
