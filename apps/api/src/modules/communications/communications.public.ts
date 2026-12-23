import type { SealedColumn } from '../../platform/key-rotation/sealed-column.js';
export { MessageRouter, type RoutedResult } from './application/message-router.js';
export { CommunicationsModule } from './communications.module.js';
export { EmailDeliveryRetry, TransactionalEmail } from './application/transactional-email.js';
export { TransactionalSms } from './application/transactional-sms.js';
export type { AccountNotice, EmailTemplate } from './domain/email-templates.js';

/** Encrypted values this module owns (key rotation). */
export const COMMUNICATIONS_SEALED_COLUMNS: readonly SealedColumn[] = [
  {
    table: 'message_providers',
    column: 'encrypted_credentials',
    purpose: 'communication-credentials',
  },
];
