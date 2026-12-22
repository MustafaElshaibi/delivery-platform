import { useForm } from '@tanstack/react-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../../lib/zod';
import { Alert, Button, Card, errorMessages, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import type { Messages } from '../../i18n/messages.en';
import { toAsciiDigits } from '../../lib/digits';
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
  setMarketLanguages,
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

const slug = /^[a-z][a-z0-9-]{1,49}$/;

const regionSchema = (t: Messages) =>
  z.object({
    code: z.string().trim().regex(slug, t.geo.codeHint('aden')),
    nameEn: z.string().trim().min(1, t.geo.enterEnglishName).max(100),
    nameAr: z.string().trim().min(1, t.geo.enterArabicName).max(100),
  });

const marketSchema = (t: Messages) =>
  z.object({
    code: z.string().trim().regex(slug, t.geo.codeHint('aden-yer')),
    name: z.string().trim().min(1, t.geo.enterName).max(100),
    currencyCode: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{3}$/, t.geo.currencyHint),
    countryCode: z.string().regex(/^[A-Z]{2}$/, t.geo.chooseCountry),
    // Arabic keyboards: "١٠٠" is 100.
    cashRoundingMinor: z
      .string()
      .trim()
      .transform(toAsciiDigits)
      .pipe(z.string().regex(/^[0-9]{1,7}$/, t.geo.roundingHint)),
  });

const citySchema = (t: Messages) =>
  z.object({
    code: z.string().trim().regex(slug, t.geo.codeHint('sanaa')),
    nameAr: z.string().trim().min(1, t.geo.enterArabicName).max(100),
    nameEn: z.string().trim().min(1, t.geo.enterEnglishName).max(100),
    timezone: z.string().trim().min(1, t.geo.enterTimezone).max(64),
    marketId: z.uuid(t.geo.chooseMarket),
    regionId: z.uuid(t.geo.chooseRegion),
  });

const statusText = (t: Messages, status: string) =>
  status === 'ACTIVE' ? t.common.active : status === 'INACTIVE' ? t.common.inactive : status;

/** A status cell: the localized label, with the code for tests and scripts. */
function Status({ testId, status }: { testId: string; status: string }) {
  const t = useT();
  return (
    <span data-testid={testId} data-status={status}>
      {statusText(t, status)}
    </span>
  );
}

function GeographyPage() {
  const { profile } = Route.useRouteContext();
  // Commercial activation is SUPER_ADMIN only (D-004, session 28); the API enforces it.
  const canActivate = hasPermission(profile, 'markets.activate');
  const t = useT();
  const describe = useDescribeError();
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
      <h1 className="text-2xl font-semibold">{t.geo.title}</h1>
      <p className="text-sm text-slate-600">{t.geo.intro}</p>
      <CountriesCard canActivate={canActivate} />
      <MarketsCard
        canActivate={canActivate}
        markets={marketList}
        loading={markets.isPending}
        failure={markets.data && !markets.data.ok ? describe(markets.data.error) : null}
        onChanged={() => queryClient.invalidateQueries({ queryKey: MARKETS_KEY })}
      />
      <Card title={t.geo.cities}>
        {cities.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {cities.isError && <Alert>{t.geo.citiesLoadFailed}</Alert>}
        {cities.data && !cities.data.ok && <Alert>{describe(cities.data.error)}</Alert>}
        {toggle.data && !toggle.data.ok && <Alert>{describe(toggle.data.error)}</Alert>}
        {cities.data?.ok && cities.data.cities.length === 0 && (
          <p className="text-sm text-slate-500">{t.geo.noCities}</p>
        )}
        {cities.data?.ok && cities.data.cities.length > 0 && (
          <table className="w-full text-start text-sm" data-testid="cities">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2 text-start">{t.common.code}</th>
                <th className="text-start">{t.common.name}</th>
                <th className="text-start">{t.geo.timeZone}</th>
                <th className="text-start">{t.geo.market}</th>
                <th className="text-start">{t.common.status}</th>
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
                    <bdi>{city.nameEn}</bdi> · <bdi dir="rtl">{city.nameAr}</bdi>
                  </td>
                  <td>
                    <bdi>{city.timezone}</bdi>
                  </td>
                  <td className="font-mono">{marketCode(city.marketId)}</td>
                  <td>
                    <Status testId="city-status" status={city.status} />
                  </td>
                  <td className="text-end">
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
                      {city.status === 'ACTIVE' ? t.common.deactivate : t.common.activate}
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
/**
 * Asks why a country or market is switched on or off (kept in the audit log). Null = cancelled
 * or too short (the API needs 3 characters).
 */
function askReason(question: string): string | null {
  const answer = window.prompt(question)?.trim() ?? '';
  return answer.length >= 3 ? answer : null;
}

function CountriesCard({ canActivate }: { canActivate: boolean }) {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const { query, list } = useCountries();
  const statusFn = useServerFn(setCountryStatus);
  const [open, setOpen] = useState<string | null>(null);
  const toggle = useMutation({
    mutationFn: (input: { code: string; status: 'ACTIVE' | 'INACTIVE'; reason: string }) =>
      statusFn({ data: input }),
    onSuccess: async (result) => {
      if (result.ok) await queryClient.invalidateQueries({ queryKey: COUNTRIES_KEY });
    },
  });
  return (
    <Card title={t.geo.countriesTitle}>
      {query.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
      {query.data && !query.data.ok && <Alert>{describe(query.data.error)}</Alert>}
      {toggle.data && !toggle.data.ok && <Alert>{describe(toggle.data.error)}</Alert>}
      {list.length > 0 && (
        <table className="w-full text-start text-sm" data-testid="countries">
          <thead className="text-slate-500">
            <tr>
              <th className="py-2 text-start">{t.common.code}</th>
              <th className="text-start">{t.common.name}</th>
              <th className="text-start">{t.geo.diallingCode}</th>
              <th className="text-start">{t.geo.regions}</th>
              <th className="text-start">{t.common.status}</th>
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
                  <bdi>{c.nameEn}</bdi> · <bdi dir="rtl">{c.nameAr}</bdi>
                </td>
                <td>
                  <bdi dir="ltr">+{c.dialCode}</bdi>
                </td>
                <td>{c.regionCount}</td>
                <td>
                  <Status testId="country-status" status={c.status} />
                </td>
                <td className="space-x-1 text-end rtl:space-x-reverse">
                  <Button variant="ghost" onClick={() => setOpen(open === c.code ? null : c.code)}>
                    {open === c.code ? t.geo.hideRegions : t.geo.regions}
                  </Button>
                  {canActivate && (
                    <Button
                      variant="ghost"
                      disabled={toggle.isPending}
                      onClick={() => {
                        const reason = askReason(t.geo.activationReason);
                        if (!reason) return;
                        toggle.mutate({
                          code: c.code,
                          status: c.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                          reason,
                        });
                      }}
                    >
                      {c.status === 'ACTIVE' ? t.common.deactivate : t.common.activate}
                    </Button>
                  )}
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
  const t = useT();
  const describe = useDescribeError();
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
    validators: { onSubmit: regionSchema(t) },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      setCreated(null);
      const result = await createFn({ data: { countryCode, ...value } });
      if (!result.ok) return setError(describe(result.error));
      setCreated(value.code);
      formApi.reset();
      await refresh();
    },
  });
  const list = regions.data?.ok ? regions.data.regions : [];
  const labels = { code: t.geo.regionCode, nameEn: t.geo.regionNameEn, nameAr: t.geo.regionNameAr };
  return (
    <section
      className="mt-4 space-y-3 rounded-lg bg-slate-50 p-4"
      data-testid={`regions-${countryCode}`}
    >
      <h3 className="font-semibold">{t.geo.regionsOf(countryCode)}</h3>
      {toggle.data && !toggle.data.ok && <Alert>{describe(toggle.data.error)}</Alert>}
      {list.length === 0 && <p className="text-sm text-slate-500">{t.geo.noRegions}</p>}
      <ul className="divide-y divide-slate-200 text-sm">
        {list.map((r) => (
          <li key={r.id} className="flex items-center gap-3 py-2" data-testid={`region-${r.code}`}>
            <span className="font-mono">{r.code}</span>
            <span>
              <bdi>{r.nameEn}</bdi> · <bdi dir="rtl">{r.nameAr}</bdi>
            </span>
            <span className="ms-auto text-xs">
              <Status testId="region-status" status={r.status} />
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
              {r.status === 'ACTIVE' ? t.common.deactivate : t.common.activate}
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
              {t.geo.regionCreated(created)}
            </p>
          )}
        </div>
        {(['code', 'nameEn', 'nameAr'] as const).map((name) => (
          <form.Field key={name} name={name}>
            {(f) => (
              <TextField
                label={labels[name]}
                name={f.name}
                dir={name === 'nameAr' ? 'rtl' : 'ltr'}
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
              {t.geo.addRegion}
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
  languages: string[];
  defaultLanguage: string;
  status: 'ACTIVE' | 'INACTIVE';
}

/** The offered languages and the default, as one choice: the default comes first. */
const LANGUAGE_CHOICES = ['ar,en', 'en,ar', 'ar', 'en'] as const;
type LanguageChoice = (typeof LANGUAGE_CHOICES)[number];
const languageChoice = (m: MarketRow): LanguageChoice => {
  if (m.languages.length === 1) return m.defaultLanguage === 'en' ? 'en' : 'ar';
  return m.defaultLanguage === 'en' ? 'en,ar' : 'ar,en';
};

function MarketsCard({
  canActivate,
  markets,
  loading,
  failure,
  onChanged,
}: {
  canActivate: boolean;
  markets: MarketRow[];
  loading: boolean;
  failure: string | null;
  onChanged: () => Promise<void>;
}) {
  const t = useT();
  const describe = useDescribeError();
  const createFn = useServerFn(createMarket);
  const statusFn = useServerFn(setMarketStatus);
  const languagesFn = useServerFn(setMarketLanguages);
  const offer = useMutation({
    mutationFn: ({ marketId, choice }: { marketId: string; choice: LanguageChoice }) => {
      const languages = choice.split(',') as ('ar' | 'en')[];
      return languagesFn({ data: { marketId, languages, defaultLanguage: languages[0]! } });
    },
    onSuccess: async (result) => {
      if (result.ok) await onChanged();
    },
  });
  const countries = useCountries().list;
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const toggle = useMutation({
    mutationFn: (input: { marketId: string; status: 'ACTIVE' | 'INACTIVE'; reason: string }) =>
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
    validators: { onSubmit: marketSchema(t) },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      setCreated(null);
      const result = await createFn({
        data: { ...value, cashRoundingMinor: toAsciiDigits(value.cashRoundingMinor.trim()) },
      });
      if (!result.ok) return setError(describe(result.error));
      setCreated(value.code);
      formApi.reset();
      await onChanged();
    },
  });
  const field = (
    name: 'code' | 'name' | 'currencyCode' | 'cashRoundingMinor',
    label: string,
    dir?: 'ltr',
  ) => (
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
    <Card title={t.geo.markets}>
      {loading && <p className="text-sm text-slate-500">{t.common.loading}</p>}
      {failure && <Alert>{failure}</Alert>}
      {toggle.data && !toggle.data.ok && <Alert>{describe(toggle.data.error)}</Alert>}
      {offer.data && !offer.data.ok && <Alert>{describe(offer.data.error)}</Alert>}
      {markets.length > 0 && (
        <table className="mb-6 w-full text-start text-sm" data-testid="markets">
          <thead className="text-slate-500">
            <tr>
              <th className="py-2 text-start">{t.common.code}</th>
              <th className="text-start">{t.common.name}</th>
              <th className="text-start">{t.geo.country}</th>
              <th className="text-start">{t.geo.currency}</th>
              <th className="text-start">{t.geo.cashRounding}</th>
              <th className="text-start">{t.geo.languages}</th>
              <th className="text-start">{t.common.status}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {markets.map((m) => (
              <tr key={m.id} className="border-t border-slate-100" data-testid={`market-${m.code}`}>
                <td className="py-2 font-mono">{m.code}</td>
                <td>
                  <bdi>{m.name}</bdi>
                </td>
                <td className="font-mono">{m.countryCode ?? '—'}</td>
                <td>{m.currencyCode}</td>
                <td>{t.geo.minorUnits(m.cashRoundingMinor)}</td>
                <td>
                  <select
                    aria-label={t.geo.languagesOf(m.code)}
                    className="rounded-md border border-slate-300 px-2 py-1"
                    value={languageChoice(m)}
                    disabled={offer.isPending}
                    onChange={(e) =>
                      offer.mutate({ marketId: m.id, choice: e.target.value as LanguageChoice })
                    }
                  >
                    {LANGUAGE_CHOICES.map((c) => (
                      <option key={c} value={c}>
                        {t.geo.languageChoice[c]}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <Status testId="market-status" status={m.status} />
                </td>
                <td className="text-end">
                  {canActivate && (
                    <Button
                      variant="ghost"
                      disabled={toggle.isPending}
                      onClick={() => {
                        const reason = askReason(t.geo.activationReason);
                        if (!reason) return;
                        toggle.mutate({
                          marketId: m.id,
                          status: m.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                          reason,
                        });
                      }}
                    >
                      {m.status === 'ACTIVE' ? t.common.deactivate : t.common.activate}
                    </Button>
                  )}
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
              {t.geo.marketCreated(created)}
            </p>
          )}
        </div>
        {field('code', t.geo.marketCode, 'ltr')}
        {field('name', t.geo.marketName)}
        {field('currencyCode', t.geo.currency, 'ltr')}
        {field('cashRoundingMinor', t.geo.roundingField, 'ltr')}
        <form.Field name="countryCode">
          {(f) => (
            <div className="col-span-2 block text-sm">
              <label htmlFor="market-country" className="mb-1 block font-medium text-slate-700">
                {t.geo.country}
              </label>
              <select
                id="market-country"
                name={f.name}
                value={f.state.value}
                onChange={(e) => f.handleChange(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2"
              >
                <option value="">{t.geo.chooseCountryOption}</option>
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
              {t.geo.createMarket}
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
  const t = useT();
  const describe = useDescribeError();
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
    validators: { onSubmit: citySchema(t) },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      setCreated(null);
      const result = await createFn({ data: value });
      if (!result.ok) return setError(describe(result.error));
      setCreated(value.code);
      formApi.reset();
      await onCreated();
    },
  });

  const field = (
    name: 'code' | 'nameAr' | 'nameEn' | 'timezone',
    label: string,
    dir: 'rtl' | 'ltr',
  ) => (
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
    <Card title={t.geo.addCity}>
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
              {t.geo.cityCreated(created)}
            </p>
          )}
        </div>
        {field('code', t.geo.cityCode, 'ltr')}
        {field('timezone', t.geo.timeZone, 'ltr')}
        {field('nameEn', t.geo.englishName, 'ltr')}
        {field('nameAr', t.geo.arabicName, 'rtl')}
        <form.Field name="marketId">
          {(f) => (
            <div className="col-span-2 block text-sm">
              <label htmlFor="city-market" className="mb-1 block font-medium text-slate-700">
                {t.geo.market}
              </label>
              <select
                id="city-market"
                name={f.name}
                value={f.state.value}
                onChange={(e) => f.handleChange(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2"
              >
                <option value="">{t.geo.chooseMarketOption}</option>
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
              {t.geo.createCity}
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
  const t = useT();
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
        {t.geo.region}
      </label>
      <select
        id="city-region"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={!countryCode}
        className="w-full rounded-md border border-slate-300 px-3 py-2"
      >
        <option value="">{countryCode ? t.geo.chooseRegionOption : t.geo.chooseMarketFirst}</option>
        {list.map((r) => (
          <option key={r.id} value={r.id}>
            {r.nameEn} ({r.code}){r.status === 'ACTIVE' ? '' : t.geo.inactiveSuffix}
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
