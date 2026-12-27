import {
  addProtocol,
  AttributionControl,
  type GeoJSONSource,
  Map as MapLibreMap,
  setWorkerUrl,
} from 'maplibre-gl';
// Served by the console itself: the page policy allows no script from a blob or another origin.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Protocol } from 'pmtiles';
import { boundsOf, circleRing, metersBetween, pointsOf } from './geometry';
import { AREA, LABEL, ROUTE } from './palette';
import { PIN_SCALE, pinName, pinUrl } from './pins';
import { loadStyle, type LoadedStyle } from './style';
import type { Bounds, MapContent, MapLocale, MapPin, MapTheme, MapTiles, Position } from './types';

type Feature = GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>;
const collection = (features: Feature[]): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features,
});

let ready = false;
function prepare() {
  if (ready) return;
  ready = true;
  setWorkerUrl(workerUrl);
  addProtocol('pmtiles', new Protocol().tile);
}

const PIN_LAYERS = ['ws-stores', 'ws-customers', 'ws-couriers'];
/** Positions arrive every few seconds; a courier glides to the new one instead of jumping. */
const GLIDE_MS = 900;
/** Further than this is a correction or a new shift, not a ride. */
const GLIDE_MAX_METERS = 2000;

export interface EngineEvents {
  onPin?: (id: string) => void;
  onPoint?: (at: Position) => void;
}

/** The imperative half of `MapView`: one MapLibre map and what we draw on it. */
export class MapEngine {
  readonly map: MapLibreMap;
  private content: MapContent = {};
  private loaded: LoadedStyle | null = null;
  private theme: MapTheme;
  private shown = new Map<string, Position>();
  private frame = 0;
  private styleRequest = 0;
  private contentRequest = 0;
  private removed = false;
  /** A tool that owns the clicks (zone drawing). */
  busy = false;
  /** Called when a new base map has replaced the layers. */
  onRestyled: (() => void) | null = null;

  constructor(
    container: HTMLElement,
    private readonly tiles: MapTiles | null,
    private readonly locale: MapLocale,
    theme: MapTheme,
    view: { bounds: Bounds | null; center: Position },
    private readonly events: () => EngineEvents,
    private readonly onSource: (source: LoadedStyle['source']) => void,
  ) {
    prepare();
    this.theme = theme;
    this.map = new MapLibreMap({
      container,
      style: { version: 8, sources: {}, layers: [] },
      center: view.center,
      zoom: 12,
      minZoom: 4,
      maxZoom: 20,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      ...(view.bounds
        ? { bounds: view.bounds, fitBoundsOptions: { padding: 48, maxZoom: 16 } }
        : {}),
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new AttributionControl({ compact: false }), 'bottom-right');
    this.map.on('style.load', () => this.draw());
    this.map.on('click', (event) => {
      if (this.busy) return;
      const pin = this.pinAt(event.point);
      if (pin) this.events().onPin?.(pin);
      else this.events().onPoint?.([event.lngLat.lng, event.lngLat.lat]);
    });
    this.map.on('mousemove', (event) => {
      if (!this.busy) this.map.getCanvas().style.cursor = this.pinAt(event.point) ? 'pointer' : '';
    });
    void this.setTheme(theme);
  }

  private pinAt(point: { x: number; y: number }): string | null {
    const layers = PIN_LAYERS.filter((id) => this.map.getLayer(id));
    if (layers.length === 0) return null;
    const [hit] = this.map.queryRenderedFeatures([point.x, point.y], { layers });
    return hit ? String(hit.properties.id) : null;
  }

  async setTheme(theme: MapTheme): Promise<void> {
    const request = ++this.styleRequest;
    const loaded = await loadStyle(this.tiles, theme, this.locale);
    if (this.removed || request !== this.styleRequest) return;
    this.theme = theme;
    this.loaded = loaded;
    this.map.setStyle(loaded.style, { diff: false });
    this.onSource(loaded.source);
  }

  setContent(content: MapContent): void {
    this.content = content;
    this.draw();
  }

  fit(bounds: Bounds, maxZoom = 16): void {
    this.map.fitBounds(bounds, { padding: 56, maxZoom, duration: this.motion(600) });
  }

  goTo(center: Position, zoom?: number): void {
    this.map.easeTo({
      center,
      zoom: Math.max(this.map.getZoom(), zoom ?? 15),
      duration: this.motion(600),
    });
  }

  zoomBy(step: number): void {
    this.map.easeTo({ zoom: this.map.getZoom() + step, duration: this.motion(200) });
  }

  /** Everything on the map: areas, pins and the route. */
  contentBounds(): Bounds | null {
    const { areas = [], pins = [], route, reach } = this.content;
    return boundsOf([
      ...areas.flatMap((a) => pointsOf(a.boundary)),
      ...pins.map((p) => p.at),
      ...(route?.line ?? []),
      ...(reach ? circleRing(reach.at, reach.radiusMeters) : []),
    ]);
  }

  remove(): void {
    this.removed = true;
    cancelAnimationFrame(this.frame);
    this.map.remove();
  }

  private motion(ms: number): number {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ms;
  }

  private draw(): void {
    if (this.removed || !this.loaded || !this.map.style?._loaded) return;
    this.addLayers();
    const { areas = [], route, reach } = this.content;
    this.source('ws-areas').setData(
      collection(
        areas.map((a) => ({
          type: 'Feature',
          properties: { id: a.id, name: a.name, tone: a.tone },
          geometry: a.boundary as GeoJSON.Polygon | GeoJSON.MultiPolygon,
        })),
      ),
    );
    this.source('ws-reach').setData(
      collection(
        reach
          ? [
              {
                type: 'Feature',
                properties: {},
                geometry: {
                  type: 'Polygon',
                  coordinates: [circleRing(reach.at, reach.radiusMeters)],
                },
              },
            ]
          : [],
      ),
    );
    this.source('ws-route').setData(
      collection(
        route && route.line.length > 1
          ? [
              {
                type: 'Feature',
                properties: { kind: route.kind },
                geometry: { type: 'LineString', coordinates: route.line },
              },
            ]
          : [],
      ),
    );
    void this.drawPins();
  }

  private source(id: string): GeoJSONSource {
    return this.map.getSource(id) as GeoJSONSource;
  }

  private async drawPins(): Promise<void> {
    const request = ++this.contentRequest;
    const pins = this.content.pins ?? [];
    await Promise.all(
      [...new Map(pins.map((p) => [pinName(p), p])).values()].map((p) => this.addImage(p)),
    );
    if (this.removed || request !== this.contentRequest || !this.map.getSource('ws-pins')) return;
    cancelAnimationFrame(this.frame);
    const from = new Map(this.shown);
    const glides = (pin: MapPin) => {
      const start = from.get(pin.id);
      return pin.shape === 'courier' && start && metersBetween(start, pin.at) < GLIDE_MAX_METERS;
    };
    const started = performance.now();
    const duration = pins.some((p) => glides(p) && metersBetween(from.get(p.id)!, p.at) > 1)
      ? this.motion(GLIDE_MS)
      : 0;
    const step = () => {
      const passed = duration === 0 ? 1 : Math.min(1, (performance.now() - started) / duration);
      const eased = 1 - (1 - passed) ** 3;
      this.shown = new Map(
        pins.map((pin) => {
          const start = glides(pin) ? from.get(pin.id)! : pin.at;
          return [
            pin.id,
            [
              start[0] + (pin.at[0] - start[0]) * eased,
              start[1] + (pin.at[1] - start[1]) * eased,
            ] as Position,
          ];
        }),
      );
      this.source('ws-pins')?.setData(
        collection(
          pins.map((pin) => ({
            type: 'Feature',
            properties: {
              id: pin.id,
              shape: pin.shape,
              image: pinName(pin),
              label: pin.label ?? '',
              order: pin.selected ? 1 : 0,
            },
            geometry: { type: 'Point', coordinates: this.shown.get(pin.id)! },
          })),
        ),
      );
      if (passed < 1) this.frame = requestAnimationFrame(step);
    };
    step();
  }

  private async addImage(pin: MapPin): Promise<void> {
    const name = pinName(pin);
    if (this.map.hasImage(name)) return;
    const image = new Image();
    image.src = pinUrl(pin);
    await image.decode();
    if (!this.removed && !this.map.hasImage(name)) {
      this.map.addImage(name, image, { pixelRatio: PIN_SCALE });
    }
  }

  private addLayers(): void {
    const { map } = this;
    if (map.getSource('ws-pins')) return;
    const empty = { type: 'geojson' as const, data: collection([]) };
    for (const id of ['ws-areas', 'ws-reach', 'ws-route', 'ws-pins']) map.addSource(id, empty);
    const area = AREA[this.theme];
    const byTone = <T extends string | number>(pick: (a: (typeof area)['zone']) => T) =>
      [
        'match',
        ['get', 'tone'],
        ...Object.entries(area).flatMap(([tone, look]) => [tone, pick(look)]),
        pick(area.zone),
      ] as never;
    const label = LABEL[this.theme];
    const route = ROUTE[this.theme];
    const text = this.loaded!.labels;
    map.addLayer({
      id: 'ws-area-fill',
      type: 'fill',
      source: 'ws-areas',
      paint: { 'fill-color': byTone((a) => a.fill), 'fill-opacity': byTone((a) => a.opacity) },
    });
    map.addLayer({
      id: 'ws-area-line',
      type: 'line',
      source: 'ws-areas',
      layout: { 'line-join': 'round' },
      paint: { 'line-color': byTone((a) => a.line), 'line-width': byTone((a) => a.width) },
    });
    map.addLayer({
      id: 'ws-reach-line',
      type: 'line',
      source: 'ws-reach',
      paint: { 'line-color': route.line, 'line-width': 2, 'line-dasharray': [3, 2] },
    });
    const width = (extra: number) =>
      ['interpolate', ['linear'], ['zoom'], 11, 3 + extra, 16, 7 + extra] as never;
    const line = { 'line-cap': 'round' as const, 'line-join': 'round' as const };
    map.addLayer({
      id: 'ws-route-casing',
      type: 'line',
      source: 'ws-route',
      filter: ['==', ['get', 'kind'], 'road'],
      layout: line,
      paint: { 'line-color': route.casing, 'line-width': width(4) },
    });
    map.addLayer({
      id: 'ws-route-line',
      type: 'line',
      source: 'ws-route',
      filter: ['==', ['get', 'kind'], 'road'],
      layout: line,
      paint: { 'line-color': route.line, 'line-width': width(0) },
    });
    map.addLayer({
      id: 'ws-route-straight',
      type: 'line',
      source: 'ws-route',
      filter: ['==', ['get', 'kind'], 'straight'],
      paint: { 'line-color': route.line, 'line-width': 2.5, 'line-dasharray': [2, 2] },
    });
    if (text) {
      map.addLayer({
        id: 'ws-area-name',
        type: 'symbol',
        source: 'ws-areas',
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Medium'],
          'text-size': 13,
          'text-max-width': 8,
        },
        paint: {
          'text-color': byTone((a) => a.line),
          'text-halo-color': label.halo,
          'text-halo-width': 1.6,
        },
      });
    }
    // Moving things over standing ones: stores, doors, couriers.
    for (const [id, shape] of [
      ['ws-stores', 'store'],
      ['ws-customers', 'customer'],
      ['ws-couriers', 'courier'],
    ] as const) {
      map.addLayer({
        id,
        type: 'symbol',
        source: 'ws-pins',
        filter: ['==', ['get', 'shape'], shape],
        layout: {
          'icon-image': ['get', 'image'],
          'icon-anchor': shape === 'customer' ? 'bottom' : 'center',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.55, 14, 0.85, 16, 1],
          'symbol-sort-key': ['get', 'order'],
          ...(text
            ? {
                'text-field': ['get', 'label'],
                'text-font': ['Noto Sans Medium'],
                'text-size': 12,
                'text-anchor': 'top',
                'text-offset': shape === 'customer' ? [0, 0.3] : [0, 1.5],
                'text-optional': true,
                'text-max-width': 9,
              }
            : {}),
        },
        ...(text
          ? {
              paint: {
                'text-color': label.text,
                'text-halo-color': label.halo,
                'text-halo-width': 1.6,
                'text-opacity': ['step', ['zoom'], 0, 13, 1] as never,
              },
            }
          : {}),
      });
    }
    this.onRestyled?.();
  }
}
