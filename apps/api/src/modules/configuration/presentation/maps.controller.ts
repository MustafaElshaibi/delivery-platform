import { applyDecorators, Controller, Get, Header, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../../../platform/http/openapi.js';
import { Public } from '../../../platform/http/public.decorator.js';
import { Permission, RequirePermissions } from '../../identity/identity.public.js';
import { MapProviderResolver } from '../application/map-provider-resolver.js';
import type { GeocodedPlace, MapOutcome } from '../domain/map-ports.js';
import {
  DEFAULT_MAP_STYLE,
  MAP_CAPABILITIES,
  MAP_PROVIDER_IDS,
  MAP_PROVIDERS,
  MAP_STYLES,
  type MapCapability,
  STYLE_PLACEHOLDER,
} from '../domain/map-providers.js';

const degrees = (limit: number) =>
  applyDecorators(
    Type(() => Number),
    IsNumber({ allowNaN: false, allowInfinity: false }),
    Min(-limit),
    Max(limit),
  );
const Latitude = () => degrees(90);
const Longitude = () => degrees(180);

const oneOfPoint = (o: { lat?: number; lng?: number }) =>
  o.lat !== undefined || o.lng !== undefined;

/** Each city may have its own map. The first of city, market and point that is given counts. */
class MapTilesQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'The map of this city' })
  @IsOptional()
  @IsUUID()
  cityId?: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'The map of this market' })
  @IsOptional()
  @IsUUID()
  marketId?: string;
  @ApiPropertyOptional({
    description:
      'With lng: the map of the served city at or near this point. Two decimals (about 1 km) are enough; send no more. Without any of these: the platform map.',
  })
  @ValidateIf(oneOfPoint)
  @Latitude()
  lat?: number;
  @ApiPropertyOptional()
  @ValidateIf(oneOfPoint)
  @Longitude()
  lng?: number;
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
  @ApiProperty({
    type: String,
    nullable: true,
    description: `The same address with {style} left in, when there is one image set per style (${MAP_STYLES.join(', ')})`,
  })
  styledUrlTemplate!: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'MapLibre style of the vector map, may hold {style}; its links are relative to it',
  })
  vectorStyleUrl!: string | null;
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
  @ApiProperty({
    description: 'true: a place search is switched on (GET /maps/search); offer a search box',
  })
  searchEnabled!: boolean;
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
    const { cityId, marketId, lat, lng } = query;
    const context = cityId
      ? await this.maps.contextOfCity(cityId)
      : marketId
        ? { marketId }
        : lat !== undefined && lng !== undefined
          ? await this.maps.contextAt({ lat, lng })
          : {};
    const result = await this.maps.tiles(context);
    if (result.status !== 'ok') {
      return {
        enabled: false,
        urlTemplate: null,
        styledUrlTemplate: null,
        vectorStyleUrl: null,
        attribution: null,
        cacheTtlSeconds: null,
        minZoom: null,
        maxZoom: null,
        bounds: null,
        searchEnabled: false,
      };
    }
    const { urlTemplate } = result.value;
    return {
      enabled: true,
      urlTemplate: urlTemplate.replaceAll(STYLE_PLACEHOLDER, DEFAULT_MAP_STYLE),
      styledUrlTemplate: urlTemplate.includes(STYLE_PLACEHOLDER) ? urlTemplate : null,
      vectorStyleUrl: result.value.vectorStyleUrl,
      attribution: result.credit.attribution,
      cacheTtlSeconds: result.credit.cacheTtlSeconds,
      minZoom: result.value.minZoom,
      maxZoom: result.value.maxZoom,
      bounds: result.value.bounds,
      searchEnabled: await this.maps.searchEnabled(context),
    };
  }
}

const LANGUAGES = ['ar', 'en'] as const;
type Language = (typeof LANGUAGES)[number];

export class MapSearchQueryDto {
  @ApiProperty({ minLength: 2, maxLength: 120, description: 'A street, neighbourhood or landmark' })
  @IsString()
  @Length(2, 120)
  q!: string;
  @ApiPropertyOptional({ enum: LANGUAGES, default: 'ar' })
  @IsOptional()
  @IsIn(LANGUAGES)
  language?: Language;
  @ApiPropertyOptional({ type: 'integer', minimum: 1, maximum: 10, default: 6 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  limit?: number;
  @ApiPropertyOptional({ description: 'With lng: places near this point come first' })
  @ValidateIf(oneOfPoint)
  @Latitude()
  lat?: number;
  @ApiPropertyOptional()
  @ValidateIf(oneOfPoint)
  @Longitude()
  lng?: number;
}

export class MapReverseQueryDto {
  @ApiProperty({ example: 12.7797 }) @Latitude() lat!: number;
  @ApiProperty({ example: 45.0367 }) @Longitude() lng!: number;
  @ApiPropertyOptional({ enum: LANGUAGES, default: 'ar' })
  @IsOptional()
  @IsIn(LANGUAGES)
  language?: Language;
}

export class MapPlaceDto {
  @ApiProperty() lat!: number;
  @ApiProperty() lng!: number;
  @ApiProperty({ example: 'مسجد العيدروس' }) label!: string;
  @ApiProperty({ type: String, nullable: true, description: 'What is around it' })
  detail!: string | null;
  @ApiProperty({ enum: ['PLACE', 'STREET', 'AREA'] }) kind!: string;
}

export class MapSearchDto {
  @ApiProperty({ description: 'false: no search provider is on or it did not answer' })
  available!: boolean;
  @ApiProperty({ type: MapPlaceDto, isArray: true }) places!: MapPlaceDto[];
  @ApiProperty({ type: String, nullable: true, description: 'Must be shown with the places' })
  attribution!: string | null;
}

const placeDto = ({ point, ...place }: GeocodedPlace): MapPlaceDto => ({ ...point, ...place });

/**
 * Finding a place by name, and naming a point (ADR-0053). For signed-in people only: it is our
 * own server, not a public search service. The answer only moves the map; the point a person
 * confirms is what counts.
 */
@ApiTags('maps')
@ApiErrorResponses(400, 401)
@Controller('maps')
export class MapPlacesController {
  constructor(private readonly maps: MapProviderResolver) {}

  @Get('search')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Places by name, inside the area of the map used around the given point',
  })
  @ApiEnvelopedResponse(MapSearchDto)
  async search(@Query() query: MapSearchQueryDto): Promise<MapSearchDto> {
    const { lat, lng } = query;
    const near = lat !== undefined && lng !== undefined ? { lat, lng } : null;
    const context = near ? await this.maps.contextAt(near) : {};
    const tiles = await this.maps.tiles(context);
    return this.answer(
      await this.maps.geocode(
        query.q.trim(),
        {
          language: query.language ?? 'ar',
          limit: query.limit ?? 6,
          ...(near ? { near } : {}),
          ...(tiles.status === 'ok' ? { within: tiles.value.bounds } : {}),
        },
        context,
      ),
    );
  }

  @Get('reverse')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'What is at a point: at most one place' })
  @ApiEnvelopedResponse(MapSearchDto)
  async reverse(@Query() { lat, lng, language }: MapReverseQueryDto): Promise<MapSearchDto> {
    const point = { lat, lng };
    const context = await this.maps.contextAt(point);
    const found = await this.maps.reverseGeocode(point, language ?? 'ar', context);
    if (found.status !== 'ok') return this.answer(found);
    return this.answer({ ...found, value: found.value ? [found.value] : [] });
  }

  private answer(found: MapOutcome<readonly GeocodedPlace[]>): MapSearchDto {
    if (found.status !== 'ok') return { available: false, places: [], attribution: null };
    return {
      available: true,
      places: found.value.map(placeDto),
      attribution: found.credit.attribution,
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
