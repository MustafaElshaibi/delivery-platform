/** The report design as its page edits it (T-SETTLEMENT-010): texts are never null while typed. */
import type { ReportName } from './reports';

export interface ReportOptions {
  titleAr?: string | null;
  titleEn?: string | null;
  noteAr?: string | null;
  noteEn?: string | null;
  orientation?: 'PORTRAIT' | 'LANDSCAPE';
  hiddenColumns?: string[];
  details?: boolean;
  signatures?: boolean;
}

/** Texts that may stay empty; an empty one is left out of the paper. */
export const TEXTS = [
  'companyNameAr',
  'companyNameEn',
  'addressAr',
  'addressEn',
  'taxNumber',
  'registrationNumber',
  'phone',
  'email',
  'website',
  'headerTextAr',
  'headerTextEn',
  'footerTextAr',
  'footerTextEn',
] as const;
type Texts = Record<(typeof TEXTS)[number], string>;

export interface DesignForm extends Texts {
  logoSource: 'BRAND' | 'OWN' | 'NONE';
  logoFileId: string;
  logoPosition: 'START' | 'CENTER' | 'END';
  accentColor: string;
  paper: 'A4' | 'LETTER';
  orientation: 'AUTO' | 'PORTRAIT' | 'LANDSCAPE';
  textSize: 'SMALL' | 'NORMAL' | 'LARGE';
  pageNumbers: boolean;
  printedLine: boolean;
  /** Who signs, in both languages side by side. */
  signatures: { ar: string; en: string }[];
  reports: Partial<Record<ReportName, ReportOptions>>;
}

export const MOST_SIGNATURES = 4;

/** The saved policy value as the form holds it. */
export function toForm(value: Record<string, unknown>): DesignForm {
  const { signaturesAr, signaturesEn, reports, logoFileId, ...rest } = value;
  const ar = (signaturesAr ?? []) as string[];
  const en = (signaturesEn ?? []) as string[];
  const rows = Array.from({ length: Math.max(ar.length, en.length) }, (_, i) => ({
    ar: ar[i] ?? '',
    en: en[i] ?? '',
  }));
  return {
    ...rest,
    ...(Object.fromEntries(TEXTS.map((k) => [k, (value[k] as string | null) ?? ''])) as Texts),
    logoFileId: (logoFileId as string | null) ?? '',
    signatures: rows,
    reports: (reports ?? {}) as DesignForm['reports'],
  } as DesignForm;
}

const orNull = (text: string | null | undefined) => text?.trim() || null;

/** The options of one report without what it leaves to the general design. */
function ownOptions(options: ReportOptions): ReportOptions | null {
  const { titleAr, titleEn, noteAr, noteEn, ...rest } = options;
  const texts = Object.entries({ titleAr, titleEn, noteAr, noteEn }).flatMap(([key, text]) => {
    const kept = orNull(text);
    return kept ? [[key, kept] as const] : [];
  });
  const kept = Object.fromEntries([
    ...Object.entries(rest).filter(([, v]) => v !== undefined),
    ...texts,
  ]) as ReportOptions;
  return Object.keys(kept).length > 0 ? kept : null;
}

/** The form as the policy value it saves and previews. */
export function toValue(form: DesignForm): Record<string, unknown> {
  const { signatures, reports, logoFileId, ...rest } = form;
  const named = (key: 'ar' | 'en') => signatures.map((s) => s[key].trim()).filter(Boolean);
  return {
    ...rest,
    ...Object.fromEntries(TEXTS.map((k) => [k, orNull(form[k])])),
    logoFileId: orNull(logoFileId),
    signaturesAr: named('ar'),
    signaturesEn: named('en'),
    reports: Object.fromEntries(
      Object.entries(reports).flatMap(([name, options]) => {
        const own = ownOptions(options);
        return own ? [[name, own]] : [];
      }),
    ),
  };
}

/** The columns a report leaves out after one is switched on or off. */
export function toggled(hidden: readonly string[], key: string, shown: boolean): string[] {
  const others = hidden.filter((k) => k !== key);
  return shown ? others : [...others, key];
}
