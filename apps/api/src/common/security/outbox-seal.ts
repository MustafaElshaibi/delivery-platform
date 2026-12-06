import { hkdfSync } from 'node:crypto';
import { decryptSecret, encryptSecret } from './secret-box.js';

/**
 * Encrypts a value that must cross the outbox and the job queue (an invitation token, a former
 * email address), so neither holds it in clear text. The key is derived from the server secret for
 * this purpose only.
 */
const key = (serverSecret: string): string =>
  Buffer.from(hkdfSync('sha256', serverSecret, '', 'dp:outbox-seal:v1', 32)).toString('base64');

export const sealForOutbox = (serverSecret: string, value: string): string =>
  encryptSecret(key(serverSecret), value);

export const openFromOutbox = (serverSecret: string, sealed: string): string =>
  decryptSecret(key(serverSecret), sealed);
