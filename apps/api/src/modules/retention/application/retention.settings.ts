import type { Provider } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { purgeAllowed } from '../domain/retention-gate.js';

export const RETENTION_SETTINGS = Symbol('RETENTION_SETTINGS');

export interface RetentionSettings {
  purgeAllowed: boolean;
  batchSize: number;
}

export const retentionSettingsProvider: Provider = {
  provide: RETENTION_SETTINGS,
  inject: [APP_ENV],
  useFactory: (env: AppEnv): RetentionSettings => ({
    purgeAllowed: purgeAllowed(env.NODE_ENV, env.RETENTION_PRODUCTION_PURGE_APPROVED),
    batchSize: env.RETENTION_BATCH_SIZE,
  }),
};
