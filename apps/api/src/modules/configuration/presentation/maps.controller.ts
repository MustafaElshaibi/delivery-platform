import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { Permission, RequirePermissions } from '../../identity/identity.public.js';
import { MapProviderResolver } from '../application/map-provider-resolver.js';
import {
  MAP_CAPABILITIES,
  MAP_PROVIDER_IDS,
  MAP_PROVIDERS,
  type MapCapability,
} from '../domain/map-providers.js';

class MapTilesQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Market-specific provider, if any' })
  @IsOptional()
  @IsUUID()
  marketId?: string;
}

export class MapBoundsDto {
  @ApiProperty() west!: number;
  @ApiProperty() south!: number;
  @ApiProperty() east!: number;
  @ApiProperty() north!: number;
}

export class MapTilesDto {
  @ApiProperty({ description: 'false: no tile provider is on; show no map' }) enabled!: boolean;
  @ApiProperty({ type: String, nullable: true, example: 'https://tiles.example.com/{z}/{x}/{y}' })
  urlTemplate!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Must be shown on the map' })
  attribution!: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'null: do not store tiles' })
  cacheTtlSeconds!: number | null;
  @ApiProperty({ type: 'integer', nullable: true, description: 'Lowest zoom the source has' })
  minZoom!: number | null;
  @ApiProperty({ type: 'integer', nullable: true, description: 'Highest zoom the source has' })
  maxZoom!: number | null;
  @ApiProperty({ type: () => MapBoundsDto, nullable: true, description: 'Area the tiles cover' })
  bounds!: MapBoundsDto | null;
}

export class MapProviderDto {
  @ApiProperty({ enum: MAP_PROVIDER_IDS }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: MAP_CAPABILITIES, isArray: true }) capabilities!: MapCapability[];
}

/** What a map screen needs, and nothing else of the `maps.providers` policy (T-GEO-010). */
@ApiTags('maps')
@Controller('maps')
export class MapTilesController {
  constructor(private readonly maps: MapProviderResolver) {}

  @Get('tiles')
  @Public()
  @ApiOperation({ summary: 'The active map tile source, if any; no sign-in needed' })
  @ApiEnvelopedResponse(MapTilesDto)
  async tiles(@Query() query: MapTilesQueryDto): Promise<MapTilesDto> {
    const result = await this.maps.tiles(query.marketId ? { marketId: query.marketId } : {});
    if (result.status !== 'ok') {
      return {
        enabled: false,
        urlTemplate: null,
        attribution: null,
        cacheTtlSeconds: null,
        minZoom: null,
        maxZoom: null,
        bounds: null,
      };
    }
    return {
      enabled: true,
      urlTemplate: result.value.urlTemplate,
      attribution: result.credit.attribution,
      cacheTtlSeconds: result.credit.cacheTtlSeconds,
      minZoom: result.value.minZoom,
      maxZoom: result.value.maxZoom,
      bounds: result.value.bounds,
    };
  }
}

@ApiTags('admin')
@ApiErrorResponses(401, 403)
@Controller('admin/maps')
@RequirePermissions(Permission.POLICIES_READ)
export class AdminMapsController {
  @Get('providers')
  @ApiOperation({ summary: 'Map providers that can be chosen, and what each one offers' })
  @ApiEnvelopedResponse(MapProviderDto, { isArray: true })
  providers(): MapProviderDto[] {
    return MAP_PROVIDER_IDS.map((id) => ({
      id,
      name: MAP_PROVIDERS[id].name,
      capabilities: [...MAP_PROVIDERS[id].capabilities],
    }));
  }
}
