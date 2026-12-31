import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { type ReactNode, useDeferredValue, useEffect, useState } from 'react';
import { saveFile } from '../../components/csv';
import { LogoField } from '../../components/logo-field';
import { ReportSheet } from '../../components/report';
import { useFormatTime } from '../../components/support';
import {
  Alert,
  Button,
  buttonClass,
  Card,
  CheckField,
  Loading,
  Notice,
  PageHead,
  SelectField,
  TextArea,
  TextField,
} from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { fetchCsv } from '../../lib/ledger-report-view';
import { hasPermission } from '../../lib/permissions';
import {
  type DesignForm,
  MOST_SIGNATURES,
  type ReportOptions,
  toForm,
  toggled,
  toValue,
} from '../../lib/report-design';
import {
  REPORT_FORMATS,
  REPORT_LANGUAGES,
  type ReportFormat,
  type ReportLanguage,
  type ReportName,
} from '../../lib/reports';
import { useHydrated } from '../../lib/use-hydrated';
import {
  changePolicy,
  type JsonObject,
  policyHistory,
  policyView,
} from '../../server/policies.functions';
import {
  designableReports,
  type ReportOptionsRow,
  sampleReport,
} from '../../server/report-design.functions';

/**
 * How reports look (T-SETTLEMENT-010): the policy `platform.report_design`, edited beside a report drawn
 * in it. Saving writes a revision with a reason; the API checks every value.
 */
export const Route = createFileRoute('/_authed/report-design')({
  // Navigation UX only: the API refuses every call without branding.manage.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'branding.manage')) throw redirect({ to: '/' });
  },
  component: ReportDesignPage,
});

const KEY = 'platform.report_design';
const SCOPE = { key: KEY, scope: 'PLATFORM' } as const;

function ReportDesignPage() {
  const t = useT();
  const words = t.reportDesign;
  const describe = useDescribeError();
  const viewFn = useServerFn(policyView);
  const reportsFn = useServerFn(designableReports);
  const view = useQuery({
    queryKey: ['admin-policy', KEY, 'PLATFORM'],
    queryFn: () => viewFn({ data: SCOPE }),
  });
  const reports = useQuery({
    queryKey: ['designable-reports'],
    queryFn: () => reportsFn(),
    staleTime: Infinity,
  });
  const [saved, setSaved] = useState(false);
  const refused = [view.data, reports.data].find((r) => r && !r.ok);
  return (
    <div className="space-y-6">
      <PageHead title={words.title} intro={words.intro} />
      {(view.isPending || reports.isPending) && <Loading>{t.common.loading}</Loading>}
      {refused && !refused.ok && <Alert>{describe(refused.error)}</Alert>}
      {saved && <Notice data-testid="design-saved">{words.saved}</Notice>}
      {view.data?.ok && view.data.value.effective && reports.data?.ok && (
        <Editor
          // A saved design starts the form again from what is in force.
          key={view.data.value.revision}
          saved={view.data.value.effective}
          revision={view.data.value.revision}
          reports={reports.data.value}
          onSaved={setSaved}
        />
      )}
    </div>
  );
}

function Editor({
  saved,
  revision,
  reports,
  onSaved,
}: {
  saved: JsonObject;
  revision: number;
  reports: ReportOptionsRow[];
  onSaved: (saved: boolean) => void;
}) {
  const t = useT();
  const words = t.reportDesign;
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const changeFn = useServerFn(changePolicy);
  const [form, setForm] = useState<DesignForm>(() => toForm(saved));
  const [report, setReport] = useState<ReportName>('income-summary');
  const [reason, setReason] = useState('');
  const [brought, setBrought] = useState<number | null>(null);
  const value = toValue(form) as JsonObject;
  const changed = JSON.stringify(value) !== JSON.stringify(toValue(toForm(saved)));
  const set = (change: Partial<DesignForm>) => {
    onSaved(false);
    setForm((now) => ({ ...now, ...change }));
  };

  const save = useMutation({
    mutationFn: () =>
      changeFn({ data: { ...SCOPE, value, reason: reason.trim(), expectedRevision: revision } }),
    onSuccess: async (result) => {
      if (!result.ok) return;
      setReason('');
      onSaved(true);
      await queryClient.invalidateQueries({ queryKey: ['admin-policy', KEY] });
    },
  });

  return (
    <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <form
        className="space-y-6"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <LogoCard form={form} set={set} />
        <TextsCard form={form} set={set} />
        <PageCard form={form} set={set} />
        <SignaturesCard form={form} set={set} />
        <EachCard form={form} set={set} report={report} onReport={setReport} reports={reports} />
        <Card>
          <div className="space-y-3">
            {brought !== null && <Notice>{words.brought(brought)}</Notice>}
            {changed && (
              <p className="ws-body-sm ws-muted" data-testid="design-unsaved">
                {words.unsaved}
              </p>
            )}
            <TextField
              label={words.reason}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              data-testid="design-reason"
            />
            {save.data && !save.data.ok && <Alert>{describe(save.data.error)}</Alert>}
            <Button
              type="submit"
              disabled={!hydrated || save.isPending || !changed || reason.trim().length < 3}
              data-testid="design-save"
            >
              {words.save}
            </Button>
          </div>
        </Card>
        <History
          onBring={(design, n) => {
            setForm(toForm(design));
            setBrought(n);
          }}
        />
      </form>
      <Sample value={value} report={report} />
    </div>
  );
}

interface PartProps {
  form: DesignForm;
  set: (change: Partial<DesignForm>) => void;
}

/** A choice of a few, with its words in the language of the page. */
function Choice<T extends string>({
  label,
  words,
  value,
  onChange,
}: {
  label: string;
  words: Record<T, string>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <SelectField label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {(Object.keys(words) as T[]).map((key) => (
        <option key={key} value={key}>
          {words[key]}
        </option>
      ))}
    </SelectField>
  );
}

function LogoCard({ form, set }: PartProps) {
  const words = useT().reportDesign;
  return (
    <Card title={words.logo}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Choice
          label={words.logoSource}
          words={words.logoSources}
          value={form.logoSource}
          onChange={(logoSource) => set({ logoSource })}
        />
        {form.logoSource !== 'NONE' && (
          <Choice
            label={words.logoPosition}
            words={words.logoPositions}
            value={form.logoPosition}
            onChange={(logoPosition) => set({ logoPosition })}
          />
        )}
      </div>
      {form.logoSource !== 'NONE' && <p className="mt-3 ws-body-sm ws-muted">{words.logoHint}</p>}
      {form.logoSource === 'OWN' && (
        <div className="mt-3 max-w-sm">
          <LogoField
            name="report"
            label={words.logo}
            fileId={form.logoFileId}
            onChange={(logoFileId) => set({ logoFileId })}
            types={['image/png', 'image/jpeg']}
            wrongType={words.logoType}
          />
        </div>
      )}
    </Card>
  );
}

const COMPANY = [
  'companyNameAr',
  'companyNameEn',
  'addressAr',
  'addressEn',
  'taxNumber',
  'registrationNumber',
  'phone',
  'email',
  'website',
] as const;
const LINES = ['headerTextAr', 'headerTextEn', 'footerTextAr', 'footerTextEn'] as const;

function TextsCard({ form, set }: PartProps) {
  const words = useT().reportDesign;
  const field = (name: (typeof COMPANY)[number] | (typeof LINES)[number]) => (
    <TextField
      key={name}
      label={words.fields[name]}
      dir={name.endsWith('Ar') ? 'rtl' : 'ltr'}
      value={form[name]}
      hint={name.startsWith('companyName') ? words.nameHint : undefined}
      onChange={(e) => set({ [name]: e.target.value })}
      data-testid={`design-${name}`}
    />
  );
  return (
    <>
      <Card title={words.company}>
        <p className="mb-3 ws-body-sm ws-muted">{words.companyHint}</p>
        <div className="grid gap-3 sm:grid-cols-2">{COMPANY.map(field)}</div>
      </Card>
      <Card title={words.headerFooter}>
        <div className="grid gap-3 sm:grid-cols-2">{LINES.map(field)}</div>
      </Card>
    </>
  );
}

function PageCard({ form, set }: PartProps) {
  const words = useT().reportDesign;
  return (
    <Card title={words.page}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex items-end gap-2">
          <TextField
            label={words.accentColor}
            dir="ltr"
            value={form.accentColor}
            onChange={(e) => set({ accentColor: e.target.value })}
          />
          <input
            type="color"
            aria-label={words.accentColor}
            className="ws-input w-14! flex-none p-1!"
            value={/^#[0-9a-fA-F]{6}$/.test(form.accentColor) ? form.accentColor : '#000000'}
            onChange={(e) => set({ accentColor: e.target.value.toUpperCase() })}
          />
        </div>
        <Choice
          label={words.textSize}
          words={words.textSizes}
          value={form.textSize}
          onChange={(textSize) => set({ textSize })}
        />
        <Choice
          label={words.paper}
          words={words.papers}
          value={form.paper}
          onChange={(paper) => set({ paper })}
        />
        <Choice
          label={words.orientation}
          words={words.orientations}
          value={form.orientation}
          onChange={(orientation) => set({ orientation })}
        />
        <CheckField
          label={words.pageNumbers}
          checked={form.pageNumbers}
          onChange={(e) => set({ pageNumbers: e.target.checked })}
        />
        <CheckField
          label={words.printedLine}
          checked={form.printedLine}
          onChange={(e) => set({ printedLine: e.target.checked })}
        />
      </div>
    </Card>
  );
}

function SignaturesCard({ form, set }: PartProps) {
  const words = useT().reportDesign;
  const change = (i: number, who: Partial<DesignForm['signatures'][number]>) =>
    set({ signatures: form.signatures.map((s, j) => (j === i ? { ...s, ...who } : s)) });
  return (
    <Card title={words.signatures}>
      <p className="mb-3 ws-body-sm ws-muted">{words.signaturesHint}</p>
      <ul className="space-y-3">
        {form.signatures.map((who, i) => (
          // The rows have no name of their own while they are typed.
          <li key={i} className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
            <TextField
              label={`${words.signer(i + 1)}, ${words.arabic}`}
              dir="rtl"
              value={who.ar}
              onChange={(e) => change(i, { ar: e.target.value })}
            />
            <TextField
              label={`${words.signer(i + 1)}, ${words.english}`}
              dir="ltr"
              value={who.en}
              onChange={(e) => change(i, { en: e.target.value })}
            />
            <Button
              type="button"
              variant="quiet"
              size="sm"
              onClick={() => set({ signatures: form.signatures.filter((_, j) => j !== i) })}
            >
              {words.removeSigner(i + 1)}
            </Button>
          </li>
        ))}
      </ul>
      {form.signatures.length < MOST_SIGNATURES && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mt-3"
          onClick={() => set({ signatures: [...form.signatures, { ar: '', en: '' }] })}
          data-testid="design-add-signature"
        >
          {words.addSigner}
        </Button>
      )}
    </Card>
  );
}

/** What one report does its own way. */
function EachCard({
  form,
  set,
  report,
  onReport,
  reports,
}: PartProps & {
  report: ReportName;
  onReport: (report: ReportName) => void;
  reports: ReportOptionsRow[];
}) {
  const t = useT();
  const words = t.reportDesign;
  const locale = useLocale();
  const entry = reports.find((r) => r.report === report);
  const own: ReportOptions = form.reports[report] ?? {};
  const change = (options: ReportOptions) =>
    set({ reports: { ...form.reports, [report]: { ...own, ...options } } });
  const habit = entry?.optional.filter((c) => !c.shown).map((c) => c.key) ?? [];
  const hidden = own.hiddenColumns ?? habit;
  return (
    <Card title={words.each}>
      <p className="mb-3 ws-body-sm ws-muted">{words.eachHint}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label={words.report}
          value={report}
          onChange={(e) => onReport(e.target.value as ReportName)}
          data-testid="design-report"
        >
          {reports.map((r) => (
            <option key={r.report} value={r.report}>
              {r.title[locale]}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={words.orientation}
          value={own.orientation ?? ''}
          onChange={(e) =>
            change({
              orientation: (e.target.value || undefined) as ReportOptions['orientation'],
            })
          }
        >
          <option value="">{words.general}</option>
          <option value="PORTRAIT">{words.orientations.PORTRAIT}</option>
          <option value="LANDSCAPE">{words.orientations.LANDSCAPE}</option>
        </SelectField>
        <TextField
          label={words.ownTitleAr}
          dir="rtl"
          placeholder={entry?.title.ar}
          value={own.titleAr ?? ''}
          onChange={(e) => change({ titleAr: e.target.value })}
        />
        <TextField
          label={words.ownTitleEn}
          dir="ltr"
          placeholder={entry?.title.en}
          value={own.titleEn ?? ''}
          onChange={(e) => change({ titleEn: e.target.value })}
          data-testid="design-own-title"
        />
        <TextArea
          label={words.ownNoteAr}
          dir="rtl"
          rows={2}
          value={own.noteAr ?? ''}
          onChange={(e) => change({ noteAr: e.target.value })}
        />
        <TextArea
          label={words.ownNoteEn}
          dir="ltr"
          rows={2}
          value={own.noteEn ?? ''}
          onChange={(e) => change({ noteEn: e.target.value })}
        />
      </div>
      <Group title={entry && entry.optional.length > 0 ? words.columns : null}>
        {entry?.optional.map((c) => (
          <CheckField
            key={c.key}
            label={c.label[locale]}
            checked={!hidden.includes(c.key)}
            onChange={(e) => change({ hiddenColumns: toggled(hidden, c.key, e.target.checked) })}
            data-testid={`design-column-${c.key}`}
          />
        ))}
      </Group>
      <Group title={null}>
        {entry?.details && (
          <CheckField
            label={words.details}
            checked={own.details ?? true}
            onChange={(e) => change({ details: e.target.checked ? undefined : false })}
          />
        )}
        <CheckField
          label={words.withSignatures}
          checked={own.signatures ?? true}
          onChange={(e) => change({ signatures: e.target.checked ? undefined : false })}
        />
      </Group>
    </Card>
  );
}

function Group({ title, children }: { title: string | null; children: ReactNode }) {
  return (
    <fieldset className="mt-4">
      {title && <legend className="ws-field__label">{title}</legend>}
      <div className="flex flex-wrap gap-x-6 gap-y-2">{children}</div>
    </fieldset>
  );
}

const FILE_NAMES = { xlsx: 'excel', docx: 'word', pdf: 'pdf' } as const;

/** The chosen report in the design being edited, drawn by the same code as the real one. */
function Sample({ value, report }: { value: JsonObject; report: ReportName }) {
  const t = useT();
  const words = t.reportDesign;
  const describe = useDescribeError();
  const sampleFn = useServerFn(sampleReport);
  const [language, setLanguage] = useState<ReportLanguage>(useLocale());
  const design = useSettledText(useDeferredValue(JSON.stringify(value)));
  const sample = useQuery({
    queryKey: ['report-sample', report, language, design],
    queryFn: () =>
      sampleFn({ data: { report, language, design: JSON.parse(design) as JsonObject } }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  });
  // A value that cannot be used yet (half an email address) keeps the last picture.
  const [last, setLast] = useState(sample.data);
  if (sample.data?.ok && sample.data !== last) setLast(sample.data);
  const shown = sample.data?.ok ? sample.data : last;
  const refused = sample.data && !sample.data.ok ? sample.data.error : null;

  const file = useMutation({
    meta: { quiet: true },
    mutationFn: async (format: ReportFormat) => {
      const answer = await fetchCsv('/api/reports/sample', (url) =>
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ report, language, format, design: value }),
        }),
      );
      if (answer.ok) saveFile(answer.blob, `sample-${report}.${format}`);
      return answer;
    },
  });
  return (
    <Card title={words.preview} className="xl:sticky xl:top-4">
      <div className="space-y-4">
        <p className="ws-body-sm ws-muted">{words.previewHint}</p>
        <div className="flex flex-wrap items-center gap-2">
          {REPORT_LANGUAGES.map((l) => (
            <button
              key={l}
              type="button"
              lang={l}
              aria-pressed={l === language}
              className={buttonClass({ variant: l === language ? 'soft' : 'quiet', size: 'sm' })}
              onClick={() => setLanguage(l)}
              data-testid={`sample-language-${l}`}
            >
              {l === 'ar' ? t.reportFiles.arabic : t.reportFiles.english}
            </button>
          ))}
          <span className="ms-auto flex flex-wrap items-center gap-2 ws-body-sm">
            {words.sample}:
            {REPORT_FORMATS.map((format) => (
              <Button
                key={format}
                type="button"
                variant="ghost"
                size="sm"
                disabled={file.isPending}
                onClick={() => file.mutate(format)}
                data-testid={`sample-${format}`}
              >
                {t.reportFiles[FILE_NAMES[format]]}
              </Button>
            ))}
          </span>
        </div>
        {file.data && !file.data.ok && <Alert>{describe(file.data.error)}</Alert>}
        {refused && (
          <div data-testid="sample-refused">
            <Alert>
              {describe(refused)}
              <span className="block">{words.outdated}</span>
            </Alert>
          </div>
        )}
        {sample.isPending && <Loading>{t.reportFiles.loading}</Loading>}
        {shown?.ok && (
          <div className="max-h-[75dvh] overflow-y-auto">
            <ReportSheet preview={shown.value} />
          </div>
        )}
      </div>
    </Card>
  );
}

/** Text once it has stayed the same for a moment, so that a word typed asks once. */
function useSettledText(text: string, ms = 400) {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), ms);
    return () => clearTimeout(timer);
  }, [text, ms]);
  return settled;
}

function History({ onBring }: { onBring: (design: JsonObject, revision: number) => void }) {
  const words = useT().reportDesign;
  const formatTime = useFormatTime();
  const historyFn = useServerFn(policyHistory);
  const history = useQuery({
    queryKey: ['admin-policy', KEY, 'PLATFORM', 'history'],
    queryFn: () => historyFn({ data: SCOPE }),
  });
  const rows = history.data?.ok ? history.data.value : [];
  return (
    <Card title={words.history}>
      {history.data?.ok && rows.length === 0 && (
        <p className="ws-body-sm ws-muted">{words.noHistory}</p>
      )}
      <ul className="space-y-2 ws-body-sm" data-testid="design-history">
        {rows.map((r) => (
          <li key={r.revision} className="flex flex-wrap items-center gap-2">
            <span>
              <bdi>#{r.revision}</bdi> · {formatTime(r.createdAt)} ·{' '}
              <bdi>{r.createdByName ?? '—'}</bdi> · {r.reason}
            </span>
            {r.value && (
              <Button
                type="button"
                variant="quiet"
                size="sm"
                onClick={() => onBring(r.value!, r.revision)}
              >
                {words.bring}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
