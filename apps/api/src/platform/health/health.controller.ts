import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../database/prisma.service.js';
import { ApiError } from '../http/api-error.js';
import { ErrorCode } from '../http/error-codes.js';
import { ApiEnvelopedResponse, ApiErrorResponses } from '../http/openapi.js';
import { Public } from '../http/public.decorator.js';
import { SkipRateLimit } from '../rate-limit/rate-limit.js';
import { RedisService } from '../redis/redis.service.js';

type DependencyState = 'up' | 'down';

export class LivenessDto {
  @ApiProperty({ enum: ['ok'] })
  status!: 'ok';
}

export class ReadinessChecksDto {
  @ApiProperty({ enum: ['up', 'down'] })
  database!: DependencyState;

  @ApiProperty({ enum: ['up', 'down'] })
  redis!: DependencyState;
}

export class ReadinessDto {
  @ApiProperty({ enum: ['ok'] })
  status!: 'ok';

  @ApiProperty({ type: ReadinessChecksDto })
  checks!: ReadinessChecksDto;
}

const CHECK_TIMEOUT_MS = 2000;

async function probe(check: () => Promise<unknown>): Promise<DependencyState> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS);
  });
  try {
    await Promise.race([check(), timeout]);
    return 'up';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}

/** Liveness and readiness probes for the reverse proxy / orchestrator (plan §22.5). */
@ApiTags('health')
@Public()
@SkipRateLimit()
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Get('live')
  @ApiOperation({ summary: 'Process liveness (no dependency checks)' })
  @ApiEnvelopedResponse(LivenessDto)
  live(): LivenessDto {
    return { status: 'ok' };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Readiness: PostgreSQL and Redis reachable' })
  @ApiEnvelopedResponse(ReadinessDto)
  @ApiErrorResponses(503)
  async ready(): Promise<ReadinessDto> {
    const [database, redis] = await Promise.all([
      probe(() => this.prisma.$queryRaw`SELECT 1`),
      probe(() => this.redis.ping()),
    ]);
    if (database === 'down' || redis === 'down') {
      throw new ApiError(
        503,
        ErrorCode.SERVICE_UNAVAILABLE,
        'A required dependency is unavailable.',
        [
          { field: 'database', issue: database },
          { field: 'redis', issue: redis },
        ],
      );
    }
    return { status: 'ok', checks: { database, redis } };
  }
}
