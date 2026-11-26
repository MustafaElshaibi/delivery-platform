import { useForm } from '@tanstack/react-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from 'zod';
import {
  Alert,
  Button,
  Card,
  describeFailure,
  errorMessages,
  TextField,
} from '../../components/ui';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  createCity,
  createMarket,
  createRegion,
  listCities,
  listCountries,
  listMarkets,
  listRegions,
  setCityStatus,
  setCountryStatus,
  setMarketStatus,
  setRegionStatus,
} from '../../server/geo.functions';

export const Route = createFileRoute('/_authed/geo/')({
  // Navigation UX only: the API refuses every geo call without geo.manage.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'geo.manage')) throw redirect({ to: '/' });
  },
  component: GeographyPage,
});

const CITIES_KEY = ['admin-geo-cities'];
const MARKETS_KEY = ['admin-geo-markets'];
const COUNTRIES_KEY = ['admin-geo-countries'];
const regionsKey = (code: string) => ['admin-geo-regions', code];

const regionSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9-]{1,49}$/, 'Lowercase letters, digits or dashes, e.g. aden'),
  nameEn: z.string().trim().min(1, 'Enter the English name').max(100),
  nameAr: z.string().trim().min(1, 'Enter the Arabic name').max(100),
});

const marketSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9-]{1,49}$/, 'Lowercase letters, digits or dashes, e.g. aden-yer'),
  name: z.string().trim().min(1, 'Enter a name').max(100),
  currencyCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/, 'Three-letter ISO code, e.g. YER'),
  countryCode: z.string().regex(/^[A-Z]{2}$/, 'Choose a country'),
  cashRoundingMinor: z
    .string()
    .trim()
    .regex(/^[0-9]{1,7}$/, 'Whole number of minor units, e.g. 100'),
});

const citySchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9-]{1,49}$/, 'Lowercase letters, digits or dashes, e.g. sanaa'),
  nameAr: z.string().trim().min(1, 'Enter the Arabic name').max(100),
  nameEn: z.string().trim().min(1, 'Enter the English name').max(100),
  timezone: z.string().trim().min(1, 'Enter a time zone').max(64),
  marketId: z.uuid('Choose a market'),
  regionId: z.uuid('Choose a region'),
});

function GeographyPage() {
  const queryClient = useQueryClient();
  const listFn = useServerFn(listCities);
  const listMarketsFn = useServerFn(listMarkets);
  const statusFn = useServerFn(setCityStatus);
  const cities = useQuery({ queryKey: CITIES_KEY, queryFn: () => listFn() });
  const markets = useQuery({ queryKey: MARKETS_KEY, queryFn: () => listMarketsFn() });
  const marketList = markets.data?.ok ? markets.data.markets : [];
  const marketCode = (id: string | null) => marketList.find((m) => m.id === id)?.code ?? '—';
  const toggle = useMutation({
    mutationFn: (input: { cityId: string; status: 'ACTIVE' | 'INACTIVE' }) =>
      statusFn({ data: input }),
    onSuccess: (result) => {
      if (result.ok) void queryClient.invalidateQueries({ queryKey: CITIES_KEY });
    },
  });

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Geography</h1>
      <p className="text-sm text-slate-600">
        Countries contain regions (governorates), regions contain cities, and service areas inside a
        city decide where customers can order. Markets decide currency, cash rounding and
        settlement; each market belongs to one country and each city to one market. Everything
        starts <strong>inactive</strong>, and a level can be activated only when the level above it
        is active.
      </p>
      <CountriesCard />
      <MarketsCard
        markets={marketList}
        loading={markets.isPending}
        failure={markets.data && !markets.data.ok ? describeFailure(markets.data.error) : null}
        onChanged={() => queryClient.invalidateQueries({ queryKey: MARKETS_KEY })}
      />
      <Card title="Cities">
        {cities.isPending && <p className="text-sm text-slate-500">Loading…</p>}
        {cities.isError && <Alert>Could not load cities. Try again.</Alert>}
        {cities.data && !cities.data.ok && <Alert>{describeFailure(cities.data.error)}</Alert>}
        {toggle.data && !toggle.data.ok && <Alert>{describeFailure(toggle.data.error)}</Alert>}
        {cities.data?.ok && cities.data.cities.length === 0 && (
          <p className="text-sm text-slate-500">No cities yet. Create the first one below.</p>
        )}
        {cities.data?.ok && cities.data.cities.length > 0 && (
          <table className="w-full text-left text-sm" data-testid="cities">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2">Code</th>
                <th>Name</th>
                <th>Time zone</th>
                <th>Market</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {cities.data.cities.map((city) => (
                <tr
                  key={city.id}
                  className="border-t border-slate-100"
                  data-testid={`city-${city.code}`}
                >
                  <td className="py-2 font-mono">
                    <Link
                      to="/geo/$cityId"
                      params={{ cityId: city.id }}
                      className="font-medium underline"
                    >
                      {city.code}
                    </Link>
                  </td>
                  <td>
                    {city.nameEn} · <span dir="rtl">{city.nameAr}</span>
                  </td>
                  <td>{city.timezone}</td>
                  <td className="font-mono">{marketCode(city.marketId)}</td>
                  <td data-testid="city-status">{city.status}</td>
                  <td className="text-right">
                    <Button
                      variant="ghost"
                      disabled={toggle.isPending}
                      onClick={() =>
                        toggle.mutate({
                          cityId: city.id,
                          status: city.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                        })
                      }
                    >
                      {city.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <CreateCityCard
        markets={marketList}
        onCreated={() => queryClient.invalidateQueries({ queryKey: CITIES_KEY })}
      />
    </div>
  );
}

interface CountryRow {
  code: string;
  nameEn: string;
  nameAr: string;
  dialCode: string;
  status: 'ACTIVE' | 'INACTIVE';
  regionCount: number;
}

function useCountries() {
  const listFn = useServerFn(listCountries);
  const q = useQuery({ queryKey: COUNTRIES_KEY, queryFn: () => listFn() });
  return { query: q, list: (q.data?.ok ? q.data.countries : []) as CountryRow[] };
}

/** Countries (ISO reference data) and the regions of the one being edited. */
function CountriesCard() {
  const queryClient = useQueryClient();
  const { query, list } = useCountries();
  const statusFn = useServerFn(setCountryStatus);
  const [open, setOpen] = useState<string | null>(null);
  const toggle = useMutation({
    mutationFn: (input: { code: string; status: 'ACTIVE' | 'INACTIVE' }) =>
      statusFn({ data: input }),
    onSuccess: async (result) => {
      if (result.ok) await queryClient.invalidateQueries({ queryKey: COUNTRIES_KEY });
    },
  });
  return (
    <Card title="Countries and regions">
      {query.isPending && <p className="text-sm text-slate-500">Loading…</p>}
      {query.data && !query.data.ok && <Alert>{describeFailure(query.data.error)}</Alert>}
      {toggle.data && !toggle.data.ok && <Alert>{describeFailure(toggle.data.error)}</Alert>}
      {list.length > 0 && (
        <table className="w-full text-left text-sm" data-testid="countries">
          <thead className="text-slate-500">
            <tr>
              <th className="py-2">Code</th>
              <th>Name</th>
              <th>Dialling code</th>
              <th>Regions</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((c) => (
              <tr
                key={c.code}
                className="border-t border-slate-100"
                data-testid={`country-${c.code}`}
              >
                <td className="py-2 font-mono">{c.code}</td>
                <td>
                  {c.nameEn} · <span dir="rtl">{c.nameAr}</span>
                </td>
                <td>+{c.dialCode}</td>
                <td>{c.regionCount}</td>
                <td data-testid="country-status">{c.status}</td>
                <td className="space-x-1 text-right">
                  <Button variant="ghost" onClick={() => setOpen(open === c.code ? null : c.code)}>
                    {open === c.code ? 'Hide regions' : 'Regions'}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={toggle.isPending}
                    onClick={() =>
                      toggle.mutate({
                        code: c.code,
                        status: c.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                      })
                    }
                  >
                    {c.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && <RegionsPanel countryCode={open} />}
    </Card>
  );
}

function RegionsPanel({ countryCode }: { countryCode: string }) {
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const listFn = useServerFn(listRegions);
  const createFn = useServerFn(createRegion);
  const statusFn = useServerFn(setRegionStatus);
  const regions = useQuery({
    queryKey: regionsKey(countryCode),
    queryFn: () => listFn({ data: { code: countryCode } }),
  });
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: regionsKey(countryCode) });
    await queryClient.invalidateQueries({ queryKey: COUNTRIES_KEY });
  };
  const toggle = useMutation({
    mutationFn: (input: { regionId: string; status: 'ACTIVE' | 'INACTIVE' }) =>
      statusFn({ data: input }),
    onSuccess: async (result) => {
      if (result.ok) await refresh();
    },
  });
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const form = useForm({
    defaultValues: { code: '', nameEn: '', nameAr: '' },
    validators: { onSubmit: regionSchema },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      setCreated(null);
      const result = await createFn({ data: { countryCode, ...value } });
      if (!result.ok) return setError(describeFailure(result.error));
      setCreated(value.code);
      formApi.reset();
      await refresh();
    },
  });
  const list = regions.data?.ok ? regions.data.regions : [];
  return (
    <section
      className="mt-4 space-y-3 rounded-lg bg-slate-50 p-4"
      data-testid={`regions-${countryCode}`}
    >
      <h3 className="font-semibold">Regions of {countryCode}</h3>
      {toggle.data && !toggle.data.ok && <Alert>{describeFailure(toggle.data.error)}</Alert>}
      {list.length === 0 && <p className="text-sm text-slate-500">No regions yet.</p>}
      <ul className="divide-y divide-slate-200 text-sm">
        {list.map((r) => (
          <li key={r.id} className="flex items-center gap-3 py-2" data-testid={`region-${r.code}`}>
            <span className="font-mono">{r.code}</span>
            <span>
              {r.nameEn} · <span dir="rtl">{r.nameAr}</span>
            </span>
            <span className="ml-auto text-xs" data-testid="region-status">
              {r.status}
            </span>
            <Button
              variant="ghost"
              disabled={toggle.isPending}
              onClick={() =>
                toggle.mutate({
                  regionId: r.id,
                  status: r.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                })
              }
            >
              {r.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
            </Button>
          </li>
        ))}
      </ul>
      <form
        className="grid grid-cols-3 items-end gap-3"
        noValidate
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <div className="col-span-3 space-y-2">
          {error && <Alert>{error}</Alert>}
          {created && (
            <p role="status" className="text-sm text-green-700">
              Region {created} created (inactive).
            </p>
          )}
        </div>
        {(['code', 'nameEn', 'nameAr'] as const).map((name) => (
          <form.Field key={name} name={name}>
            {(f) => (
              <TextField
                label={
                  {
                    code: 'Region code',
                    nameEn: 'Region name (English)',
                    nameAr: 'Region name (Arabic)',
                  }[name]
                }
                name={f.name}
                dir={name === 'nameAr' ? 'rtl' : undefined}
                value={f.state.value}
                onChange={(e) => f.handleChange(e.target.value)}
                errors={errorMessages(f.state.meta.errors)}
              />
            )}
          </form.Field>
        ))}
        <form.Subscribe selector={(st) => st.isSubmitting}>
          {(submitting) => (
            <Button type="submit" disabled={!hydrated || submitting} className="justify-self-start">
              Add region
            </Button>
          )}
        </form.Subscribe>
      </form>
    </section>
  );
}

interface MarketRow {
  id: string;
  code: string;
  name: string;
  countryCode: string | null;
  currencyCode: string;
  cashRoundingMinor: string;
  status: 'ACTIVE' | 'INACTIVE';
}

function MarketsCard({
  markets,
  loading,
  failure,
  onChanged,
}: {
  markets: MarketRow[];
  loading: boolean;
  failure: string | null;
  onChanged: () => Promise<void>;
}) {
  const createFn = useServerFn(createMarket);
  const statusFn = useServerFn(setMarketStatus);
  const countries = useCountries().list;
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const toggle = useMutation({
    mutationFn: (input: { marketId: string; status: 'ACTIVE' | 'INACTIVE' }) =>
      statusFn({ data: input }),
    onSuccess: async (result) => {
      if (result.ok) await onChanged();
    },
  });
  const form = useForm({
    defaultValues: {
      code: '',
      name: '',
      currencyCode: 'YER',
      countryCode: '',
      cashRoundingMinor: '100',
    },
    validators: { onSubmit: marketSchema },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      setCreated(null);
      const result = await createFn({ data: value });
      if (!result.ok) return setError(describeFailure(result.error));
      setCreated(value.code);
      formApi.reset();
      await onChanged();
    },
  });
  const field = (name: 'code' | 'name' | 'currencyCode' | 'cashRoundingMinor', label: string) => (
    <form.Field name={name}>
      {(f) => (
        <TextField
          label={label}
          name={f.name}
          value={f.state.value}
          onChange={(e) => f.handleChange(e.target.value)}
          errors={errorMessages(f.state.meta.errors)}
        />
      )}
    </form.Field>
  );

  return (
    <Card title="Markets">
      {loading && <p className="text-sm text-slate-500">Loading…</p>}
      {failure && <Alert>{failure}</Alert>}
      {toggle.data && !toggle.data.ok && <Alert>{describeFailure(toggle.data.error)}</Alert>}
      {markets.length > 0 && (
        <table className="mb-6 w-full text-left text-sm" data-testid="markets">
          <thead className="text-slate-500">
            <tr>
              <th className="py-2">Code</th>
              <th>Name</th>
              <th>Country</th>
              <th>Currency</th>
              <th>Cash rounding</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {markets.map((m) => (
              <tr key={m.id} className="border-t border-slate-100" data-testid={`market-${m.code}`}>
                <td className="py-2 font-mono">{m.code}</td>
                <td>{m.name}</td>
                <td className="font-mono">{m.countryCode ?? '—'}</td>
                <td>{m.currencyCode}</td>
                <td>{m.cashRoundingMinor} minor units</td>
                <td data-testid="market-status">{m.status}</td>
                <td className="text-right">
                  <Button
                    variant="ghost"
                    disabled={toggle.isPending}
                    onClick={() =>
                      toggle.mutate({
                        marketId: m.id,
                        status: m.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                      })
                    }
                  >
                    {m.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form
        className="grid grid-cols-2 gap-4"
        noValidate
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <div className="col-span-2 space-y-2">
          {error && <Alert>{error}</Alert>}
          {created && (
            <p role="status" className="text-sm text-green-700">
              Market {created} created (inactive).
            </p>
          )}
        </div>
        {field('code', 'Market code')}
        {field('name', 'Market name')}
        {field('currencyCode', 'Currency')}
        {field('cashRoundingMinor', 'Cash rounding (minor units)')}
        <form.Field name="countryCode">
          {(f) => (
            <div className="col-span-2 block text-sm">
              <label htmlFor="market-country" className="mb-1 block font-medium text-slate-700">
                Country
              </label>
              <select
                id="market-country"
                name={f.name}
                value={f.state.value}
                onChange={(e) => f.handleChange(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2"
              >
                <option value="">Choose a country…</option>
                {countries.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} · {c.nameEn}
                  </option>
                ))}
              </select>
              {errorMessages(f.state.meta.errors).map((message) => (
                <span key={message} className="mt-1 block text-xs text-red-600">
                  {message}
                </span>
              ))}
            </div>
          )}
        </form.Field>
        <form.Subscribe selector={(st) => st.isSubmitting}>
          {(submitting) => (
            <Button
              type="submit"
              disabled={!hydrated || submitting}
              className="col-span-2 justify-self-start"
            >
              Create market
            </Button>
          )}
        </form.Subscribe>
      </form>
    </Card>
  );
}

function CreateCityCard({
  markets,
  onCreated,
}: {
  markets: MarketRow[];
  onCreated: () => Promise<void>;
}) {
  const createFn = useServerFn(createCity);
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const form = useForm({
    defaultValues: {
      code: '',
      nameAr: '',
      nameEn: '',
      timezone: 'Asia/Aden',
      marketId: '',
      regionId: '',
    },
    validators: { onSubmit: citySchema },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      setCreated(null);
      const result = await createFn({ data: value });
      if (!result.ok) return setError(describeFailure(result.error));
      setCreated(value.code);
      formApi.reset();
      await onCreated();
    },
  });

  const field = (name: 'code' | 'nameAr' | 'nameEn' | 'timezone', label: string, dir?: 'rtl') => (
    <form.Field name={name}>
      {(f) => (
        <TextField
          label={label}
          name={f.name}
          dir={dir}
          value={f.state.value}
          onChange={(e) => f.handleChange(e.target.value)}
          errors={errorMessages(f.state.meta.errors)}
        />
      )}
    </form.Field>
  );

  return (
    <Card title="Add a city">
      <form
        className="grid grid-cols-2 gap-4"
        noValidate
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <div className="col-span-2 space-y-2">
          {error && <Alert>{error}</Alert>}
          {created && (
            <p role="status" className="text-sm text-green-700">
              City {created} created (inactive).
            </p>
          )}
        </div>
        {field('code', 'City code')}
        {field('timezone', 'Time zone')}
        {field('nameEn', 'English name')}
        {field('nameAr', 'Arabic name', 'rtl')}
        <form.Field name="marketId">
          {(f) => (
            <div className="col-span-2 block text-sm">
              <label htmlFor="city-market" className="mb-1 block font-medium text-slate-700">
                Market
              </label>
              <select
                id="city-market"
                name={f.name}
                value={f.state.value}
                onChange={(e) => f.handleChange(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2"
              >
                <option value="">Choose a market…</option>
                {markets.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.code} ({m.currencyCode})
                  </option>
                ))}
              </select>
              {errorMessages(f.state.meta.errors).map((message) => (
                <span key={message} className="mt-1 block text-xs text-red-600">
                  {message}
                </span>
              ))}
            </div>
          )}
        </form.Field>
        <form.Subscribe selector={(st) => st.values.marketId}>
          {(marketId) => (
            <form.Field name="regionId">
              {(f) => (
                <RegionSelect
                  countryCode={markets.find((m) => m.id === marketId)?.countryCode ?? null}
                  value={f.state.value}
                  onChange={(v) => f.handleChange(v)}
                  errors={errorMessages(f.state.meta.errors)}
                />
              )}
            </form.Field>
          )}
        </form.Subscribe>
        <form.Subscribe selector={(s) => s.isSubmitting}>
          {(submitting) => (
            <Button
              type="submit"
              disabled={!hydrated || submitting}
              className="col-span-2 justify-self-start"
            >
              Create city
            </Button>
          )}
        </form.Subscribe>
      </form>
    </Card>
  );
}

/** Regions of the chosen market's country (a city's region must be in its market's country). */
function RegionSelect({
  countryCode,
  value,
  onChange,
  errors,
}: {
  countryCode: string | null;
  value: string;
  onChange: (v: string) => void;
  errors: string[];
}) {
  const listFn = useServerFn(listRegions);
  const regions = useQuery({
    queryKey: regionsKey(countryCode ?? 'none'),
    queryFn: () => listFn({ data: { code: countryCode! } }),
    enabled: !!countryCode,
  });
  const list = regions.data?.ok ? regions.data.regions : [];
  return (
    <div className="col-span-2 block text-sm">
      <label htmlFor="city-region" className="mb-1 block font-medium text-slate-700">
        Region
      </label>
      <select
        id="city-region"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={!countryCode}
        className="w-full rounded-md border border-slate-300 px-3 py-2"
      >
        <option value="">{countryCode ? 'Choose a region…' : 'Choose a market first'}</option>
        {list.map((r) => (
          <option key={r.id} value={r.id}>
            {r.nameEn} ({r.code}){r.status === 'ACTIVE' ? '' : ' — inactive'}
          </option>
        ))}
      </select>
      {errors.map((message) => (
        <span key={message} className="mt-1 block text-xs text-red-600">
          {message}
        </span>
      ))}
    </div>
  );
}
