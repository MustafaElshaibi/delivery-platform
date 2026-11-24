import { Module } from '@nestjs/common';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { WorkerMessagingModule } from '../../platform/messaging/worker-messaging.module.js';
import { DevOtpSender, DisabledOtpSender, OTP_SENDER } from './infrastructure/otp-sender.js';
import { VerificationCodeSender } from './infrastructure/verification-code.sender.js';

/** Worker-side identity handlers: delivers verification codes through the configured provider. */
@Module({
  imports: [WorkerMessagingModule],
  providers: [
    DevOtpSender,
    DisabledOtpSender,
    {
      provide: OTP_SENDER,
      inject: [APP_ENV, DevOtpSender, DisabledOtpSender],
      useFactory: (env: AppEnv, dev: DevOtpSender, disabled: DisabledOtpSender) =>
        env.OTP_PROVIDER === 'dev' ? dev : disabled,
    },
    VerificationCodeSender,
  ],
})
export class IdentityWorkerModule {}
