import { Injectable, StreamableFile } from '@nestjs/common';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  type DocumentContent,
  type DocumentFormat,
  type DocumentImage,
  type DocumentLanguage,
  FORMAT_TYPES,
  imageSize,
  renderDocument,
  type ReportName,
} from '../../../platform/documents/index.js';
import { POLICIES, PolicyResolver } from '../../configuration/configuration.public.js';
import { FileQueries } from '../../files/files.public.js';
import {
  AccountDirectory,
  type Principal,
  type RequestContext,
} from '../../identity/identity.public.js';
import { WASSEL_LOGO_PNG } from '../domain/wassel-logo.js';
import { applyReportOptions, type DesignSettings, designFor } from '../domain/report-design.js';
import { LineBudget } from './line-budget.js';

/** Builds what a report shows, reading no more lines than the budget allows. */
export type ReportBuilder = (lines: LineBudget) => Promise<DocumentContent>;

export interface ReportRequest {
  report: ReportName;
  language: DocumentLanguage;
  build: ReportBuilder;
  principal: Principal;
  /** Settings that are not saved yet: the design page shows what they would do. */
  draft?: DesignSettings;
}
export interface ReportFileRequest extends ReportRequest {
  format: DocumentFormat;
  /** Shown in the browser (to print) instead of saved. */
  inline: boolean;
  context: RequestContext;
  /** What the audit trail says about this export. A sample holds no data and needs none. */
  audit: null | {
    action: string;
    resourceType: string;
    resourceId?: string;
    metadata: Record<string, string | boolean | undefined>;
  };
}

const WASSEL = POLICIES['platform.branding'].defaultValue;

/** The logo of a platform that has not uploaded one, while it is still called Wassel. */
function wasselLogo(language: DocumentLanguage): DocumentImage | null {
  const bytes = Buffer.from(WASSEL_LOGO_PNG[language], 'base64');
  const size = imageSize(bytes);
  return size && { bytes, ...size };
}

const sentFile = (bytes: Buffer, type: string, name: string, inline: boolean) =>
  new StreamableFile(bytes, {
    type,
    disposition: `${inline ? 'inline' : 'attachment'}; filename="${name}"`,
  });

/** Logos are never changed in place (a new upload is a new file), so a few are kept in memory. */
const KEPT_LOGOS = 4;

/**
 * Every report as a page on screen and as a file (T-SETTLEMENT-010). The module that owns a report builds
 * its content; the design (policy `platform.report_design`) is put on here, once, for all of them.
 * The caller has already checked the permission of the report.
 */
@Injectable()
export class ReportDocuments {
  private readonly logos = new Map<string, DocumentImage>();

  constructor(
    private readonly policies: PolicyResolver,
    private readonly files: FileQueries,
    private readonly accounts: AccountDirectory,
    private readonly audit: AuditLogService,
  ) {}

  /** The first lines of the report as they will be printed. */
  async preview(request: ReportRequest) {
    const content = await request.build(LineBudget.preview());
    const { design, settings, logoFileId } = await this.design(request);
    const { logo, ...look } = design;
    const urls = logoFileId ? await this.files.publicFiles('BRANDING_ASSET', [logoFileId]) : null;
    const logoUrl = logoFileId
      ? (urls?.get(logoFileId)?.url ?? null)
      : `data:image/png;base64,${WASSEL_LOGO_PNG[request.language]}`;
    return {
      report: request.report,
      content: applyReportOptions(content, request.report, settings),
      design: { ...look, logoUrl: logo ? logoUrl : null },
    };
  }

  /** The whole report as a file. Refusals come first; an export is audited before it is sent. */
  async file(request: ReportFileRequest): Promise<StreamableFile> {
    const { report, format, language, context, audit } = request;
    const content = await request.build(LineBudget.file(format));
    const { design, settings, printedAt } = await this.design(request);
    const bytes = await renderDocument(
      format,
      applyReportOptions(content, report, settings),
      design,
      printedAt,
    );
    if (audit) {
      await this.audit.record({
        actorType: 'USER',
        actorId: request.principal.userId,
        action: audit.action,
        resourceType: audit.resourceType,
        resourceId: audit.resourceId,
        requestId: context.requestId ?? undefined,
        metadata: { report, format, language, ...audit.metadata },
      });
    }
    const name = `wassel-${report}-${printedAt.toISOString().slice(0, 10)}.${format}`;
    return sentFile(bytes, FORMAT_TYPES[format], name, request.inline);
  }

  /**
   * A receipt as a PDF in the platform's design (T-ORDER-014). The caller has checked whose it is.
   * It is the reader's own record, so nobody is named as having printed it.
   */
  async receipt(request: {
    language: DocumentLanguage;
    content: DocumentContent;
    /** The order number, as digits. */
    number: string;
    inline: boolean;
  }): Promise<StreamableFile> {
    const { language, content } = request;
    const { design, printedAt } = await this.design({ report: null, language, principal: null });
    const bytes = await renderDocument('pdf', content, design, printedAt);
    const name = `wassel-receipt-${request.number}.pdf`;
    return sentFile(bytes, FORMAT_TYPES.pdf, name, request.inline);
  }

  private async design({
    report,
    language,
    principal,
    draft,
  }: {
    report: ReportName | null;
    language: DocumentLanguage;
    principal: Principal | null;
    draft?: DesignSettings;
  }) {
    const settings = draft ?? (await this.policies.require('platform.report_design', {}));
    const brand = await this.policies.require('platform.branding', {});
    const names = principal ? await this.accounts.displayNames([principal.userId]) : null;
    const logoFileId = {
      BRAND: brand.logoLightFileId,
      OWN: settings.logoFileId,
      NONE: null,
    }[settings.logoSource];
    const ownLogo =
      settings.logoSource === 'BRAND' &&
      (language === 'ar' ? brand.nameAr === WASSEL?.nameAr : brand.nameEn === WASSEL?.nameEn);
    const printedAt = new Date();
    const design = designFor({
      settings,
      brand,
      report,
      language,
      logo: logoFileId ? await this.logo(logoFileId) : ownLogo ? wasselLogo(language) : null,
      printed: { at: printedAt, by: (principal && names?.get(principal.userId)) ?? null },
    });
    return { settings, design, logoFileId, printedAt };
  }

  /** Null when the file is gone or is a type Word and PDF cannot hold: the report still prints. */
  private async logo(fileId: string): Promise<DocumentImage | null> {
    const kept = this.logos.get(fileId);
    if (kept) return kept;
    const file = await this.files.publicBytes('BRANDING_ASSET', fileId);
    const size = file && imageSize(file.bytes);
    if (!size) return null;
    const logo = { bytes: file.bytes, ...size };
    if (this.logos.size >= KEPT_LOGOS) this.logos.clear();
    this.logos.set(fileId, logo);
    return logo;
  }
}
