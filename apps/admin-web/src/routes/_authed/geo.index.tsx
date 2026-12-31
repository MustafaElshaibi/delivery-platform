import { useForm } from '@tanstack/react-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Fragment, type ReactNode, useState } from 'react';
import { z } from '../../lib/zod';
import { MarketReadinessPanel } from '../../components/market-readiness';
import { RenameForm } from '../../components/rename-form';
import {
  Alert,
  Button,
  Card,
  errorMessages,
  Loading,
  Notice,
  SelectField,
  StatusTag,
  TextField,
} from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import type { Messages } from '../../i18n/messages.en';
import { toAsciiDigits } from '../../lib/digits';
import { formatMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  createCity,
  createCountry,
  createMarket,
  createRegion,
  listCities,
  listCountries,
  listGeoChoices,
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
const CHOICES_KEY = ['admin-geo-choices'];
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
    currencyCode: z.string().regex(/^[A-Z]{3}$/, t.geo.chooseCurrency),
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

const countrySchema = (t: Messages) =>
  z.object({
    code: z.string().regex(/^[A-Z]{2}$/, t.geo.chooseCountry),
    nameEn: z.string().trim().min(1, t.geo.enterEnglishName).max(100),
    nameAr: z.string().trim().min(1, t.geo.enterArabicName).max(100),
    defaultLanguage: z.enum(['ar', 'en']),
  });

const statusText = (t: Messages, status: string) =>
  status === 'ACTIVE' ? t.common.active : status === 'INACTIVE' ? t.common.inactive : status;

/** A status cell: the localized label, with the code for tests and scripts. */
function Status({ testId, status }: { testId: string; status: string }) {
  const t = useT();
  return (
    <span data-testid={testId} data-status={status}>
      <StatusTag status={status}>{statusText(t, status)}</StatusTag>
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
  const [renaming, setRenaming] = useState<string | null>(null);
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
      <h1 className="ws-title-lg">{t.geo.title}</h1>
      <p className="ws-body-sm text-text-muted">{t.geo.intro}</p>
      <CountriesCard canActivate={canActivate} />
      <MarketsCard
        profile={profile}
        canActivate={canActivate}
        markets={marketList}
        loading={markets.isPending}
        failure={markets.data && !markets.data.ok ? describe(markets.data.error) : null}
        onChanged={() => queryClient.invalidateQueries({ queryKey: MARKETS_KEY })}
      />
      <Card title={t.geo.cities}>
        {cities.isPending && <Loading shape="table">{t.common.loading}</Loading>}
        {cities.isError && <Alert>{t.geo.citiesLoadFailed}</Alert>}
        {cities.data && !cities.data.ok && <Alert>{describe(cities.data.error)}</Alert>}
        {toggle.data && !toggle.data.ok && <Alert>{describe(toggle.data.error)}</Alert>}
        {cities.data?.ok && cities.data.cities.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.geo.noCities}</p>
        )}
        {cities.data?.ok && cities.data.cities.length > 0 && (
          <div className="@container overflow-x-auto">
            <table className="ws-table" data-testid="cities">
              <thead>
                <tr>
                  <th>{t.common.code}</th>
                  <th>{t.common.name}</th>
                  <th>{t.geo.timeZone}</th>
                  <th>{t.geo.market}</th>
                  <th>{t.common.status}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {cities.data.cities.map((city) => (
                  <Fragment key={city.id}>
                    <tr data-testid={`city-${city.code}`}>
                      <td className="font-mono">
                        <Link to="/geo/$cityId" params={{ cityId: city.id }} className="link">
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
                      <td className="ws-end whitespace-nowrap">
                        <Button
                          size="sm"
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
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-expanded={renaming === city.id}
                          onClick={() => setRenaming(renaming === city.id ? null : city.id)}
                        >
                          {t.geo.rename}
                        </Button>
                      </td>
                    </tr>
                    {renaming === city.id && (
                      <tr>
                        <PanelCell columns={6}>
                          <RenameForm
                            kind="city"
                            id={city.id}
                            code={city.code}
                            names={{ nameEn: city.nameEn, nameAr: city.nameAr }}
                            onDone={() => setRenaming(null)}
                            onSaved={() => queryClient.invalidateQueries({ queryKey: CITIES_KEY })}
                          />
                        </PanelCell>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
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

/**
 * Asks why a country or market is switched on or off (kept in the audit log). Null = cancelled
 * or too short (the API needs 3 characters).
 */
function askReason(question: string): string | null {
  const answer = window.prompt(question)?.trim() ?? '';
  return answer.length >= 3 ? answer : null;
}

/** Every country and currency that can be added. */
function useGeoChoices() {
  const listFn = useServerFn(listGeoChoices);
  const q = useQuery({ queryKey: CHOICES_KEY, queryFn: () => listFn(), staleTime: Infinity });
  return { query: q, choices: q.data?.ok ? q.data.choices : { countries: [], currencies: [] } };
}

/**
 * A panel under a table row. It is as wide as the visible part of the table and stays in view, so
 * that nothing in it is cut off where the table scrolls sideways (a small screen).
 */
function PanelCell({ columns, children }: { columns: number; children: ReactNode }) {
  return (
    <td colSpan={columns}>
      <div className="sticky start-3 w-[calc(100cqi-1.5rem)]">{children}</div>
    </td>
  );
}

/** Countries and the regions of the one being edited. */
function CountriesCard({ canActivate }: { canActivate: boolean }) {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const { query, list } = useCountries();
  const statusFn = useServerFn(setCountryStatus);
  const [open, setOpen] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const toggle = useMutation({
    mutationFn: (input: { code: string; status: 'ACTIVE' | 'INACTIVE'; reason: string }) =>
      statusFn({ data: input }),
    onSuccess: async (result) => {
      if (!result.ok) return;
      await queryClient.invalidateQueries({ queryKey: COUNTRIES_KEY });
      // An open list of what a market still needs names its country.
      void queryClient.invalidateQueries({ queryKey: ['admin-geo-readiness'] });
    },
  });
  return (
    <Card title={t.geo.countriesTitle}>
      {query.isPending && <Loading shape="table">{t.common.loading}</Loading>}
      {query.data && !query.data.ok && <Alert>{describe(query.data.error)}</Alert>}
      {toggle.data && !toggle.data.ok && <Alert>{describe(toggle.data.error)}</Alert>}
      {list.length > 0 && (
        <div className="@container overflow-x-auto">
          <table className="ws-table" data-testid="countries">
            <thead>
              <tr>
                <th>{t.common.code}</th>
                <th>{t.common.name}</th>
                <th>{t.geo.diallingCode}</th>
                <th>{t.geo.regions}</th>
                <th>{t.common.status}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((c) => (
                <Fragment key={c.code}>
                  <tr data-testid={`country-${c.code}`}>
                    <td className="font-mono">{c.code}</td>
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
                    <td className="ws-end whitespace-nowrap">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setOpen(open === c.code ? null : c.code)}
                      >
                        {open === c.code ? t.geo.hideRegions : t.geo.regions}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-expanded={renaming === c.code}
                        onClick={() => setRenaming(renaming === c.code ? null : c.code)}
                      >
                        {t.geo.rename}
                      </Button>
                      {canActivate && (
                        <Button
                          size="sm"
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
                  {renaming === c.code && (
                    <tr>
                      <PanelCell columns={6}>
                        <RenameForm
                          kind="country"
                          id={c.code}
                          code={c.code}
                          names={{ nameEn: c.nameEn, nameAr: c.nameAr }}
                          onDone={() => setRenaming(null)}
                          onSaved={() => queryClient.invalidateQueries({ queryKey: COUNTRIES_KEY })}
                        />
                      </PanelCell>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <RegionsPanel countryCode={open} />}
      {query.data?.ok && (
        <AddCountryForm
          added={list.map((c) => c.code)}
          onCreated={async (code) => {
            await queryClient.invalidateQueries({ queryKey: COUNTRIES_KEY });
            setOpen(code); // its regions come next
          }}
        />
      )}
    </Card>
  );
}

/** Any country of the world: choosing one fills in its names, which stay open to change. */
function AddCountryForm({
  added,
  onCreated,
}: {
  added: string[];
  onCreated: (code: string) => Promise<void>;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const { query, choices } = useGeoChoices();
  const createFn = useServerFn(createCountry);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const nameOf = (c: { nameEn: string; nameAr: string }) => (locale === 'ar' ? c.nameAr : c.nameEn);
  const left = choices.countries
    .filter((c) => !added.includes(c.code))
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b), locale));
  const form = useForm({
    defaultValues: { code: '', nameEn: '', nameAr: '', defaultLanguage: 'ar' as 'ar' | 'en' },
    validators: { onSubmit: countrySchema(t) },
    onSubmit: async ({ value, formApi }) => {
      setError(null);
      setCreated(null);
      const dialCode = choices.countries.find((c) => c.code === value.code)!.dialCode;
      const result = await createFn({ data: { ...value, dialCode } });
      if (!result.ok) return setError(describe(result.error));
      setCreated(locale === 'ar' ? value.nameAr : value.nameEn);
      formApi.reset();
      await onCreated(value.code);
    },
  });
  return (
    <form
      className="mt-6 grid items-start gap-4 sm:grid-cols-2"
      noValidate
      method="post"
      data-testid="add-country"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <h3 className="font-semibold sm:col-span-2">{t.geo.addCountry}</h3>
      <div className="space-y-2 sm:col-span-2 empty:hidden">
        {query.data && !query.data.ok && <Alert>{describe(query.data.error)}</Alert>}
        {error && <Alert>{error}</Alert>}
        {created && <Notice>{t.geo.countryCreated(created)}</Notice>}
      </div>
      <form.Field name="code">
        {(f) => (
          <SelectField
            label={t.geo.newCountry}
            name={f.name}
            value={f.state.value}
            onChange={(e) => {
              const chosen = left.find((c) => c.code === e.target.value);
              f.handleChange(e.target.value);
              form.setFieldValue('nameEn', chosen?.nameEn ?? '');
              form.setFieldValue('nameAr', chosen?.nameAr ?? '');
            }}
            errors={errorMessages(f.state.meta.errors)}
          >
            <option value="">{t.geo.chooseCountryOption}</option>
            {left.map((c) => (
              <option key={c.code} value={c.code}>
                {nameOf(c)} (+{c.dialCode})
              </option>
            ))}
          </SelectField>
        )}
      </form.Field>
      <form.Field name="defaultLanguage">
        {(f) => (
          <SelectField
            label={t.geo.mainLanguage}
            name={f.name}
            value={f.state.value}
            onChange={(e) => f.handleChange(e.target.value as 'ar' | 'en')}
          >
            <option value="ar">{t.geo.languageName.ar}</option>
            <option value="en">{t.geo.languageName.en}</option>
          </SelectField>
        )}
      </form.Field>
      <form.Field name="nameEn">
        {(f) => (
          <TextField
            label={t.geo.countryNameEn}
            name={f.name}
            dir="ltr"
            value={f.state.value}
            onChange={(e) => f.handleChange(e.target.value)}
            errors={errorMessages(f.state.meta.errors)}
          />
        )}
      </form.Field>
      <form.Field name="nameAr">
        {(f) => (
          <TextField
            label={t.geo.countryNameAr}
            name={f.name}
            dir="rtl"
            value={f.state.value}
            onChange={(e) => f.handleChange(e.target.value)}
            errors={errorMessages(f.state.meta.errors)}
          />
        )}
      </form.Field>
      <form.Subscribe selector={(st) => st.isSubmitting}>
        {(submitting) => (
          <Button
            type="submit"
            disabled={!hydrated || submitting || left.length === 0}
            className="justify-self-start sm:col-span-2"
          >
            {t.geo.addCountry}
          </Button>
        )}
      </form.Subscribe>
    </form>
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
  const [renaming, setRenaming] = useState<string | null>(null);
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
      className="mt-4 space-y-3 rounded-control bg-surface-sunken p-4"
      data-testid={`regions-${countryCode}`}
    >
      <h3 className="font-semibold">{t.geo.regionsOf(countryCode)}</h3>
      {toggle.data && !toggle.data.ok && <Alert>{describe(toggle.data.error)}</Alert>}
      {list.length === 0 && <p className="ws-body-sm text-text-muted">{t.geo.noRegions}</p>}
      <ul className="divide-y divide-border ws-body-sm">
        {list.map((r) => (
          <li
            key={r.id}
            className="flex flex-wrap items-center gap-3 py-2"
            data-testid={`region-${r.code}`}
          >
            <span className="font-mono">{r.code}</span>
            <span>
              <bdi>{r.nameEn}</bdi> · <bdi dir="rtl">{r.nameAr}</bdi>
            </span>
            <span className="ms-auto ws-caption">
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
            <Button
              variant="ghost"
              aria-expanded={renaming === r.id}
              onClick={() => setRenaming(renaming === r.id ? null : r.id)}
            >
              {t.geo.rename}
            </Button>
            {renaming === r.id && (
              <div className="basis-full">
                <RenameForm
                  kind="region"
                  id={r.id}
                  code={r.code}
                  names={{ nameEn: r.nameEn, nameAr: r.nameAr }}
                  onDone={() => setRenaming(null)}
                  onSaved={refresh}
                />
              </div>
            )}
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
          {created && <Notice>{t.geo.regionCreated(created)}</Notice>}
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
  profile,
  canActivate,
  markets,
  loading,
  failure,
  onChanged,
}: {
  profile: Parameters<typeof hasPermission>[0];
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
  /** The market with something open under its row. */
  const [opened, setOpened] = useState<{ id: string; what: 'name' | 'readiness' } | null>(null);
  const toggleOpened = (id: string, what: 'name' | 'readiness') =>
    setOpened(opened?.id === id && opened.what === what ? null : { id, what });
  const { currencies } = useGeoChoices().choices;
  const currencyNames = new Intl.DisplayNames([useLocale()], { type: 'currency' });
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
      currencyCode: '',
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
    name: 'code' | 'name' | 'cashRoundingMinor',
    label: string,
    dir?: 'ltr',
    hint?: string,
  ) => (
    <form.Field name={name}>
      {(f) => (
        <TextField
          label={label}
          name={f.name}
          dir={dir}
          value={f.state.value}
          onChange={(e) => f.handleChange(e.target.value)}
          hint={hint}
          errors={errorMessages(f.state.meta.errors)}
        />
      )}
    </form.Field>
  );

  return (
    <Card title={t.geo.markets}>
      {loading && <Loading shape="table">{t.common.loading}</Loading>}
      {failure && <Alert>{failure}</Alert>}
      {toggle.data && !toggle.data.ok && <Alert>{describe(toggle.data.error)}</Alert>}
      {offer.data && !offer.data.ok && <Alert>{describe(offer.data.error)}</Alert>}
      {markets.length > 0 && (
        <div className="@container overflow-x-auto mb-6">
          <table className="ws-table" data-testid="markets">
            <thead>
              <tr>
                <th>{t.common.code}</th>
                <th>{t.common.name}</th>
                <th>{t.geo.country}</th>
                <th>{t.geo.currency}</th>
                <th>{t.geo.cashRounding}</th>
                <th>{t.geo.languages}</th>
                <th>{t.common.status}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {markets.map((m) => (
                <Fragment key={m.id}>
                  <tr data-testid={`market-${m.code}`}>
                    <td className="font-mono">{m.code}</td>
                    <td>
                      <bdi>{m.name}</bdi>
                    </td>
                    <td className="font-mono">{m.countryCode ?? '—'}</td>
                    <td>{m.currencyCode}</td>
                    <td>{t.geo.minorUnits(m.cashRoundingMinor)}</td>
                    <td>
                      <select
                        aria-label={t.geo.languagesOf(m.code)}
                        className="ws-input min-w-36"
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
                    <td className="ws-end">
                      <div className="flex flex-wrap justify-end gap-y-2">
                        {canActivate && (
                          <Button
                            size="sm"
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
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-expanded={opened?.id === m.id && opened.what === 'readiness'}
                          onClick={() => toggleOpened(m.id, 'readiness')}
                        >
                          {t.geo.readiness.button}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-expanded={opened?.id === m.id && opened.what === 'name'}
                          onClick={() => toggleOpened(m.id, 'name')}
                        >
                          {t.geo.rename}
                        </Button>
                      </div>
                    </td>
                  </tr>
                  {opened?.id === m.id && (
                    <tr>
                      <PanelCell columns={8}>
                        {opened.what === 'readiness' ? (
                          <MarketReadinessPanel market={m} profile={profile} />
                        ) : (
                          <RenameForm
                            kind="market"
                            id={m.id}
                            code={m.code}
                            names={{ name: m.name }}
                            onDone={() => setOpened(null)}
                            onSaved={onChanged}
                          />
                        )}
                      </PanelCell>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form
        className="grid gap-4 sm:grid-cols-2"
        noValidate
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <div className="sm:col-span-2 space-y-2">
          {error && <Alert>{error}</Alert>}
          {created && <Notice>{t.geo.marketCreated(created)}</Notice>}
        </div>
        {field('code', t.geo.marketCode, 'ltr')}
        {field('name', t.geo.marketName)}
        <form.Field name="currencyCode">
          {(f) => (
            <SelectField
              label={t.geo.currency}
              name={f.name}
              value={f.state.value}
              onChange={(e) => f.handleChange(e.target.value)}
              errors={errorMessages(f.state.meta.errors)}
            >
              <option value="">{t.geo.chooseCurrencyOption}</option>
              {currencies.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} · {currencyNames.of(c.code) ?? c.name}
                </option>
              ))}
            </SelectField>
          )}
        </form.Field>
        <form.Subscribe selector={(st) => st.values}>
          {(values) => {
            // The same number is a different amount in each currency: 100 is 1.00 SAR, 0.100 KWD.
            const minor = toAsciiDigits(values.cashRoundingMinor.trim());
            const currency = currencies.find((c) => c.code === values.currencyCode);
            return field(
              'cashRoundingMinor',
              t.geo.roundingField,
              'ltr',
              currency && /^[0-9]{1,7}$/.test(minor)
                ? t.geo.roundingAmount(`${formatMinor(minor, currency.exponent)} ${currency.code}`)
                : undefined,
            );
          }}
        </form.Subscribe>
        <form.Field name="countryCode">
          {(f) => (
            <div className="sm:col-span-2 block ws-body-sm">
              <label htmlFor="market-country" className="ws-field__label">
                {t.geo.country}
              </label>
              <select
                id="market-country"
                name={f.name}
                value={f.state.value}
                onChange={(e) => f.handleChange(e.target.value)}
                className="ws-input"
              >
                <option value="">{t.geo.chooseCountryOption}</option>
                {countries.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} · {c.nameEn}
                  </option>
                ))}
              </select>
              {errorMessages(f.state.meta.errors).map((message) => (
                <span key={message} className="ws-field__error">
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
              className="sm:col-span-2 justify-self-start"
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
  const { countries } = useGeoChoices().choices;
  const zonesOf = (marketId: string) => {
    const country = markets.find((m) => m.id === marketId)?.countryCode;
    return countries.find((c) => c.code === country)?.timeZones ?? [];
  };
  const hydrated = useHydrated();
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const form = useForm({
    defaultValues: {
      code: '',
      nameAr: '',
      nameEn: '',
      timezone: '',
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
        className="grid gap-4 sm:grid-cols-2"
        noValidate
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <div className="sm:col-span-2 space-y-2">
          {error && <Alert>{error}</Alert>}
          {created && <Notice>{t.geo.cityCreated(created)}</Notice>}
        </div>
        {field('nameEn', t.geo.englishName, 'ltr')}
        {field('nameAr', t.geo.arabicName, 'rtl')}
        <form.Field name="marketId">
          {(f) => (
            <div className="sm:col-span-2 block ws-body-sm">
              <label htmlFor="city-market" className="ws-field__label">
                {t.geo.market}
              </label>
              <select
                id="city-market"
                name={f.name}
                value={f.state.value}
                onChange={(e) => {
                  f.handleChange(e.target.value);
                  // Another market can be in another country, with other regions and time zones.
                  const zones = zonesOf(e.target.value);
                  form.setFieldValue('regionId', '');
                  form.setFieldValue('timezone', zones.length === 1 ? zones[0]! : '');
                }}
                className="ws-input"
              >
                <option value="">{t.geo.chooseMarketOption}</option>
                {markets.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.code} ({m.currencyCode})
                  </option>
                ))}
              </select>
              {errorMessages(f.state.meta.errors).map((message) => (
                <span key={message} className="ws-field__error">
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
        <form.Subscribe selector={(st) => st.values.marketId}>
          {(marketId) => {
            const zones = zonesOf(marketId);
            if (zones.length === 0) return field('timezone', t.geo.timeZone, 'ltr');
            return (
              <form.Field name="timezone">
                {(f) => (
                  <SelectField
                    label={t.geo.timeZone}
                    name={f.name}
                    value={f.state.value}
                    onChange={(e) => f.handleChange(e.target.value)}
                    errors={errorMessages(f.state.meta.errors)}
                  >
                    <option value="">{t.geo.chooseTimezoneOption}</option>
                    {zones.map((zone) => (
                      <option key={zone} value={zone}>
                        {zone}
                      </option>
                    ))}
                  </SelectField>
                )}
              </form.Field>
            );
          }}
        </form.Subscribe>
        {field('code', t.geo.cityCode, 'ltr')}
        <form.Subscribe selector={(s) => s.isSubmitting}>
          {(submitting) => (
            <Button
              type="submit"
              disabled={!hydrated || submitting}
              className="sm:col-span-2 justify-self-start"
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
    <div className="sm:col-span-2 block ws-body-sm">
      <label htmlFor="city-region" className="ws-field__label">
        {t.geo.region}
      </label>
      <select
        id="city-region"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={!countryCode}
        className="ws-input"
      >
        <option value="">{countryCode ? t.geo.chooseRegionOption : t.geo.chooseMarketFirst}</option>
        {list.map((r) => (
          <option key={r.id} value={r.id}>
            {r.nameEn} ({r.code}){r.status === 'ACTIVE' ? '' : t.geo.inactiveSuffix}
          </option>
        ))}
      </select>
      {errors.map((message) => (
        <span key={message} className="ws-field__error">
          {message}
        </span>
      ))}
    </div>
  );
}
