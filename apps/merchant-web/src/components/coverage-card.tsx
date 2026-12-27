import { type BoundaryGeometry, type MapArea, type MapPin, MapView } from '@dp/map-web';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useMemo } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { getCoverageMap, getMapTiles } from '../server/maps.functions';
import { Alert, Badge, Card } from './ui';

/**
 * The branch and its delivery zones. Read-only: coverage decides who may order and what is
 * charged, so Operations keep it (docs/open-decisions.md, D-163).
 */
export function CoverageCard({ storeId, storeName }: { storeId: string; storeName: string }) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const coverageFn = useServerFn(getCoverageMap);
  const tilesFn = useServerFn(getMapTiles);
  const coverage = useQuery({
    queryKey: ['coverage-map', storeId],
    queryFn: () => coverageFn({ data: { storeId } }),
  });
  const value = coverage.data?.ok ? coverage.data.value : null;
  const cityId = value?.cityId;
  const tiles = useQuery({
    queryKey: ['map-tiles', cityId],
    queryFn: () => tilesFn({ data: { cityId: cityId! } }),
    enabled: cityId !== undefined,
    staleTime: 10 * 60_000,
  });
  const content = useMemo(() => {
    if (!value) return null;
    const at: [number, number] = [value.location.lng, value.location.lat];
    return {
      areas: value.areas.map((a): MapArea => ({
        id: a.id,
        name: a.name,
        tone: a.served && a.active ? 'served' : 'inactive',
        boundary: JSON.parse(a.boundaryJson) as BoundaryGeometry,
      })),
      pins: [
        { id: storeId, shape: 'store', icon: 'shop', tone: 'store', at, label: storeName },
      ] satisfies MapPin[],
      reach:
        value.maxDistanceMeters === null ? null : { at, radiusMeters: value.maxDistanceMeters },
    };
  }, [value, storeId, storeName]);
  if (coverage.data && !coverage.data.ok) {
    return (
      <Card title={t.coverage.title}>
        <Alert>{describe(coverage.data.error)}</Alert>
      </Card>
    );
  }
  if (!value || !content || tiles.isPending) return null;
  // Served zones first, by name within each group.
  const areas = [...value.areas].sort(
    (a, b) => Number(b.served) - Number(a.served) || a.name.localeCompare(b.name, locale),
  );
  return (
    <Card title={t.coverage.title}>
      <div className="space-y-4" data-testid="coverage-card">
        <p className="ws-body-sm ws-muted">{t.coverage.intro}</p>
        <MapView
          tiles={tiles.data?.ok ? tiles.data.value : null}
          locale={locale}
          label={t.coverage.mapLabel}
          {...content}
        />
        {!areas.some((a) => a.served) && <Alert>{t.coverage.none}</Alert>}
        <ul className="flex flex-wrap gap-2">
          {areas.map((a) => (
            <li
              key={a.id}
              className="flex items-center gap-2 rounded-control border border-border px-3 py-2 ws-body-sm"
              data-testid={`zone-${a.name}`}
            >
              <bdi>{a.name}</bdi>
              <Badge tone={a.served && a.active ? 'green' : 'slate'}>
                {!a.served
                  ? t.coverage.notServed
                  : a.active
                    ? t.coverage.served
                    : t.coverage.inactive}
              </Badge>
            </li>
          ))}
        </ul>
        {value.maxDistanceMeters !== null && (
          <p className="ws-body-sm">
            {t.coverage.limit(String(Math.round(value.maxDistanceMeters / 100) / 10))}
          </p>
        )}
        <p className="ws-body-sm ws-muted">
          {t.coverage.change}{' '}
          <Link to="/support" className="link">
            {t.coverage.ask}
          </Link>
        </p>
      </div>
    </Card>
  );
}
