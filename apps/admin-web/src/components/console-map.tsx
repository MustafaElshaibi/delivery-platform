import { type BoundaryGeometry, type MapTiles, MapView, type MapViewProps } from '@dp/map-web';
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useLocale } from '../i18n/i18n';
import { mapTiles } from '../server/maps.functions';

/** The map the platform or a market has switched on; null while it loads or when there is none. */
export function useMapTiles(marketId?: string): { tiles: MapTiles | null; loaded: boolean } {
  const tilesFn = useServerFn(mapTiles);
  const query = useQuery({
    queryKey: ['map-tiles', marketId ?? 'PLATFORM'],
    queryFn: () => tilesFn({ data: marketId ? { marketId } : {} }),
    staleTime: 10 * 60_000,
  });
  return { tiles: query.data?.ok ? query.data.value : null, loaded: !query.isPending };
}

/** `MapView` with the console's map, language and theme. */
export function ConsoleMap({
  marketId,
  ...props
}: Omit<MapViewProps, 'tiles' | 'locale'> & { marketId?: string }) {
  const locale = useLocale();
  const { tiles, loaded } = useMapTiles(marketId);
  if (!loaded) return <div className={`ws-skeleton ws-map ${props.className ?? ''}`} />;
  return <MapView {...props} tiles={tiles} locale={locale} />;
}

export const parseBoundary = (json: string) => JSON.parse(json) as BoundaryGeometry;
