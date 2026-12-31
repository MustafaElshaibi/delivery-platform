import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { type CSSProperties, useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { fetchCsv } from '../lib/ledger-report-view';
import {
  isFigure,
  REPORT_LANGUAGES,
  type ReportFormat,
  reportFileHref,
  type ReportLanguage,
  type ReportQuestion,
  reportValue,
} from '../lib/reports';
import { useHydrated } from '../lib/use-hydrated';
import { reportPreview, type ReportPreview } from '../server/reports.functions';
import { saveFile } from './csv';
import { Dialog } from './dialog';
import { FIN } from './finance';
import { Alert, Button, buttonClass, Loading } from './ui';

type Table = ReportPreview['content']['tables'][number];

/** Figures and identifiers read left to right in both languages. */
const leftToRight = (kind: string) => kind !== 'text';

function SheetTable({ table }: { table: Table }) {
  return (
    <section className="space-y-2">
      {table.title && <h4 className="sheet__section">{table.title}</h4>}
      {table.rows.length === 0 ? (
        <p className="sheet__muted">{table.empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="sheet__table">
            <thead>
              <tr>
                {table.columns.map((c) => (
                  <th key={c.key} scope="col" className={isFigure(c.kind) ? 'ws-end' : ''}>
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, i) => (
                // The lines have no id of their own and never move.
                <tr key={i} data-role={row.role}>
                  {row.cells.map((cell, j) => {
                    const { key, kind } = table.columns[j]!;
                    return (
                      <td key={key} className={isFigure(kind) ? 'ws-end whitespace-nowrap' : ''}>
                        <bdi dir={leftToRight(kind) ? 'ltr' : undefined}>
                          {reportValue(cell, kind)}
                        </bdi>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** A report drawn as its first page: the same design, words and figures as the files. */
export function ReportSheet({ preview }: { preview: ReportPreview }) {
  const words = useT().reportFiles;
  const { content, design } = preview;
  const lines = [...design.companyLines, ...(design.headerText ? [design.headerText] : [])];
  return (
    <article
      dir={content.language === 'ar' ? 'rtl' : 'ltr'}
      lang={content.language}
      aria-label={content.title}
      className="sheet"
      style={{ '--sheet-accent': design.accentColor } as CSSProperties}
      data-testid="report-sheet"
      data-size={design.textSize}
      data-orientation={design.orientation}
    >
      <header className="sheet__head" data-logo={design.logoUrl ? design.logoPosition : 'NONE'}>
        {design.logoUrl && <img src={design.logoUrl} alt="" className="sheet__logo" />}
        <div className="min-w-0">
          {design.companyName && <p className="sheet__company">{design.companyName}</p>}
          {lines.map((line, i) => (
            <p key={i} className="sheet__muted">
              {line}
            </p>
          ))}
        </div>
      </header>
      <h3 className="sheet__title">{content.title}</h3>
      {content.note && <p>{content.note}</p>}
      <dl className="sheet__facts">
        {content.facts.map((f, i) => (
          <div key={i}>
            <dt>{f.label}:</dt>
            <dd>
              <bdi dir={leftToRight(f.kind) ? 'ltr' : undefined}>
                {reportValue(f.value, f.kind)}
              </bdi>
            </dd>
          </div>
        ))}
      </dl>
      {content.warnings.map((w) => (
        <p key={w} className="sheet__warning" data-testid="report-warning">
          {w}
        </p>
      ))}
      {content.tables.map((table, i) => (
        <SheetTable key={i} table={table} />
      ))}
      {content.tables.some((t) => t.more) && (
        <p className="sheet__more" data-testid="report-more">
          {words.firstLines}
        </p>
      )}
      {design.signatures.length > 0 && (
        <div className="sheet__signatures">
          {design.signatures.map((who) => (
            <p key={who}>{who}</p>
          ))}
        </div>
      )}
      {(design.footerText || design.printedLine) && (
        <footer className="sheet__foot sheet__muted">
          {design.footerText && <p>{design.footerText}</p>}
          {design.printedLine && <p>{design.printedLine}</p>}
        </footer>
      )}
    </article>
  );
}

const FILES: { format: ReportFormat; name: 'excel' | 'word' | 'pdf' }[] = [
  { format: 'xlsx', name: 'excel' },
  { format: 'docx', name: 'word' },
  { format: 'pdf', name: 'pdf' },
];

/** Prints a report or saves it as a file, in the language chosen beside the buttons. */
function ReportTools({
  question,
  language,
  onLanguage,
  csvHref,
  canDesign,
}: {
  question: ReportQuestion;
  language: ReportLanguage;
  onLanguage: (language: ReportLanguage) => void;
  csvHref?: string;
  canDesign: boolean;
}) {
  const words = useT().reportFiles;
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const save = useMutation({
    meta: { quiet: true },
    mutationFn: async ({ href, name }: { href: string; name: string }) => {
      const file = await fetchCsv(href);
      if (file.ok) saveFile(file.blob, name);
      return file;
    },
  });
  const day = new Date().toISOString().slice(0, 10);
  const busy = !hydrated || save.isPending;
  const button = (key: string, label: string, name: string, href: string, title: string) => (
    <Button
      key={key}
      variant="ghost"
      size="sm"
      disabled={busy}
      title={title}
      onClick={() => save.mutate({ href, name })}
      data-testid={`report-${key}`}
    >
      {label}
    </Button>
  );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2" data-testid="report-tools">
        <div role="group" aria-label={words.language} className="flex gap-1">
          {REPORT_LANGUAGES.map((l) => (
            <button
              key={l}
              type="button"
              lang={l}
              aria-pressed={l === language}
              className={buttonClass({ variant: l === language ? 'soft' : 'quiet', size: 'sm' })}
              onClick={() => onLanguage(l)}
              data-testid={`report-language-${l}`}
            >
              {l === 'ar' ? words.arabic : words.english}
            </button>
          ))}
        </div>
        <span className="ms-auto flex flex-wrap items-center gap-2">
          <a
            href={reportFileHref(question, { format: 'pdf', language, inline: true })}
            target="_blank"
            rel="noreferrer"
            className={buttonClass({ size: 'sm' })}
            data-testid="report-print"
          >
            {words.print}
          </a>
          {FILES.map(({ format, name }) =>
            button(
              format,
              words[name],
              `wassel-${question.report}-${day}.${format}`,
              reportFileHref(question, { format, language }),
              words.save(words[name]),
            ),
          )}
          {csvHref &&
            button(
              'csv',
              words.csv,
              `wassel-${question.report}-${day}.csv`,
              csvHref,
              words.save(words.csv),
            )}
        </span>
      </div>
      {save.isPending && (
        <p role="status" className="ws-caption ws-muted">
          {words.preparing}
        </p>
      )}
      {save.data && !save.data.ok && (
        <div data-testid="report-file-error">
          <Alert>{describe(save.data.error)}</Alert>
        </div>
      )}
      {canDesign && (
        <p className="ws-caption">
          <Link to="/report-design" className="link">
            {words.design}
          </Link>
        </p>
      )}
    </div>
  );
}

/** A report on the page: how it will look, and everything that can be done with it. */
export function ReportView({
  question,
  csvHref,
  canDesign = false,
}: {
  question: ReportQuestion;
  csvHref?: string;
  /** Whether the person may change the design of reports (`branding.manage`). */
  canDesign?: boolean;
}) {
  const t = useT();
  const describe = useDescribeError();
  const previewFn = useServerFn(reportPreview);
  const [language, setLanguage] = useState<ReportLanguage>(useLocale());
  const preview = useQuery({
    queryKey: [FIN, 'report-preview', question, language],
    queryFn: () => previewFn({ data: { question, language } }),
    staleTime: 0,
    retry: false,
  });
  const failed = preview.data && !preview.data.ok ? describe(preview.data.error) : null;
  return (
    <div className="space-y-4">
      <ReportTools
        // A new question forgets an earlier refusal.
        key={reportFileHref(question, { format: 'pdf', language })}
        question={question}
        language={language}
        onLanguage={setLanguage}
        csvHref={csvHref}
        canDesign={canDesign}
      />
      {preview.isPending && <Loading shape="table">{t.reportFiles.loading}</Loading>}
      {(failed ?? preview.isError) && (
        <div className="space-y-2" data-testid="report-error">
          <Alert>{failed ?? t.common.unexpected('UNEXPECTED')}</Alert>
          <Button variant="ghost" size="sm" onClick={() => void preview.refetch()}>
            {t.finance.common.retry}
          </Button>
        </div>
      )}
      {preview.data?.ok && <ReportSheet preview={preview.data.value} />}
    </div>
  );
}

/** Opens a report over the page that shows its figures. */
export function ReportButton(props: Parameters<typeof ReportView>[0]) {
  const words = useT().reportFiles;
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        disabled={!hydrated}
        onClick={() => setOpen(true)}
        data-testid={`open-report-${props.question.report}`}
      >
        {words.preview}
      </Button>
      {open && (
        <Dialog kind="page" label={words.previewTitle} onClose={() => setOpen(false)}>
          <div className="space-y-4 p-4 sm:p-6">
            <div className="flex items-center gap-3">
              <h2 className="ws-title">{words.previewTitle}</h2>
              <Button
                variant="quiet"
                size="sm"
                className="ms-auto"
                onClick={() => setOpen(false)}
                data-testid="report-close"
              >
                {words.close}
              </Button>
            </div>
            <ReportView {...props} />
          </div>
        </Dialog>
      )}
    </>
  );
}
