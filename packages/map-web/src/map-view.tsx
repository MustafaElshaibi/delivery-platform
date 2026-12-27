import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { MapEngine } from './engine';
import { textsFor } from './texts';
import type { Bounds, MapContent, MapLocale, MapTheme, MapTiles, Position } from './types';

/** Central Aden, for a map with nothing on it and no stated area. */
const FALLBACK_CENTER: Position = [45.02, 12.8];

export interface MapViewProps extends MapContent {
  tiles: MapTiles | null;
  locale: MapLocale;
  /** What the map is of, for people who cannot see it. The same facts must be on the page as text. */
  label: string;
  className?: string;
  theme?: MapTheme;
  /** Clicked pin. */
  onPin?: (id: string) => void;
  /** Clicked place without a pin. */
  onPoint?: (at: Position) => void;
  /** The map moves to show this; a new object moves it again. */
  focus?: { bounds: Bounds } | { at: Position; zoom?: number } | null;
  /** When this changes, the map shows all its content (another market was chosen). */
  fitKey?: string;
  /** Once per map, for a tool that works on it. */
  onReady?: (engine: MapEngine) => (() => void) | void;
  /** Shown over the map. */
  children?: ReactNode;
}

/**
 * The map of the consoles. MapLibre is loaded in the browser only, when a map is first shown.
 * Without WebGL or a map provider the page keeps working (docs/maps.md).
 */
export function MapView({
  tiles,
  locale,
  label,
  className = '',
  theme: initialTheme = 'light',
  onPin,
  onPoint,
  focus,
  fitKey = '',
  onReady,
  children,
  areas,
  pins,
  route,
  reach,
}: MapViewProps) {
  const t = textsFor(locale);
  const box = useRef<HTMLDivElement>(null);
  const engine = useRef<MapEngine | null>(null);
  const events = useRef({ onPin, onPoint, onReady });
  events.current = { onPin, onPoint, onReady };
  const content = useRef<MapContent>({});
  content.current = { areas, pins, route, reach };
  const [state, setState] = useState<'loading' | 'vector' | 'raster' | 'none' | 'failed'>(
    'loading',
  );
  const [theme, setTheme] = useState<MapTheme>(initialTheme);
  const [ready, setReady] = useState(false);
  const tilesKey = JSON.stringify(tiles);

  useEffect(() => {
    let stopped = false;
    let cleanup: (() => void) | void;
    setState('loading');
    void import('./engine')
      .then(({ MapEngine }) => {
        if (stopped || !box.current) return;
        const area = tiles?.bounds;
        const created = new MapEngine(
          box.current,
          tiles,
          locale,
          theme,
          {
            bounds: area ? [area.west, area.south, area.east, area.north] : null,
            center: FALLBACK_CENTER,
          },
          () => events.current,
          (source) => !stopped && setState(source),
        );
        engine.current = created;
        created.setContent(content.current);
        cleanup = events.current.onReady?.(created);
        setReady(true);
      })
      // No WebGL, or the map code could not be loaded.
      .catch(() => !stopped && setState('failed'));
    return () => {
      stopped = true;
      cleanup?.();
      engine.current?.remove();
      engine.current = null;
      setReady(false);
    };
    // The theme has its own effect; the rest is read when the map is made.
  }, [tilesKey, locale]);

  useEffect(() => {
    if (ready) engine.current?.setContent({ areas, pins, route, reach });
  }, [ready, areas, pins, route, reach]);

  const hasContent = Boolean(areas?.length || pins?.length || reach);
  useEffect(() => {
    const bounds = ready && hasContent ? engine.current?.contentBounds() : null;
    if (bounds) engine.current?.fit(bounds);
  }, [ready, fitKey, hasContent]);

  useEffect(() => {
    if (!ready || !focus) return;
    if ('bounds' in focus) engine.current?.fit(focus.bounds);
    else engine.current?.goTo(focus.at, focus.zoom);
  }, [ready, focus]);

  const other: MapTheme = theme === 'light' ? 'dark' : 'light';
  return (
    <div className={`ws-map ${className}`} data-map-source={state} data-map-theme={theme}>
      {/* A map is never mirrored: east stays on the right in Arabic too. */}
      <div ref={box} dir="ltr" role="region" aria-label={label} className="ws-map__canvas" />
      {state === 'loading' && <p className="ws-map__note">{t.loading}</p>}
      {state === 'failed' && <p className="ws-map__note">{t.failed}</p>}
      {state === 'none' && <p className="ws-map__note ws-map__note--small">{t.noBase}</p>}
      {ready && state !== 'failed' && (
        <div className="ws-map__controls">
          <MapButton label={t.zoomIn} onClick={() => engine.current?.zoomBy(1)}>
            <path d="M12 5v14M5 12h14" />
          </MapButton>
          <MapButton label={t.zoomOut} onClick={() => engine.current?.zoomBy(-1)}>
            <path d="M5 12h14" />
          </MapButton>
          <MapButton
            label={t.showAll}
            onClick={() => {
              const bounds = engine.current?.contentBounds();
              if (bounds) engine.current?.fit(bounds);
            }}
          >
            <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />
          </MapButton>
          {state !== 'none' && (
            <MapButton
              label={t[other]}
              onClick={() => {
                setTheme(other);
                void engine.current?.setTheme(other);
              }}
            >
              {other === 'dark' ? (
                <path d="M19 14.5A8 8 0 0 1 9.5 5a8 8 0 1 0 9.5 9.5z" />
              ) : (
                <path d="M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4" />
              )}
            </MapButton>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

function MapButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="ws-map__button"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}
