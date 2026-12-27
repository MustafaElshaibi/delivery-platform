import {
  type GeoJSONStoreFeatures,
  TerraDraw,
  TerraDrawPolygonMode,
  TerraDrawSelectMode,
  ValidateNotSelfIntersecting,
} from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import type { MapEngine } from './engine';
import { type Ring, roundRing } from './geometry';
import type { Position } from './types';

export type ZoneTool = 'draw' | 'edit' | 'erase';
const LINE = '#ab3601';
const FILL = '#ff5a00';
const HISTORY = 50;

/** Drawing and correcting the outline of a zone by hand, on top of a `MapEngine`. */
export class ZoneDraw {
  private draw: TerraDraw | null = null;
  private rings: Ring[] = [];
  private past: Ring[][] = [];
  private tool: ZoneTool = 'draw';

  constructor(
    private readonly engine: MapEngine,
    private readonly onChange: (rings: Ring[], canUndo: boolean) => void,
  ) {
    engine.busy = true;
    engine.onRestyled = () => this.attach();
    if (engine.map.getSource('ws-pins')) this.attach();
    engine.map.getCanvas().addEventListener('click', this.erase, true);
  }

  /** Replaces what is drawn (another zone was opened); forgets the steps to undo. */
  load(rings: Ring[]): void {
    this.past = [];
    this.rings = rings;
    this.show();
  }

  use(tool: ZoneTool): void {
    this.tool = tool;
    if (!this.draw) return;
    this.draw.setMode(tool === 'draw' ? 'polygon' : tool === 'edit' ? 'select' : 'static');
    if (tool === 'edit' && this.rings.length === 1) {
      const only = this.features()[0];
      if (only?.id !== undefined) this.draw.selectFeature(only.id);
    }
  }

  undo(): void {
    const before = this.past.pop();
    if (!before) return;
    this.rings = before;
    this.show();
    this.onChange(this.rings, this.past.length > 0);
  }

  clear(): void {
    this.commit([]);
    this.show();
  }

  remove(): void {
    this.engine.busy = false;
    this.engine.onRestyled = null;
    this.engine.map.getCanvas().removeEventListener('click', this.erase, true);
    if (this.draw?.enabled) this.draw.stop();
    this.draw = null;
  }

  private commit(rings: Ring[]): void {
    this.past = [...this.past, this.rings].slice(-HISTORY);
    this.rings = rings;
    this.onChange(rings, true);
  }

  private features(): GeoJSONStoreFeatures[] {
    return (this.draw?.getSnapshot() ?? []).filter(
      (f) => f.geometry.type === 'Polygon' && f.properties.mode === 'polygon',
    );
  }

  private read(): Ring[] {
    return this.features().map((f) =>
      roundRing((f.geometry.coordinates as Position[][])[0]!.map(([x, y]) => [x, y])),
    );
  }

  /** A new base map drops every layer, so the tool starts again with the same outline. */
  private attach(): void {
    if (this.draw?.enabled) this.draw.stop();
    const outline = {
      fillColor: FILL,
      fillOpacity: 0.2,
      outlineColor: LINE,
      outlineWidth: 3,
    } as const;
    this.draw = new TerraDraw({
      adapter: new TerraDrawMapLibreGLAdapter({ map: this.engine.map }),
      modes: [
        new TerraDrawPolygonMode({
          validation: (feature, { updateType }) =>
            updateType === 'finish' || updateType === 'commit'
              ? ValidateNotSelfIntersecting(feature)
              : { valid: true },
          styles: { ...outline, closingPointColor: LINE, closingPointWidth: 7 },
        }),
        new TerraDrawSelectMode({
          // Delete and Escape are for the page; the tools are buttons.
          flags: {
            polygon: {
              feature: {
                draggable: true,
                selfIntersectable: false,
                coordinates: { midpoints: true, draggable: true, deletable: true },
              },
            },
          },
          styles: {
            selectedPolygonColor: FILL,
            selectedPolygonFillOpacity: 0.2,
            selectedPolygonOutlineColor: LINE,
            selectedPolygonOutlineWidth: 3,
            selectionPointColor: '#ffffff',
            selectionPointOutlineColor: LINE,
            selectionPointOutlineWidth: 3,
            selectionPointWidth: 6,
            midPointColor: LINE,
            midPointOutlineColor: '#ffffff',
            midPointWidth: 4,
            midPointOutlineWidth: 1.5,
          },
        }),
      ],
    });
    this.draw.on('finish', () => this.commit(this.read()));
    this.draw.start();
    this.show();
  }

  private show(): void {
    if (!this.draw?.enabled) return;
    this.draw.clear();
    this.draw.addFeatures(
      this.rings.map((ring) => ({
        type: 'Feature',
        properties: { mode: 'polygon' },
        geometry: { type: 'Polygon', coordinates: [ring] },
      })),
    );
    this.use(this.tool);
  }

  private readonly erase = (event: MouseEvent): void => {
    if (this.tool !== 'erase' || !this.draw) return;
    const hit = this.draw
      .getFeaturesAtPointerEvent(event)
      .find((f) => f.properties.mode === 'polygon');
    if (hit?.id === undefined) return;
    this.draw.removeFeatures([hit.id]);
    this.commit(this.read());
  };
}
