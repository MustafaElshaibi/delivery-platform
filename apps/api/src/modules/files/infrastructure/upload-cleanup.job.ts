import {
  type BeforeApplicationShutdown,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { UploadCleanup } from '../application/upload-cleanup.js';

const INTERVAL_MS = 15 * 60_000;

/** Runs the upload cleanup in the worker every 15 minutes, never overlapping. */
@Injectable()
export class UploadCleanupJob implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly cleanup: UploadCleanup,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(UploadCleanupJob.name);
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = this.run().finally(() => {
        this.running = undefined;
      });
    }, INTERVAL_MS);
  }

  async run(): Promise<void> {
    try {
      const result = await this.cleanup.run();
      if (result.expired > 0 || result.deletedObjects > 0) {
        this.logger.info(result, 'Upload cleanup');
      }
    } catch (err) {
      this.logger.error({ err }, 'Upload cleanup failed');
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
