import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map, type Observable } from 'rxjs';
import type { ErrorDetail } from '../../common/errors/domain-error.js';
import { Paged } from './paging.js';
import { getRequestId } from './request-id.js';

export interface ResponseMeta {
  requestId: string | null;
  /** Only on a paged list (`Paged`). */
  nextCursor?: string | null;
}

export interface SuccessEnvelope<T> {
  success: true;
  data: T;
  meta: ResponseMeta;
}

export interface ErrorEnvelope {
  success: false;
  error: { code: string; message: string; details: ErrorDetail[] };
  meta: ResponseMeta;
}

const RAW_RESPONSE = 'dp:raw-response';

/**
 * Opts a handler out of the success envelope (e.g. provider webhooks that must answer in the
 * provider's expected format). Errors are still enveloped.
 */
export const RawResponse = () => SetMetadata(RAW_RESPONSE, true);

/** Wraps successful HTTP results as `{ success: true, data, meta }` (plan §11.2). */
@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    const raw = this.reflector.getAllAndOverride<boolean>(RAW_RESPONSE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (raw) {
      return next.handle();
    }
    const req = context.switchToHttp().getRequest<unknown>();
    return next.handle().pipe(
      map((data: unknown): SuccessEnvelope<unknown> => {
        const requestId = getRequestId(req) ?? null;
        return data instanceof Paged
          ? { success: true, data: data.items, meta: { requestId, nextCursor: data.nextCursor } }
          : { success: true, data: data ?? null, meta: { requestId } };
      }),
    );
  }
}
