import { Injectable, type OnApplicationShutdown } from '@nestjs/common';

let flush: (() => Promise<void>) | undefined;

export function onTelemetryShutdown(handler: () => Promise<void>): void {
  flush = handler;
}

/** Flushes buffered spans and metrics on graceful shutdown; does nothing when telemetry is off. */
@Injectable()
export class TelemetryLifecycle implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await flush?.();
  }
}
