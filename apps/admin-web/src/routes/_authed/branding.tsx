import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isWasselColour, WASSEL_BRANDING } from '@dp/api-client';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { Alert, Button, Card, Loading, Notice, TextField } from '../../components/ui';
import { BrandFiles, WASSEL_LOGOS } from '../../components/brand-files';
import { LogoField, useFileUrl } from '../../components/logo-field';
import { useFormatTime } from '../../components/support';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { policyTexts } from '../../i18n/policy-texts';
import { ownColours } from '../../lib/brand-colours';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  changePolicy,
  type JsonObject,
  policyCatalogue,
  policyHistory,
  policyView,
} from '../../server/policies.functions';

/**
 * Wassel branding (T-BRAND-001): the `platform.branding` policy (ADR-0012) edited on its own page,
 * with logo uploads to object storage (ADR-0022). Saving writes a policy revision with a reason;
 * the API validates every value and checks that logos are finished branding images.
 */
export const Route = createFileRoute('/_authed/branding')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'branding.manage')) throw redirect({ to: '/' });
  },
  component: BrandingPage,
});

const KEY = 'platform.branding';
const REQUIRED = new Set([
  'nameAr',
  'nameEn',
  'courierAppNameAr',
  'courierAppNameEn',
  'merchantPortalNameAr',
  'merchantPortalNameEn',
  'adminPortalNameAr',
  'adminPortalNameEn',
  'primaryColor',
  'secondaryColor',
  'accentColor',
  'defaultTheme',
]);
const GROUPS = {
  names: [
    'nameAr',
    'nameEn',
    'courierAppNameAr',
    'courierAppNameEn',
    'merchantPortalNameAr',
    'merchantPortalNameEn',
    'adminPortalNameAr',
    'adminPortalNameEn',
    'descriptionAr',
    'descriptionEn',
  ],
  look: ['primaryColor', 'secondaryColor', 'accentColor', 'defaultTheme'],
  logos: ['logoLightFileId', 'logoDarkFileId', 'faviconFileId'],
  contact: [
    'supportPhone',
    'supportEmail',
    'websiteUrl',
    'termsUrl',
    'privacyUrl',
    'facebookUrl',
    'instagramUrl',
    'xUrl',
    'companyLegalName',
  ],
} as const;
const ARABIC_FIELDS = new Set([
  'nameAr',
  'courierAppNameAr',
  'merchantPortalNameAr',
  'adminPortalNameAr',
  'descriptionAr',
]);

type Values = Record<string, string>;

const COLOURS = {
  primaryColor: 'primary',
  secondaryColor: 'secondary',
  accentColor: 'accent',
} as const;

/** Colours nobody chose are shown as what the apps really use, Wassel's own. */
function toValues(effective: JsonObject | null): Values {
  const values = Object.fromEntries(
    Object.entries(effective ?? {}).map(([k, v]) => [k, v === null ? '' : String(v)]),
  );
  for (const [field, which] of Object.entries(COLOURS)) {
    if (isWasselColour(which, values[field] ?? '')) values[field] = WASSEL_BRANDING.colors[which];
  }
  return values;
}

function BrandingPage() {
  const formatTime = useFormatTime();
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const catalogueFn = useServerFn(policyCatalogue);
  const viewFn = useServerFn(policyView);
  const historyFn = useServerFn(policyHistory);
  const changeFn = useServerFn(changePolicy);
  const catalogue = useQuery({
    queryKey: ['admin-policy-catalogue'],
    queryFn: () => catalogueFn(),
  });
  const view = useQuery({
    queryKey: ['admin-policy', KEY, 'PLATFORM'],
    queryFn: () => viewFn({ data: { key: KEY, scope: 'PLATFORM' } }),
  });
  const history = useQuery({
    queryKey: ['admin-policy', KEY, 'PLATFORM', 'history'],
    queryFn: () => historyFn({ data: { key: KEY, scope: 'PLATFORM' } }),
  });
  const definition = catalogue.data?.ok
    ? catalogue.data.value.find((d) => d.key === KEY)
    : undefined;
  const current = view.data?.ok ? view.data.value : undefined;
  const [values, setValues] = useState<Values>({});
  const [reason, setReason] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (current) setValues(toValues(current.effective));
  }, [current]);

  const save = useMutation({
    mutationFn: () => {
      const value: JsonObject = Object.fromEntries(
        Object.entries(values).map(([k, v]) => {
          const trimmed = v.trim();
          return [k, trimmed === '' && !REQUIRED.has(k) ? null : trimmed];
        }),
      );
      return changeFn({
        data: {
          key: KEY,
          scope: 'PLATFORM',
          value,
          reason,
          expectedRevision: current?.revision ?? 0,
        },
      });
    },
    onSuccess: async (result) => {
      if (result.ok) {
        setReason('');
        setSaved(true);
      }
      await queryClient.invalidateQueries({ queryKey: ['admin-policy', KEY] });
    },
  });

  if (!definition || !current) {
    return (
      <div className="space-y-4">
        <h1 className="ws-title-lg">{t.branding.title}</h1>
        {(catalogue.isPending || view.isPending) && <Loading>{t.common.loading}</Loading>}
        {view.data && !view.data.ok && <Alert>{describe(view.data.error)}</Alert>}
      </div>
    );
  }
  const texts = policyTexts(locale, definition);
  const label = (name: string) => texts.fields[name] ?? name;
  const set = (name: string, value: string) => {
    setSaved(false);
    setValues((prev) => ({ ...prev, [name]: value }));
  };
  const wasselColours = Object.entries(COLOURS).every(([name, which]) =>
    isWasselColour(which, values[name] ?? ''),
  );
  const field = (name: string) => {
    if (name === 'defaultTheme') {
      return (
        <label key={name} className="ws-field">
          <span className="ws-field__label">{label(name)}</span>
          <select
            className="ws-input"
            value={values[name] ?? 'light'}
            onChange={(e) => set(name, e.target.value)}
          >
            {(['light', 'dark', 'system'] as const).map((o) => (
              <option key={o} value={o}>
                {t.branding.themes[o]}
              </option>
            ))}
          </select>
        </label>
      );
    }
    if (name.endsWith('Color')) {
      return (
        <div key={name} className="flex items-end gap-2">
          <TextField
            label={label(name)}
            dir="ltr"
            value={values[name] ?? ''}
            onChange={(e) => set(name, e.target.value)}
          />
          <input
            type="color"
            aria-label={label(name)}
            className="ws-input w-14! flex-none p-1!"
            value={/^#[0-9a-fA-F]{6}$/.test(values[name] ?? '') ? values[name] : '#000000'}
            onChange={(e) => set(name, e.target.value.toUpperCase())}
          />
        </div>
      );
    }
    return (
      <TextField
        key={name}
        label={label(name)}
        dir={ARABIC_FIELDS.has(name) ? 'rtl' : 'ltr'}
        value={values[name] ?? ''}
        onChange={(e) => set(name, e.target.value)}
      />
    );
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="ws-title-lg">{t.branding.title}</h1>
        <p className="mt-1 ws-body-sm text-text-muted">{t.branding.intro}</p>
      </div>
      <Preview values={values} />
      <form
        className="space-y-6"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Card title={t.branding.names}>
          <div className="grid gap-3 md:grid-cols-2">{GROUPS.names.map(field)}</div>
        </Card>
        <Card title={t.branding.look}>
          <div className="grid gap-3 md:grid-cols-2">{GROUPS.look.map(field)}</div>
          <p className="mt-3 ws-body-sm ws-muted">{t.branding.colourNote}</p>
          {!wasselColours && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                for (const [name, which] of Object.entries(COLOURS)) {
                  set(name, WASSEL_BRANDING.colors[which]);
                }
              }}
            >
              {t.branding.useWasselColours}
            </Button>
          )}
        </Card>
        <Card title={t.branding.logos}>
          <p className="mb-3 ws-body-sm text-text-muted">{t.branding.logosHint}</p>
          <div className="grid gap-4 md:grid-cols-3">
            {GROUPS.logos.map((name) => (
              <LogoField
                key={name}
                name={name}
                label={label(name)}
                fileId={values[name] ?? ''}
                builtIn={WASSEL_LOGOS[locale][name]}
                dark={name === 'logoDarkFileId'}
                onChange={(id) => set(name, id)}
              />
            ))}
          </div>
        </Card>
        <Card title={t.branding.contact}>
          {GROUPS.contact.some((name) => !values[name]?.trim()) && (
            <p className="mb-3 ws-body-sm ws-muted">{t.branding.contactHint}</p>
          )}
          <div className="grid gap-3 md:grid-cols-2">{GROUPS.contact.map(field)}</div>
        </Card>
        <p className="ws-body-sm text-text-muted">{t.branding.nativeNote}</p>
        <TextField
          label={t.policies.changeReason}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {save.data && !save.data.ok && <Alert>{describe(save.data.error)}</Alert>}
        {saved && <Notice>{t.branding.saved}</Notice>}
        <Button type="submit" disabled={!hydrated || save.isPending || reason.trim().length < 3}>
          {t.common.save}
        </Button>
      </form>
      <BrandFiles />
      <Card title={t.branding.history}>
        {history.data?.ok && history.data.value.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.branding.noHistory}</p>
        )}
        <ul className="space-y-1 ws-body-sm" data-testid="branding-history">
          {history.data?.ok &&
            [...history.data.value].reverse().map((r) => (
              <li key={r.revision}>
                <bdi>#{r.revision}</bdi> · {formatTime(r.createdAt)} ·{' '}
                <bdi>{r.createdByName ?? '—'}</bdi> · {r.reason}
              </li>
            ))}
        </ul>
      </Card>
    </div>
  );
}

/** The header the apps really show for this colour: a readable shade, or Wassel's bright orange. */
const shownHeader = (value: string) =>
  (/^#[0-9a-f]{6}$/i.test(value) ? ownColours(value)?.light : null) ?? 'var(--ws-flame-500)';

/** What the brand looks like with the values being edited. */
function Preview({ values }: { values: Values }) {
  const t = useT();
  const locale = useLocale();
  const logo = useFileUrl(values.logoLightFileId ?? '');
  const name = locale === 'ar' ? values.nameAr : values.nameEn;
  return (
    <div
      data-testid="branding-preview"
      className="flex flex-wrap items-center gap-4 rounded-card p-5 text-white"
      style={{ background: shownHeader(values.primaryColor ?? '') }}
    >
      {logo ? (
        <img src={logo} alt="" className="h-10 w-auto rounded-sm bg-white p-1" />
      ) : (
        <img src={WASSEL_LOGOS[locale].logoDarkFileId} alt="" className="h-10 w-auto" />
      )}
      {(logo || name !== WASSEL_BRANDING.name[locale]) && (
        <span className="ws-title-lg">{name}</span>
      )}
      <span
        className="ms-auto rounded-full px-4 py-2 font-medium"
        style={{
          background: values.accentColor || WASSEL_BRANDING.colors.accent,
          color: values.secondaryColor || WASSEL_BRANDING.colors.secondary,
        }}
      >
        {t.branding.sampleButton}
      </span>
    </div>
  );
}
