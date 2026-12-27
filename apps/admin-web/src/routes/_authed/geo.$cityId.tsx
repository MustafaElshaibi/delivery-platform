import { editableRings, type MapArea, MapView, pointsOf, ZoneEditor } from '@dp/map-web';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useMemo, useState } from 'react';
import { ConsoleMap, useMapTiles } from '../../components/console-map';
import { RenameForm } from '../../components/rename-form';
import {
  Alert,
  BackLink,
  Button,
  Card,
  Loading,
  Notice,
  StatusTag,
  TextField,
} from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import type { Messages } from '../../i18n/messages.en';
import {
  type BoundaryGeometry,
  type BoundaryProblem,
  extractBoundary,
  outlineOf,
} from '../../lib/geojson';
import { zoneAreas } from '../../lib/live-map';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { createArea, listAreas, listCities, updateArea } from '../../server/geo.functions';

export const Route = createFileRoute('/_authed/geo/$cityId')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'geo.manage')) throw redirect({ to: '/' });
  },
  component: CityPage,
});

const statusText = (t: Messages, status: string) =>
  status === 'ACTIVE' ? t.common.active : status === 'INACTIVE' ? t.common.inactive : status;

/** What is wrong with a pasted boundary, in the reader's language. */
export function boundaryProblem(t: Messages, problem: BoundaryProblem): string {
  return problem.code === 'FEATURE_COUNT'
    ? t.boundary.FEATURE_COUNT(problem.count)
    : t.boundary[problem.code];
}

function CityPage() {
  const t = useT();
  const describe = useDescribeError();
  const { cityId } = Route.useParams();
  const listCitiesFn = useServerFn(listCities);
  const listAreasFn = useServerFn(listAreas);
  const cities = useQuery({ queryKey: ['admin-geo-cities'], queryFn: () => listCitiesFn() });
  const areasKey = ['admin-geo-areas', cityId];
  const areas = useQuery({ queryKey: areasKey, queryFn: () => listAreasFn({ data: { cityId } }) });
  const city = cities.data?.ok ? cities.data.cities.find((c) => c.id === cityId) : undefined;
  const rows = areas.data?.ok ? areas.data.areas : null;
  const zones = useMemo(
    () => (rows ? zoneAreas(rows.map((a) => ({ ...a, active: a.status === 'ACTIVE' }))) : []),
    [rows],
  );

  return (
    <div className="space-y-6">
      <BackLink to="/geo" label={t.city.back} />
      <h1 className="ws-title-lg">
        {city && (
          <>
            <bdi>{city.nameEn}</bdi> · <bdi dir="rtl">{city.nameAr}</bdi>
          </>
        )}
        {city && (
          <span className="ms-3 align-middle ws-body-sm font-normal text-text-muted">
            <bdi>{city.code}</bdi> · <bdi>{city.timezone}</bdi> · {statusText(t, city.status)}
          </span>
        )}
      </h1>
      {city?.status === 'INACTIVE' && (
        <p className="ws-body-sm text-warning">{t.city.inactiveNote}</p>
      )}
      <Card title={t.city.areas}>
        {areas.isPending && <Loading>{t.common.loading}</Loading>}
        {areas.isError && <Alert>{t.city.loadFailed}</Alert>}
        {areas.data && !areas.data.ok && <Alert>{describe(areas.data.error)}</Alert>}
        {areas.data?.ok && areas.data.areas.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.city.noAreas}</p>
        )}
        {zones.length > 0 && (
          <ConsoleMap cityId={cityId} className="mb-4" label={t.city.areas} areas={zones} />
        )}
        {areas.data?.ok && (
          <ul className="space-y-4">
            {areas.data.areas.map((area) => (
              <AreaItem key={area.id} area={area} cityId={cityId} zones={zones} />
            ))}
          </ul>
        )}
      </Card>
      <CreateAreaCard cityId={cityId} zones={zones} />
    </div>
  );
}

interface AreaView {
  id: string;
  name: string;
  status: 'ACTIVE' | 'INACTIVE';
  areaKm2: number;
  boundaryJson: string;
  /** Active areas of other markets overlapping this one (DC-003). */
  crossMarketOverlaps: { areaId: string; areaName: string; cityCode: string; marketCode: string }[];
}

function AreaItem({ area, cityId, zones }: { area: AreaView; cityId: string; zones: MapArea[] }) {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const updateFn = useServerFn(updateArea);
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const update = useMutation({
    mutationFn: (input: { status?: 'ACTIVE' | 'INACTIVE'; boundary?: BoundaryGeometry }) =>
      updateFn({ data: { areaId: area.id, ...input } }),
    onSuccess: (result) => {
      if (result.ok) {
        setEditing(false);
        void queryClient.invalidateQueries({ queryKey: ['admin-geo-areas', cityId] });
      }
    },
  });
  const geometry = extractBoundary(area.boundaryJson);
  const neighbours = useMemo(() => zones.filter((z) => z.id !== area.id), [zones, area.id]);

  return (
    <li className="rounded-control border border-border p-4" data-testid={`area-${area.name}`}>
      <div className="flex flex-wrap items-start gap-4">
        {geometry.ok && <BoundaryPreview geometry={geometry.geometry} />}
        <div className="min-w-0 flex-1 space-y-1 ws-body-sm">
          <p className="ws-title-sm">
            <bdi>{area.name}</bdi>
          </p>
          <p>
            {t.city.statusLabel}{' '}
            <span data-testid="area-status" data-status={area.status}>
              <StatusTag status={area.status}>{statusText(t, area.status)}</StatusTag>
            </span>
          </p>
          <p>{t.city.size(area.areaKm2.toLocaleString('en', { maximumFractionDigits: 2 }))}</p>
          {area.crossMarketOverlaps.length > 0 && (
            <p
              className="rounded-sm bg-warning-soft px-3 py-2 text-warning"
              data-testid="area-overlap-warning"
            >
              {t.city.overlaps(
                area.crossMarketOverlaps
                  .map((o) => t.city.overlapItem(o.areaName, o.cityCode, o.marketCode))
                  .join('; '),
              )}
            </p>
          )}
          {update.data && !update.data.ok && <Alert>{describe(update.data.error)}</Alert>}
          <div className="flex gap-2 pt-2">
            <Button
              variant="ghost"
              disabled={update.isPending}
              onClick={() =>
                update.mutate({ status: area.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' })
              }
            >
              {area.status === 'ACTIVE' ? t.common.deactivate : t.common.activate}
            </Button>
            <Button variant="ghost" onClick={() => setEditing((v) => !v)}>
              {editing ? t.common.cancel : t.city.replaceBoundary}
            </Button>
            <Button variant="ghost" aria-expanded={renaming} onClick={() => setRenaming((v) => !v)}>
              {t.geo.rename}
            </Button>
          </div>
        </div>
      </div>
      {renaming && (
        <div className="mt-4">
          <RenameForm
            kind="area"
            id={area.id}
            code={area.name}
            names={{ name: area.name }}
            onDone={() => setRenaming(false)}
            onSaved={() => queryClient.invalidateQueries({ queryKey: ['admin-geo-areas', cityId] })}
          />
        </div>
      )}
      {editing && (
        <BoundaryForm
          submitLabel={t.city.saveBoundary}
          initial={area.boundaryJson}
          cityId={cityId}
          neighbours={neighbours}
          busy={update.isPending}
          onSubmit={(boundary) => update.mutate({ boundary })}
        />
      )}
    </li>
  );
}

function CreateAreaCard({ cityId, zones }: { cityId: string; zones: MapArea[] }) {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const createFn = useServerFn(createArea);
  const [name, setName] = useState('');
  const [activate, setActivate] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (boundary: BoundaryGeometry) =>
      createFn({
        data: { cityId, name, boundary, status: activate ? 'ACTIVE' : 'INACTIVE' },
      }),
    onSuccess: (result, _boundary) => {
      if (result.ok) {
        setCreated(name);
        setName('');
        void queryClient.invalidateQueries({ queryKey: ['admin-geo-areas', cityId] });
      }
    },
  });

  return (
    <Card title={t.city.addArea}>
      <div className="space-y-4">
        {created && <Notice>{t.city.areaCreated(created)}</Notice>}
        {create.data && !create.data.ok && <Alert>{describe(create.data.error)}</Alert>}
        <TextField label={t.city.areaName} value={name} onChange={(e) => setName(e.target.value)} />
        <label className="ws-choice">
          <input
            type="checkbox"
            checked={activate}
            onChange={(e) => setActivate(e.target.checked)}
          />
          {t.city.activateNow}
        </label>
        <BoundaryForm
          key={created ?? ''}
          submitLabel={t.city.createArea}
          cityId={cityId}
          neighbours={zones}
          busy={create.isPending}
          disabled={name.trim().length === 0}
          onSubmit={(boundary) => {
            setCreated(null);
            create.mutate(boundary);
          }}
        />
      </div>
    </Card>
  );
}

/** Drawing more corners than this by hand helps nobody, and slows the browser down. */
const MAX_DRAWN_CORNERS = 500;

/**
 * The boundary, drawn on the map or typed as GeoJSON; both change the same value. The text is the
 * way in without a pointer, and the only one for a boundary with holes or very many corners.
 * Positions are [longitude, latitude].
 */
function BoundaryForm({
  submitLabel,
  busy,
  disabled = false,
  initial,
  cityId,
  neighbours,
  onSubmit,
}: {
  submitLabel: string;
  busy: boolean;
  disabled?: boolean;
  /** The boundary to change; none for a new area. */
  initial?: string;
  cityId: string;
  /** The other areas of the city. */
  neighbours: MapArea[];
  onSubmit: (boundary: BoundaryGeometry) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const hydrated = useHydrated();
  const { tiles, loaded } = useMapTiles({ cityId });
  const [text, setText] = useState(initial ?? '');
  const parsed = useMemo(() => (text.trim() ? extractBoundary(text) : null), [text]);
  const geometry = parsed?.ok ? parsed.geometry : null;
  const drawable =
    geometry === null ||
    (editableRings(geometry) !== null && pointsOf(geometry).length <= MAX_DRAWN_CORNERS);
  const shape = useMemo<MapArea[]>(
    () => [
      ...neighbours,
      ...(geometry
        ? [{ id: 'this', name: '', tone: 'selected' as const, boundary: geometry }]
        : []),
    ],
    [neighbours, geometry],
  );

  return (
    <form
      className="mt-4 space-y-3"
      noValidate
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        if (geometry) onSubmit(geometry);
      }}
    >
      {loaded && drawable && (
        <ZoneEditor
          tiles={tiles}
          locale={locale}
          label={t.liveMap.drawLabel}
          value={geometry}
          neighbours={neighbours}
          onChange={(boundary) => setText(boundary ? JSON.stringify(boundary) : '')}
        />
      )}
      {loaded && !drawable && (
        <>
          <MapView tiles={tiles} locale={locale} label={t.boundary.outline} areas={shape} />
          <p className="ws-body-sm text-text-muted">{t.liveMap.textOnly}</p>
        </>
      )}
      <p className="ws-body-sm text-text-muted">{t.liveMap.orPaste}</p>
      <label className="ws-field">
        <span className="ws-field__label">{t.boundary.label}</span>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={4}
          dir="ltr"
          spellCheck={false}
          className="ws-input font-mono"
          placeholder='{"type":"Polygon","coordinates":[[[44.18,15.35],[44.22,15.35],[44.22,15.39],[44.18,15.39],[44.18,15.35]]]}'
        />
        <span className="ws-field__hint">{t.boundary.help}</span>
      </label>
      {parsed && !parsed.ok && (
        <p
          className="ws-body-sm text-danger"
          data-testid="boundary-parse-error"
          data-problem={parsed.problem.code}
        >
          {boundaryProblem(t, parsed.problem)}
        </p>
      )}
      {geometry && <BoundaryPreview geometry={geometry} />}
      <Button type="submit" disabled={!hydrated || busy || disabled || !geometry}>
        {submitLabel}
      </Button>
    </form>
  );
}

/** Outline only, without a map: enough to spot a wrong or swapped shape. */
function BoundaryPreview({ geometry }: { geometry: BoundaryGeometry }) {
  const t = useT();
  const outline = outlineOf(geometry, 120);
  if (!outline) return null;
  const [minLng, minLat, maxLng, maxLat] = outline.bbox;
  const pad = 4;
  return (
    <figure className="ws-caption text-text-muted" data-testid="boundary-preview">
      <svg
        role="img"
        aria-label={t.boundary.outline}
        width={outline.width + pad * 2}
        height={outline.height + pad * 2}
        viewBox={`${-pad} ${-pad} ${outline.width + pad * 2} ${outline.height + pad * 2}`}
        className="rounded-sm border border-border bg-surface-sunken"
      >
        <path
          d={outline.path}
          fill="rgb(15 23 42 / 0.12)"
          stroke="rgb(15 23 42)"
          strokeWidth={1}
          fillRule="evenodd"
        />
      </svg>
      <figcaption dir="ltr" className="mt-1 font-mono">
        lat {minLat.toFixed(4)}…{maxLat.toFixed(4)}, lng {minLng.toFixed(4)}…{maxLng.toFixed(4)}
      </figcaption>
    </figure>
  );
}
