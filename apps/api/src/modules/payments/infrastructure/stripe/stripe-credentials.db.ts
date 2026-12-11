import { decryptSecret } from '../../../../common/security/secret-box.js';
import type { PrismaService } from '../../../../platform/database/prisma.service.js';
import type { StripeCredentialSource } from './stripe-payment.adapter.js';

/**
 * Reads the SANDBOX Stripe credentials from the registry's encrypted config (ADR-0033). The
 * secret key never leaves this class except to the gateway factory; nothing here logs it.
 */
export class RegistryStripeCredentials implements StripeCredentialSource {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryptionKey: string | undefined,
  ) {}

  async secretKey(): Promise<string | null> {
    if (!this.encryptionKey) return null;
    const row = await this.prisma.paymentProviderConfig.findUnique({
      where: { providerKey_mode: { providerKey: 'stripe', mode: 'SANDBOX' } },
      select: { encryptedCredentials: true },
    });
    if (!row?.encryptedCredentials) return null;
    try {
      const parsed: unknown = JSON.parse(
        decryptSecret(this.encryptionKey, row.encryptedCredentials),
      );
      const key = (parsed as { secretKey?: unknown } | null)?.secretKey;
      return typeof key === 'string' ? key : null;
    } catch {
      return null;
    }
  }
}
