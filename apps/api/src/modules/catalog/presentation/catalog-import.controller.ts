import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import {
  CurrentPrincipal,
  Permission,
  type Principal,
  ReqContext,
  type RequestContext,
  RequirePermissions,
} from '../../identity/identity.public.js';
import { MembershipAccess } from '../../merchants/merchants.public.js';
import { CatalogImportService } from '../application/catalog-import.service.js';
import {
  CatalogImportDto,
  CatalogImportFileDto,
  CatalogImportFileQueryDto,
  CatalogImportPlanDto,
  CatalogImportPreviewDto,
  CatalogImportResultDto,
} from './catalog-import.dto.js';

const MAX_ERRORS_SENT = 500;

/**
 * Importing a branch's catalogue from a CSV file (T-CATALOG-007). Every route needs
 * `catalog.manage` in the branch's scope (outside scope → 404).
 */
@ApiTags('merchant')
@ApiErrorResponses(400, 401, 403, 404, 409, 413, 422)
@Controller('merchant/stores/:storeId/catalog/import')
@RequirePermissions(Permission.MERCHANT_PORTAL)
export class CatalogImportController {
  constructor(
    private readonly access: MembershipAccess,
    private readonly imports: CatalogImportService,
  ) {}

  @Get('file')
  @ApiOperation({ summary: 'The catalogue as a CSV file to edit and upload (titles when empty)' })
  @ApiEnvelopedResponse(CatalogImportFileDto)
  async file(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Query() query: CatalogImportFileQueryDto,
  ) {
    await this.access.forStore(principal, storeId, 'catalog.manage', { write: false });
    const file = await this.imports.file(storeId, query.language ?? 'en');
    return { fileName: 'catalog.csv', ...file };
  }

  @Post('preview')
  @HttpCode(200)
  @ApiOperation({ summary: 'What a file would create and change, with every error. Saves nothing' })
  @ApiEnvelopedResponse(CatalogImportPlanDto)
  async preview(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: CatalogImportPreviewDto,
  ) {
    await this.access.forStore(principal, storeId, 'catalog.manage', { write: true });
    const { plan, currency, fingerprint } = await this.imports.preview(
      storeId,
      Buffer.from(body.fileBase64, 'base64'),
    );
    return {
      fingerprint,
      currency,
      rowCount: plan.rowCount,
      unchanged: plan.unchanged,
      newCategories: plan.newCategories.map(({ name, nameAr }) => ({ name, nameAr })),
      creates: plan.creates.map((p) => ({
        row: p.row,
        category: p.category.name,
        name: p.name,
        nameAr: p.nameAr,
        description: p.description,
        priceMinor: p.priceMinor.toString(),
        requiresPrescription: p.requiresPrescription,
        sizes: p.variants.map((v) => ({ ...v, priceMinor: v.priceMinor.toString() })),
      })),
      updates: plan.updates.map(({ productId, name, changes }) => ({ productId, name, changes })),
      errors: plan.errors.slice(0, MAX_ERRORS_SENT),
      errorCount: plan.errors.length,
      canImport: plan.errors.length === 0 && plan.creates.length + plan.updates.length > 0,
    };
  }

  @Post()
  @HttpCode(200)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: '8–128 chars; retries replay',
  })
  @ApiOperation({ summary: 'Save the previewed file: everything in one transaction, or nothing' })
  @ApiEnvelopedResponse(CatalogImportResultDto)
  async confirm(
    @CurrentPrincipal() principal: Principal,
    @Param('storeId', new ParseUUIDPipe()) storeId: string,
    @Body() body: CatalogImportDto,
    @Headers('idempotency-key') key: string | undefined,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.access.forStore(principal, storeId, 'catalog.manage', { write: true });
    const { replayed, ...result } = await this.imports.confirm(
      storeId,
      Buffer.from(body.fileBase64, 'base64'),
      body.fingerprint,
      key ?? '',
      { principal, ctx },
    );
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return result;
  }
}
