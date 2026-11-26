import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, describeFailure, TextField } from '../../components/ui';
import { type BoundaryGeometry, extractBoundary, outlineOf } from '../../lib/geojson';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { createArea, listAreas, listCities, updateArea } from '../../server/geo.functions';

export const Route = createFileRoute('/_authed/geo/$cityId')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'geo.manage')) throw redirect({ to: '/' });
  },
  component: CityPage,
});

function CityPage() {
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
        ← All cities
      </Link>
      <h1 className="text-2xl font-semibold">
        {city ? `${city.nameEn} · ` : ''}
        {city && <span dir="rtl">{city.nameAr}</span>}
        {city && (
          <span className="ml-3 align-middle text-sm font-normal text-slate-500">
            {city.code} · {city.timezone} · {city.status}
          </span>
        )}
      </h1>
      {city?.status === 'INACTIVE' && (
        <p className="text-sm text-amber-700">
          This city is inactive: none of its areas are served until it is activated on the cities
          page.
        </p>
      )}
      <Card title="Service areas">
        {areas.isPending && <p className="text-sm text-slate-500">Loading…</p>}
        {areas.isError && <Alert>Could not load service areas. Try again.</Alert>}
        {areas.data && !areas.data.ok && <Alert>{describeFailure(areas.data.error)}</Alert>}
        {areas.data?.ok && areas.data.areas.length === 0 && (
          <p className="text-sm text-slate-500">No service areas yet.</p>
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
          <p className="text-base font-medium">{area.name}</p>
          <p>
            Status: <span data-testid="area-status">{area.status}</span>
          </p>
          <p>Area: {area.areaKm2.toLocaleString('en', { maximumFractionDigits: 2 })} km²</p>
          {area.crossMarketOverlaps.length > 0 && (
            <p
              className="rounded bg-amber-50 px-2 py-1 text-amber-800"
              data-testid="area-overlap-warning"
            >
              Overlaps areas of other markets:{' '}
              {area.crossMarketOverlaps
                .map((o) => `${o.areaName} (${o.cityCode}, market ${o.marketCode})`)
                .join('; ')}
              . Customers there must choose a market; checkout follows the chosen branch.
            </p>
          )}
          {update.data && !update.data.ok && <Alert>{describeFailure(update.data.error)}</Alert>}
          <div className="flex gap-2 pt-2">
            <Button
              variant="ghost"
              disabled={update.isPending}
              onClick={() =>
                update.mutate({ status: area.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' })
              }
            >
              {area.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
            </Button>
            <Button variant="ghost" onClick={() => setEditing((v) => !v)}>
              {editing ? 'Cancel' : 'Replace boundary'}
            </Button>
          </div>
        </div>
      </div>
      {editing && (
        <BoundaryForm
          submitLabel="Save boundary"
          busy={update.isPending}
          onSubmit={(boundary) => update.mutate({ boundary })}
        />
      )}
    </li>
  );
}

function CreateAreaCard({ cityId }: { cityId: string }) {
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
    <Card title="Add a service area">
      <div className="space-y-4">
        {created && (
          <p role="status" className="text-sm text-green-700">
            Service area {created} created.
          </p>
        )}
        {create.data && !create.data.ok && <Alert>{describeFailure(create.data.error)}</Alert>}
        <TextField label="Area name" value={name} onChange={(e) => setName(e.target.value)} />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={activate}
            onChange={(e) => setActivate(e.target.checked)}
          />
          Activate now
        </label>
        <BoundaryForm
          submitLabel="Create area"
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
        <span className="mb-1 block font-medium text-slate-700">Boundary (GeoJSON)</span>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={6}
          spellCheck={false}
          className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs"
          placeholder='{"type":"Polygon","coordinates":[[[44.18,15.35],[44.22,15.35],[44.22,15.39],[44.18,15.39],[44.18,15.35]]]}'
        />
        <span className="mt-1 block text-xs text-slate-500">
          Paste a Polygon or MultiPolygon, or a Feature/FeatureCollection exported from a tool such
          as geojson.io. Positions are <strong>[longitude, latitude]</strong>.
        </span>
      </label>
      {parsed && !parsed.ok && (
        <p className="text-sm text-red-600" data-testid="boundary-parse-error">
          {parsed.message}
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
  const outline = outlineOf(geometry, 120);
  if (!outline) return null;
  const [minLng, minLat, maxLng, maxLat] = outline.bbox;
  const pad = 4;
  return (
    <figure className="text-xs text-slate-500" data-testid="boundary-preview">
      <svg
        role="img"
        aria-label="Boundary outline"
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
      <figcaption className="mt-1 font-mono">
        lat {minLat.toFixed(4)}…{maxLat.toFixed(4)}, lng {minLng.toFixed(4)}…{maxLng.toFixed(4)}
      </figcaption>
    </figure>
  );
}
