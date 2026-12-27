import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { boundaryFrom, editableRings, type Ring } from './geometry';
import { MapView } from './map-view';
import { textsFor } from './texts';
import type { BoundaryGeometry, MapArea, MapLocale, MapPin, MapTiles } from './types';
import type { ZoneDraw, ZoneTool } from './zone-draw';

const NONE: Ring[] = [];

/**
 * Draws the boundary of a zone on the map. The caller also offers the boundary as text: drawing
 * needs a pointer, and a boundary with holes can only be given as text.
 */
export function ZoneEditor({
  tiles,
  locale,
  label,
  value,
  onChange,
  neighbours,
  pins,
  className,
}: {
  tiles: MapTiles | null;
  locale: MapLocale;
  label: string;
  /** The boundary now, also when it was changed elsewhere (as text). Must not have holes. */
  value: BoundaryGeometry | null;
  onChange: (boundary: BoundaryGeometry | null) => void;
  /** The zones around it, to draw against. */
  neighbours: MapArea[];
  pins?: MapPin[];
  className?: string;
}) {
  const t = textsFor(locale);
  const [tool, setTool] = useState<ZoneTool>(value ? 'edit' : 'draw');
  const [canUndo, setCanUndo] = useState(false);
  const draw = useRef<ZoneDraw | null>(null);
  const report = useRef(onChange);
  report.current = onChange;
  // What the tool reported last: the same value coming back must not restart the drawing.
  const own = useRef<string | null>(null);
  const rings = useMemo(() => (value ? (editableRings(value) ?? NONE) : NONE), [value]);
  const start = useRef({ rings, tool });
  start.current = { rings, tool };

  const onReady = useCallback((engine: ConstructorParameters<typeof ZoneDraw>[0]) => {
    let stopped = false;
    void import('./zone-draw').then(({ ZoneDraw }) => {
      if (stopped) return;
      const created = new ZoneDraw(engine, (next, undoable) => {
        const boundary = boundaryFrom(next);
        own.current = JSON.stringify(boundary);
        setCanUndo(undoable);
        report.current(boundary);
      });
      draw.current = created;
      created.load(start.current.rings);
      created.use(start.current.tool);
    });
    return () => {
      stopped = true;
      draw.current?.remove();
      draw.current = null;
    };
  }, []);

  useEffect(() => {
    if (JSON.stringify(value) === own.current) return;
    own.current = JSON.stringify(value);
    draw.current?.load(rings);
    setCanUndo(false);
  }, [value, rings]);

  const choose = (next: ZoneTool) => {
    setTool(next);
    draw.current?.use(next);
  };
  const areas = useMemo<MapArea[]>(
    () => neighbours.map((a) => ({ ...a, tone: 'neighbour' })),
    [neighbours],
  );
  // The map opens on the zone itself, or on its neighbours when it is new.
  const focus = useMemo(() => {
    const points = start.current.rings.flat();
    if (points.length === 0) return null;
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    return {
      bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as [
        number,
        number,
        number,
        number,
      ],
    };
  }, []);

  return (
    <div className={className}>
      <div className="ws-map-tools" role="group" aria-label={t.tools}>
        {(['draw', 'edit', 'erase'] as const).map((name) => (
          <button
            key={name}
            type="button"
            className={`ws-btn ws-btn--sm ${tool === name ? '' : 'ws-btn--outline'}`}
            aria-pressed={tool === name}
            onClick={() => choose(name)}
          >
            {t[name]}
          </button>
        ))}
        <button
          type="button"
          className="ws-btn ws-btn--sm ws-btn--quiet"
          disabled={!canUndo}
          onClick={() => draw.current?.undo()}
        >
          {t.undo}
        </button>
        <button
          type="button"
          className="ws-btn ws-btn--sm ws-btn--quiet"
          disabled={rings.length === 0}
          onClick={() => {
            draw.current?.clear();
            choose('draw');
          }}
        >
          {t.clear}
        </button>
      </div>
      <p className="ws-body-sm ws-muted ws-map-tools__hint">{t.hints[tool]}</p>
      <MapView
        tiles={tiles}
        locale={locale}
        label={label}
        areas={areas}
        pins={pins}
        focus={focus}
        onReady={onReady}
        className="ws-map--editor"
      />
    </div>
  );
}
