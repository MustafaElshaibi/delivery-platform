import { Injectable } from '@nestjs/common';
import { AccountDirectory } from '../../identity/identity.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';

export type NamedPartyType = 'MERCHANT' | 'COURIER' | 'EMPLOYEE';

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

  /**
   * Names for the given parties, keyed `TYPE:id`. With `language` ar, a merchant's Arabic name
   * where it has one.
   */
  async lookup(
    parties: readonly { partyType: string | null; partyId: string | null }[],
    language: 'ar' | 'en' = 'en',
  ): Promise<Map<string, string>> {
    const ids = (type: NamedPartyType) => [
      ...new Set(parties.flatMap((p) => (p.partyType === type && p.partyId ? [p.partyId] : []))),
    ];
    const merchantIds = ids('MERCHANT');
    const courierIds = ids('COURIER');
    const employeeIds = ids('EMPLOYEE');
    const accountIds = [...courierIds, ...employeeIds];
    const [merchants, accounts] = await Promise.all([
      merchantIds.length > 0
        ? this.merchantNames(merchantIds, language)
        : new Map<string, string>(),
      accountIds.length > 0 ? this.accounts.displayNames(accountIds) : new Map<string, string>(),
    ]);
    const names = new Map<string, string>();
    for (const [id, name] of merchants) names.set(`MERCHANT:${id}`, name);
    for (const id of courierIds) {
      const name = accounts.get(id);
      if (name) names.set(`COURIER:${id}`, name);
    }
    for (const id of employeeIds) {
      const name = accounts.get(id);
      if (name) names.set(`EMPLOYEE:${id}`, name);
    }
    return names;
  }

  private async merchantNames(ids: string[], language: 'ar' | 'en') {
    if (language === 'en') return this.merchants.merchantNames(ids);
    const both = await this.merchants.merchantBothNames(ids);
    return new Map([...both].map(([id, m]) => [id, m.nameAr ?? m.name]));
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
