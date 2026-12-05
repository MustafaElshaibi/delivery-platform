import { randomBytes } from 'node:crypto';
import { AccessTokenService } from '../modules/identity/infrastructure/access-token.service.js';

/**
 * Prints fresh secrets for ONE environment, to be stored in that environment's secret store
 * (never committed). Run: pnpm --filter @dp/api secrets:generate
 * Key rotation: see docs/identity-and-access.md "Signing-key rotation".
 */
async function main(): Promise<void> {
  const pem = await AccessTokenService.generatePrivateKeyPem();
  const date = new Date().toISOString().slice(0, 10);
  const lines = [
    `JWT_KEY_ID=ed25519-${date}-${randomBytes(3).toString('hex')}`,
    `JWT_PRIVATE_KEY=${Buffer.from(pem).toString('base64')}`,
    `OTP_HMAC_SECRET=${randomBytes(48).toString('base64url')}`,
    `MFA_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`,
    `COMMUNICATION_CREDENTIALS_KEY=${randomBytes(32).toString('base64')}`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
