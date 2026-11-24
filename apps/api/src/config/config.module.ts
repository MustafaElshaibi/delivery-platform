import { Global, Module } from '@nestjs/common';
import { parseEnv } from './env.js';

/** Injection token for the validated environment ({@link AppEnv}). */
export const APP_ENV = Symbol('APP_ENV');

@Global()
@Module({
  providers: [{ provide: APP_ENV, useFactory: () => parseEnv(process.env) }],
  exports: [APP_ENV],
})
export class ConfigModule {}
