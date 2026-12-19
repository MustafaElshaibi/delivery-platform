import { Injectable } from '@nestjs/common';
import { AccountDirectory } from '../../identity/identity.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';

export type NamedPartyType = 'MERCHANT' | 'COURIER';

/**
 * Display names of settlement parties for the staff finance screens. Names come from the owning
 * modules' public contracts only (merchants, identity), one batched lookup per party type per
 * page. A party that cannot be found has no name (null); nothing but the name is ever returned
 * (no phone, e-mail, address or account details).
 *
 * The COURIER lookup trusts the party type it is given: it reads the account's display name by
 * id. Settlement validates courier parties through `CourierDirectory` when they are created, so a
 * COURIER party id is a courier account; an id that is not found simply has no name.
 */
@Injectable()
export class PartyNames {
  constructor(
    private readonly merchants: MerchantQueries,
    private readonly accounts: AccountDirectory,
  ) {}

  /** Names for the given parties, keyed `TYPE:id`. */
  async lookup(
    parties: readonly { partyType: string | null; partyId: string | null }[],
  ): Promise<Map<string, string>> {
    const ids = (type: NamedPartyType) => [
      ...new Set(parties.flatMap((p) => (p.partyType === type && p.partyId ? [p.partyId] : []))),
    ];
    const merchantIds = ids('MERCHANT');
    const courierIds = ids('COURIER');
    const [merchants, couriers] = await Promise.all([
      merchantIds.length > 0
        ? this.merchants.merchantNames(merchantIds)
        : new Map<string, string>(),
      courierIds.length > 0 ? this.accounts.displayNames(courierIds) : new Map<string, string>(),
    ]);
    const names = new Map<string, string>();
    for (const [id, name] of merchants) names.set(`MERCHANT:${id}`, name);
    for (const [id, name] of couriers) names.set(`COURIER:${id}`, name);
    return names;
  }

  /** `partyName` for one row of a page, or null when unknown. */
  static nameOf(
    names: ReadonlyMap<string, string>,
    party: { partyType: string | null; partyId: string | null },
  ): string | null {
    return party.partyType && party.partyId
      ? (names.get(`${party.partyType}:${party.partyId}`) ?? null)
      : null;
  }
}
