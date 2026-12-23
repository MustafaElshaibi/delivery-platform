import { Injectable } from '@nestjs/common';

export type MarketOfUser = (userId: string) => Promise<string | null>;

/**
 * Which market a user belongs to, for routing the messages identity sends them (ADR-0026). The
 * module that knows registers the answer, as customers does, so identity depends on no business
 * module. Without an answer the message is routed by the phone's country.
 */
@Injectable()
export class RecipientMarkets {
  private source?: MarketOfUser;

  register(source: MarketOfUser): void {
    this.source = source;
  }

  async of(userId: string): Promise<string | undefined> {
    return (await this.source?.(userId)) ?? undefined;
  }
}
