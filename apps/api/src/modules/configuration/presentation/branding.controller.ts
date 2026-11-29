import { createHash } from 'node:crypto';
import { Controller, Get, Headers, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import type { Response } from 'express';
import { ApiEnvelopedResponse } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { FileQueries } from '../../files/files.public.js';
import { PolicyResolver } from '../application/policy-resolver.js';

class BrandingQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Market-specific branding, if any' })
  @IsOptional()
  @IsUUID()
  marketId?: string;
}

class LocalizedDto {
  @ApiProperty() ar!: string;
  @ApiProperty() en!: string;
}

class OptionalLocalizedDto {
  @ApiProperty({ type: String, nullable: true }) ar!: string | null;
  @ApiProperty({ type: String, nullable: true }) en!: string | null;
}

class BrandingAppsDto {
  @ApiProperty({ type: LocalizedDto }) customer!: LocalizedDto;
  @ApiProperty({ type: LocalizedDto }) courier!: LocalizedDto;
  @ApiProperty({ type: LocalizedDto }) merchant!: LocalizedDto;
  @ApiProperty({ type: LocalizedDto }) admin!: LocalizedDto;
}

class BrandingColorsDto {
  @ApiProperty({ example: '#0F766E' }) primary!: string;
  @ApiProperty() secondary!: string;
  @ApiProperty() accent!: string;
}

class BrandingAssetsDto {
  @ApiProperty({ type: String, nullable: true }) logoLight!: string | null;
  @ApiProperty({ type: String, nullable: true }) logoDark!: string | null;
  @ApiProperty({ type: String, nullable: true }) favicon!: string | null;
}

class BrandingLinksDto {
  @ApiProperty({ type: String, nullable: true }) website!: string | null;
  @ApiProperty({ type: String, nullable: true }) terms!: string | null;
  @ApiProperty({ type: String, nullable: true }) privacy!: string | null;
  @ApiProperty({ type: String, nullable: true }) facebook!: string | null;
  @ApiProperty({ type: String, nullable: true }) instagram!: string | null;
  @ApiProperty({ type: String, nullable: true }) x!: string | null;
}

class BrandingSupportDto {
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
}

export class BrandingDto {
  @ApiProperty({ description: 'Changes whenever any field changes (cache key)' }) version!: string;
  @ApiProperty({ type: LocalizedDto }) name!: LocalizedDto;
  @ApiProperty({ type: BrandingAppsDto }) apps!: BrandingAppsDto;
  @ApiProperty({ type: OptionalLocalizedDto }) description!: OptionalLocalizedDto;
  @ApiProperty({ type: BrandingColorsDto }) colors!: BrandingColorsDto;
  @ApiProperty({ enum: ['light', 'dark', 'system'] }) defaultTheme!: string;
  @ApiProperty({ type: BrandingAssetsDto }) assets!: BrandingAssetsDto;
  @ApiProperty({ type: BrandingSupportDto }) support!: BrandingSupportDto;
  @ApiProperty({ type: BrandingLinksDto }) links!: BrandingLinksDto;
  @ApiProperty({ type: String, nullable: true }) companyLegalName!: string | null;
}

/**
 * Public platform identity (T-BRAND-001): what every app and page may show about Wassel. Only
 * the fields of the `platform.branding` policy, mapped explicitly (nothing else of the
 * configuration is exposed); logos as public URLs of READY branding files. Cacheable: apps keep
 * the last good copy and a bundled fallback, so this endpoint is never needed to start.
 */
@ApiTags('branding')
@Controller('branding')
export class BrandingController {
  constructor(
    private readonly policies: PolicyResolver,
    private readonly files: FileQueries,
  ) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'Public branding (names, colours, logos, links); no sign-in needed' })
  @ApiEnvelopedResponse(BrandingDto)
  async get(
    @Query() query: BrandingQueryDto,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<BrandingDto | undefined> {
    const b = await this.policies.require(
      'platform.branding',
      query.marketId ? { marketId: query.marketId } : {},
    );
    const fileIds = [b.logoLightFileId, b.logoDarkFileId, b.faviconFileId].filter(
      (id): id is string => id !== null,
    );
    const urls = await this.files.publicFiles('BRANDING_ASSET', fileIds);
    const url = (id: string | null) => (id ? (urls.get(id)?.url ?? null) : null);
    const body: Omit<BrandingDto, 'version'> = {
      name: { ar: b.nameAr, en: b.nameEn },
      apps: {
        customer: { ar: b.nameAr, en: b.nameEn },
        courier: { ar: b.courierAppNameAr, en: b.courierAppNameEn },
        merchant: { ar: b.merchantPortalNameAr, en: b.merchantPortalNameEn },
        admin: { ar: b.adminPortalNameAr, en: b.adminPortalNameEn },
      },
      description: { ar: b.descriptionAr, en: b.descriptionEn },
      colors: { primary: b.primaryColor, secondary: b.secondaryColor, accent: b.accentColor },
      defaultTheme: b.defaultTheme,
      assets: {
        logoLight: url(b.logoLightFileId),
        logoDark: url(b.logoDarkFileId),
        favicon: url(b.faviconFileId),
      },
      support: { phone: b.supportPhone, email: b.supportEmail },
      links: {
        website: b.websiteUrl,
        terms: b.termsUrl,
        privacy: b.privacyUrl,
        facebook: b.facebookUrl,
        instagram: b.instagramUrl,
        x: b.xUrl,
      },
      companyLegalName: b.companyLegalName,
    };
    const version = createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
    const etag = `"${version}"`;
    res.setHeader('ETag', etag);
    // Short shared cache: a change shows within a minute; clients revalidate with the ETag.
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=600');
    if (ifNoneMatch === etag) {
      res.status(304);
      return undefined;
    }
    return { version, ...body };
  }
}
