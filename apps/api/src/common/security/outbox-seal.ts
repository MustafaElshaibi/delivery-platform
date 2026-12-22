import { hkdfSync } from 'node:crypto';
import { decryptSecret, encryptSecret, type KeyRing } from './secret-box.js';

/**
 * Encrypts a value that must cross the outbox and the job queue (an invitation token, a former
 * email address), so neither holds it in clear text. The key is derived from the server secret for
 * this purpose only. Previous server secrets only open values sealed before a rotation.
 */
const derive = (serverSecret: string): string =>
  Buffer.from(hkdfSync('sha256', serverSecret, '', 'dp:outbox-seal:v1', 32)).toString('base64');

const ring = (serverSecret: string, previousSecrets: readonly string[]): KeyRing => ({
  purpose: 'outbox-seal',
  current: derive(serverSecret),
  previous: previousSecrets.map(derive),
});

export const sealForOutbox = (serverSecret: string, value: string): string =>
  encryptSecret(ring(serverSecret, []), value);

export const openFromOutbox = (
  serverSecret: string,
  sealed: string,
  previousSecrets: readonly string[] = [],
): string => decryptSecret(ring(serverSecret, previousSecrets), sealed);
