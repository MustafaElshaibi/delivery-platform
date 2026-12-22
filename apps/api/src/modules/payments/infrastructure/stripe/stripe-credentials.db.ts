import { decryptSecret, type KeyRing } from '../../../../common/security/secret-box.js';
import type { PrismaService } from '../../../../platform/database/prisma.service.js';
import { reportUnreadableSecret } from '../../../../platform/observability/secret-metrics.js';
import type { StripeCredentialSource } from './stripe-payment.adapter.js';

/**
 * Reads the SANDBOX Stripe credentials from the registry's encrypted config (ADR-0033). The
 * secrets never leave this class except to the gateway factory and the signature check; nothing here logs it.
 */
export class RegistryStripeCredentials implements StripeCredentialSource {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ring: KeyRing | undefined,
    private readonly logger: { warn: (fields: object, message: string) => void },
  ) {}

  async secretKey(): Promise<string | null> {
    return this.field('secretKey');
  }

  /** The endpoint's `whsec_…` secret, stored in the same write-only sealed credentials. */
  async webhookSigningSecret(): Promise<string | null> {
    return this.field('webhookSigningSecret');
  }

  private async field(name: 'secretKey' | 'webhookSigningSecret'): Promise<string | null> {
    const row = await this.prisma.paymentProviderConfig.findUnique({
      where: { providerKey_mode: { providerKey: 'stripe', mode: 'SANDBOX' } },
      select: { id: true, encryptedCredentials: true },
    });
    if (!row?.encryptedCredentials) return null;
    const unreadable = (error?: unknown) => {
      const location = { rowId: row.id, provider: 'stripe' };
      reportUnreadableSecret(this.logger, 'communication-credentials', location, error);
      return null;
    };
    if (!this.ring) return unreadable();
    try {
      const parsed: unknown = JSON.parse(decryptSecret(this.ring, row.encryptedCredentials));
      const value = (parsed as Record<string, unknown> | null)?.[name];
      return typeof value === 'string' && value ? value : null;
    } catch (error) {
      return unreadable(error);
    }
  }
}
