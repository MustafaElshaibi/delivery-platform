import type {
  DocumentContent,
  DocumentDesign,
  DocumentImage,
  DocumentLanguage,
  ReportName,
} from '../../../platform/documents/index.js';
import { keepOrder, withoutColumns } from '../../../platform/documents/index.js';
import type { PolicyValue } from '../../configuration/configuration.public.js';
import { hiddenColumns, REPORT_CATALOGUE } from './report-catalogue.js';

export type DesignSettings = PolicyValue<'platform.report_design'>;
export interface BrandForReports {
  nameAr: string;
  nameEn: string;
  companyLegalName: string | null;
}

const LABEL = {
  taxNumber: { ar: 'الرقم الضريبي', en: 'Tax number' },
  registrationNumber: { ar: 'السجل التجاري', en: 'Commercial registration' },
  printed: { ar: 'طُبع في', en: 'Printed' },
  by: { ar: 'بواسطة', en: 'by' },
} as const;

/** The lines under the company's name. A detail nobody has filled in is left out. */
function companyLines(d: DesignSettings, brand: BrandForReports, language: DocumentLanguage) {
  const ar = language === 'ar';
  const numbered = (key: 'taxNumber' | 'registrationNumber') =>
    d[key] ? `${LABEL[key][language]}: ${keepOrder(d[key])}` : null;
  const contact = [d.phone, d.email, d.website].flatMap((v) => (v ? [keepOrder(v)] : []));
  return [
    brand.companyLegalName,
    ar ? d.addressAr : d.addressEn,
    [numbered('taxNumber'), numbered('registrationNumber')].filter(Boolean).join(' · '),
    contact.join(' · '),
  ].filter((line): line is string => Boolean(line));
}

export interface DesignInput {
  settings: DesignSettings;
  brand: BrandForReports;
  report: ReportName;
  language: DocumentLanguage;
  logo: DocumentImage | null;
  printed: { at: Date; by: string | null };
}

/** The design as one report in one language uses it. */
export function designFor(input: DesignInput): DocumentDesign {
  const { settings: d, brand, report, language, logo, printed } = input;
  const ar = language === 'ar';
  const own = d.reports[report];
  const wide = REPORT_CATALOGUE[report].wide;
  const chosen = own?.orientation ?? d.orientation;
  const at = keepOrder(`${printed.at.toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  const by = printed.by ? ` ${LABEL.by[language]} ${printed.by}` : '';
  return {
    logo,
    logoPosition: d.logoPosition,
    companyName: (ar ? d.companyNameAr : d.companyNameEn) ?? (ar ? brand.nameAr : brand.nameEn),
    companyLines: companyLines(d, brand, language),
    headerText: (ar ? d.headerTextAr : d.headerTextEn) || null,
    footerText: (ar ? d.footerTextAr : d.footerTextEn) || null,
    accentColor: d.accentColor,
    paper: d.paper,
    orientation: chosen === 'AUTO' ? (wide ? 'LANDSCAPE' : 'PORTRAIT') : chosen,
    textSize: d.textSize,
    pageNumbers: d.pageNumbers,
    printedLine: d.printedLine ? `${LABEL.printed[language]} ${at}${by}` : null,
    signatures: own?.signatures === false ? [] : ar ? d.signaturesAr : d.signaturesEn,
  };
}

/** The report's own title and note, and the columns and lines its design keeps. */
export function applyReportOptions(
  content: DocumentContent,
  report: ReportName,
  settings: DesignSettings,
): DocumentContent {
  const own = settings.reports[report];
  const ar = content.language === 'ar';
  const kept = withoutColumns(content, hiddenColumns(report, own?.hiddenColumns));
  return {
    ...kept,
    title: (ar ? own?.titleAr : own?.titleEn) || content.title,
    note: (ar ? own?.noteAr : own?.noteEn) || content.note,
    tables:
      own?.details === false
        ? kept.tables.map((t) => ({ ...t, rows: t.rows.filter((r) => r.role !== 'detail') }))
        : kept.tables,
  };
}
