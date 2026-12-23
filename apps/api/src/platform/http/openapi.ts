import { applyDecorators, type INestApplication, type Type } from '@nestjs/common';
import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  ApiResponse,
  DocumentBuilder,
  getSchemaPath,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';
import { PUBLIC_OPENAPI_EXTENSION } from './public.decorator.js';

export class ResponseMetaDto {
  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  requestId!: string | null;
}

export class PagedResponseMetaDto extends ResponseMetaDto {
  @ApiProperty({
    type: String,
    nullable: true,
    format: 'uuid',
    description: 'Pass as `cursor` to read the next page; null when there is none',
  })
  nextCursor!: string | null;
}

export class OpaquePagedResponseMetaDto extends ResponseMetaDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Pass as `cursor` to read the next page; null when there is none, absent on an unpaged answer',
  })
  nextCursor?: string | null;
}

export class ErrorDetailDto {
  @ApiPropertyOptional({ example: 'items[0].quantity' })
  field?: string;

  @ApiProperty({ example: 'quantity must not be less than 1' })
  issue!: string;
}

export class ErrorBodyDto {
  @ApiProperty({ example: 'VALIDATION_FAILED', description: 'Stable machine-readable code' })
  code!: string;

  @ApiProperty({ example: 'Request validation failed.' })
  message!: string;

  @ApiProperty({ type: [ErrorDetailDto] })
  details!: ErrorDetailDto[];
}

export class ErrorEnvelopeDto {
  @ApiProperty({ enum: [false] })
  success!: false;

  @ApiProperty({ type: ErrorBodyDto })
  error!: ErrorBodyDto;

  @ApiProperty({ type: ResponseMetaDto })
  meta!: ResponseMetaDto;
}

/**
 * Documents a success response wrapped in the standard envelope so generated clients
 * (TypeScript and Dart) see the real wire shape `{ success, data, meta }`.
 */
export function ApiEnvelopedResponse<T extends Type<unknown>>(
  model: T,
  options: {
    status?: number;
    description?: string;
    isArray?: boolean;
    nullable?: boolean;
    /** The handler returns `Paged`: `meta` carries `nextCursor` (`opaque`: not a row id). */
    paged?: boolean | 'opaque';
  } = {},
) {
  const meta =
    options.paged === 'opaque'
      ? OpaquePagedResponseMetaDto
      : options.paged
        ? PagedResponseMetaDto
        : ResponseMetaDto;
  const data = options.isArray
    ? { type: 'array', items: { $ref: getSchemaPath(model) } }
    : options.nullable
      ? { type: 'object', nullable: true, allOf: [{ $ref: getSchemaPath(model) }] }
      : { $ref: getSchemaPath(model) };
  return applyDecorators(
    ApiExtraModels(model, meta),
    ApiResponse({
      status: options.status ?? 200,
      description: options.description ?? 'Success',
      schema: {
        type: 'object',
        required: ['success', 'data', 'meta'],
        properties: {
          success: { type: 'boolean', enum: [true] },
          data,
          meta: { $ref: getSchemaPath(meta) },
        },
      },
    }),
  );
}

/** Documents error responses using the standard error envelope. */
export function ApiErrorResponses(...statuses: number[]) {
  return applyDecorators(
    ApiExtraModels(ErrorEnvelopeDto),
    ...statuses.map((status) =>
      ApiResponse({ status, description: 'Error', type: ErrorEnvelopeDto }),
    ),
  );
}

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Delivery Platform API')
    .setDescription(
      'REST API for the multi-service delivery platform. All responses use the standard ' +
        'success/error envelope. See docs/api-contracts.md.',
    )
    .setVersion('v1')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'bearer')
    // Authenticated by default; @Public() routes override with an empty requirement.
    .addSecurityRequirements('bearer')
    .build();
  const document = SwaggerModule.createDocument(app, config, {
    extraModels: [ErrorEnvelopeDto, ResponseMetaDto],
    operationIdFactory: (controllerKey, methodKey) =>
      `${controllerKey.replace(/Controller$/, '')}_${methodKey}`,
  });
  // @Public() operations: explicit "no authentication" instead of the root bearer requirement.
  for (const pathItem of Object.values(document.paths)) {
    for (const operation of Object.values(pathItem) as Array<Record<string, unknown>>) {
      if (operation && typeof operation === 'object' && operation[PUBLIC_OPENAPI_EXTENSION]) {
        operation['security'] = [];
        delete operation[PUBLIC_OPENAPI_EXTENSION];
      }
    }
  }
  allowNullInNullableEnums(document);
  return document;
}

/**
 * In OpenAPI 3.0 `nullable: true` does not widen an `enum`: a value must still be one of the
 * listed values, so `{ enum: ['A','B'], nullable: true }` forbids null. Nest writes nullable
 * enums that way, and the API does return null for them (for example `flag` on an accepted
 * courier position), so strict clients refused valid responses. Every nullable enum in the
 * document gets `null` in its value list.
 */
export function allowNullInNullableEnums(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) allowNullInNullableEnums(item);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const schema = node as Record<string, unknown>;
  if (
    schema['nullable'] === true &&
    Array.isArray(schema['enum']) &&
    !schema['enum'].includes(null)
  ) {
    schema['enum'] = [...(schema['enum'] as unknown[]), null];
  }
  for (const value of Object.values(schema)) allowNullInNullableEnums(value);
}
