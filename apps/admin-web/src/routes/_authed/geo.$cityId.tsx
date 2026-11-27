import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import type { Messages } from '../../i18n/messages.en';
import {
  type BoundaryGeometry,
  type BoundaryProblem,
  extractBoundary,
  outlineOf,
} from '../../lib/geojson';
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

  return (
    <div className="space-y-6">
      <Link to="/geo" className="text-sm underline">
        {t.city.back}
      </Link>
      <h1 className="text-2xl font-semibold">
        {city && (
          <>
            <bdi>{city.nameEn}</bdi> · <bdi dir="rtl">{city.nameAr}</bdi>
          </>
        )}
        {city && (
          <span className="ms-3 align-middle text-sm font-normal text-slate-500">
            <bdi>{city.code}</bdi> · <bdi>{city.timezone}</bdi> · {statusText(t, city.status)}
          </span>
        )}
      </h1>
      {city?.status === 'INACTIVE' && (
        <p className="text-sm text-amber-700">{t.city.inactiveNote}</p>
      )}
      <Card title={t.city.areas}>
        {areas.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {areas.isError && <Alert>{t.city.loadFailed}</Alert>}
        {areas.data && !areas.data.ok && <Alert>{describe(areas.data.error)}</Alert>}
        {areas.data?.ok && areas.data.areas.length === 0 && (
          <p className="text-sm text-slate-500">{t.city.noAreas}</p>
        )}
        {areas.data?.ok && (
          <ul className="space-y-4">
            {areas.data.areas.map((area) => (
              <AreaItem key={area.id} area={area} cityId={cityId} />
            ))}
          </ul>
        )}
      </Card>
      <CreateAreaCard cityId={cityId} />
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

function AreaItem({ area, cityId }: { area: AreaView; cityId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const updateFn = useServerFn(updateArea);
  const [editing, setEditing] = useState(false);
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

  return (
    <li className="rounded-lg border border-slate-200 p-4" data-testid={`area-${area.name}`}>
      <div className="flex items-start gap-4">
        {geometry.ok && <BoundaryPreview geometry={geometry.geometry} />}
        <div className="flex-1 space-y-1 text-sm">
          <p className="text-base font-medium">
            <bdi>{area.name}</bdi>
          </p>
          <p>
            {t.city.statusLabel}{' '}
            <span data-testid="area-status" data-status={area.status}>
              {statusText(t, area.status)}
            </span>
          </p>
          <p>{t.city.size(area.areaKm2.toLocaleString('en', { maximumFractionDigits: 2 }))}</p>
          {area.crossMarketOverlaps.length > 0 && (
            <p
              className="rounded bg-amber-50 px-2 py-1 text-amber-800"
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
          </div>
        </div>
      </div>
      {editing && (
        <BoundaryForm
          submitLabel={t.city.saveBoundary}
          busy={update.isPending}
          onSubmit={(boundary) => update.mutate({ boundary })}
        />
      )}
    </li>
  );
}

function CreateAreaCard({ cityId }: { cityId: string }) {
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
        {created && (
          <p role="status" className="text-sm text-green-700">
            {t.city.areaCreated(created)}
          </p>
        )}
        {create.data && !create.data.ok && <Alert>{describe(create.data.error)}</Alert>}
        <TextField label={t.city.areaName} value={name} onChange={(e) => setName(e.target.value)} />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={activate}
            onChange={(e) => setActivate(e.target.checked)}
          />
          {t.city.activateNow}
        </label>
        <BoundaryForm
          submitLabel={t.city.createArea}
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

/** GeoJSON paste box with a live outline preview. Positions are [longitude, latitude]. */
function BoundaryForm({
  submitLabel,
  busy,
  disabled = false,
  onSubmit,
}: {
  submitLabel: string;
  busy: boolean;
  disabled?: boolean;
  onSubmit: (boundary: BoundaryGeometry) => void;
}) {
  const t = useT();
  const hydrated = useHydrated();
  const [text, setText] = useState('');
  const parsed = text.trim() ? extractBoundary(text) : null;

  return (
    <form
      className="mt-4 space-y-3"
      noValidate
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        if (parsed?.ok) onSubmit(parsed.geometry);
      }}
    >
      <label className="block text-sm">
        <span className="mb-1 block font-medium text-slate-700">{t.boundary.label}</span>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={6}
          dir="ltr"
          spellCheck={false}
          className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs"
          placeholder='{"type":"Polygon","coordinates":[[[44.18,15.35],[44.22,15.35],[44.22,15.39],[44.18,15.39],[44.18,15.35]]]}'
        />
        <span className="mt-1 block text-xs text-slate-500">{t.boundary.help}</span>
      </label>
      {parsed && !parsed.ok && (
        <p
          className="text-sm text-red-600"
          data-testid="boundary-parse-error"
          data-problem={parsed.problem.code}
        >
          {boundaryProblem(t, parsed.problem)}
        </p>
      )}
      {parsed?.ok && <BoundaryPreview geometry={parsed.geometry} />}
      <Button type="submit" disabled={!hydrated || busy || disabled || !parsed?.ok}>
        {submitLabel}
      </Button>
    </form>
  );
}

/** Outline only (no map tiles until D-020): enough to spot a wrong or swapped shape. */
function BoundaryPreview({ geometry }: { geometry: BoundaryGeometry }) {
  const t = useT();
  const outline = outlineOf(geometry, 120);
  if (!outline) return null;
  const [minLng, minLat, maxLng, maxLat] = outline.bbox;
  const pad = 4;
  return (
    <figure className="text-xs text-slate-500" data-testid="boundary-preview">
      <svg
        role="img"
        aria-label={t.boundary.outline}
        width={outline.width + pad * 2}
        height={outline.height + pad * 2}
        viewBox={`${-pad} ${-pad} ${outline.width + pad * 2} ${outline.height + pad * 2}`}
        className="rounded border border-slate-200 bg-slate-50"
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
