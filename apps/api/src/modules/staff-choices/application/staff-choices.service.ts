import { Injectable } from '@nestjs/common';
import { keysetScan, type ScanPage } from '../../../common/pagination/keyset-scan.js';
import { nameSpellings } from '../../../common/search/name-spellings.js';
import { CourierAssignmentQueries } from '../../delivery/delivery.public.js';
import { CityQueries, MarketQueries } from '../../geo/geo.public.js';
import { AccountDirectory } from '../../identity/identity.public.js';
import { LedgerParties, type MarketAccount } from '../../ledger/ledger.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import { OrderParties } from '../../ordering/ordering.public.js';

/** One thing staff can choose: its names, and one more fact to tell two of one name apart. */
export interface Choice {
  id: string;
  name: string;
  nameAr: string | null;
  detail: string | null;
  detailAr: string | null;
  /** The state of the thing in its own module, when it has one. */
  status: string | null;
  at: Date | null;
}

export interface ChoicePage {
  items: Choice[];
  nextCursor: string | null;
}

export interface ChoiceQuery {
  q?: string;
  cursor?: string;
  marketId?: string;
  /** Only this one. */
  id?: string;
}

export const CHOICES_PAGE = 50;
/** With more parties than this, the names are walked instead of the parties. */
const FEW_PARTIES = 5_000;

type PartyType = 'MERCHANT' | 'COURIER' | 'CUSTOMER' | 'EMPLOYEE';

const onlyThis = (id: string | undefined) => (id ? [id] : undefined);

const choice = (c: Pick<Choice, 'id' | 'name'> & Partial<Choice>): Choice => ({
  nameAr: null,
  detail: null,
  detailAr: null,
  status: null,
  at: null,
  ...c,
});

/**
 * What can be chosen, for the pickers of the staff console (T-WEB-019): every list opens without
 * a search, goes on to its end page by page, and names what it lists. Owns no table.
 */
@Injectable()
export class StaffChoices {
  constructor(
    private readonly merchants: MerchantQueries,
    private readonly accounts: AccountDirectory,
    private readonly couriers: CourierAssignmentQueries,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
    private readonly ledger: LedgerParties,
    private readonly orders: OrderParties,
  ) {}

  async merchantPage(query: ChoiceQuery): Promise<ChoicePage> {
    const rows = await this.merchants.merchantChoices(
      { ...query, after: query.cursor, only: onlyThis(query.id) },
      CHOICES_PAGE + 1,
    );
    return page(rows, await this.merchantItems(rows));
  }

  /** A platform has few cities, so they come in one page. */
  async cityPage({ q, marketId, id }: Omit<ChoiceQuery, 'cursor'>): Promise<ChoicePage> {
    const wanted = nameSpellings(q?.trim().toLowerCase() ?? '');
    const rows = (await this.cities.list()).filter(
      (c) =>
        (!marketId || c.marketId === marketId) &&
        (!id || c.id === id) &&
        wanted.some((w) => c.nameEn.toLowerCase().includes(w) || c.nameAr.includes(w)),
    );
    const items = rows
      .map((c) => choice({ id: c.id, name: c.nameEn, nameAr: c.nameAr }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { items, nextCursor: null };
  }

  async storePage(query: ChoiceQuery & { merchantId?: string }): Promise<ChoicePage> {
    const rows = await this.merchants.storeChoices(
      { ...query, after: query.cursor, only: onlyThis(query.id) },
      CHOICES_PAGE + 1,
    );
    return page(
      rows,
      rows.map((s) =>
        choice({
          id: s.id,
          name: s.name,
          nameAr: s.nameAr,
          detail: s.merchant.name,
          detailAr: s.merchant.nameAr,
          status: s.status,
        }),
      ),
    );
  }

  /** Couriers by name, with their city. No contact details. */
  async courierPage(query: ChoiceQuery): Promise<ChoicePage> {
    this.accounts.assertSearch(query.q);
    const found = await keysetScan({
      after: query.cursor,
      limit: CHOICES_PAGE,
      next: (after, take) =>
        this.accounts.choices(
          { role: 'COURIER', q: query.q, only: onlyThis(query.id) },
          after,
          take,
        ),
      keep: async (ids) => {
        const known = await this.couriers.profiles(ids);
        return new Set(
          ids.filter((id) => {
            const profile = known.get(id);
            return profile && (!query.marketId || profile.marketId === query.marketId);
          }),
        );
      },
    });
    return { items: await this.courierItems(found.ids), nextCursor: found.nextCursor };
  }

  /** Accounts by name, contact details masked (D-023). */
  async accountPage(query: ChoiceQuery & { role?: 'CUSTOMER' | 'STAFF' }): Promise<ChoicePage> {
    this.accounts.assertSearch(query.q);
    const ids = await this.accounts.choices(
      { role: query.role, q: query.q, matchEmail: true, only: onlyThis(query.id) },
      query.cursor,
      CHOICES_PAGE + 1,
    );
    const rows = ids.map((id) => ({ id }));
    return page(rows, await this.accountItems(ids));
  }

  ledgerAccounts(marketId: string): Promise<MarketAccount[]> {
    return this.ledger.accountsOf(marketId);
  }

  /** The parties with an account in this market's ledger, by name. */
  async ledgerPartyPage(
    query: ChoiceQuery & { marketId: string; ownerType: PartyType; code?: string },
  ): Promise<ChoicePage> {
    if (query.ownerType !== 'MERCHANT') this.accounts.assertSearch(query.q);
    const where = { marketId: query.marketId, ownerType: query.ownerType, code: query.code };
    const only = onlyThis(query.id) ?? (await this.ledger.few(where, FEW_PARTIES)) ?? undefined;
    const found: ScanPage = await keysetScan({
      after: query.cursor,
      limit: CHOICES_PAGE,
      next: async (after, take) => {
        if (query.ownerType !== 'MERCHANT') {
          // An employee debt is a platform staff member's (D-173b).
          const role = query.ownerType === 'EMPLOYEE' ? 'STAFF' : query.ownerType;
          return this.accounts.choices(
            { role: only ? undefined : role, q: query.q, only },
            after,
            take,
          );
        }
        const rows = await this.merchants.merchantChoices({ q: query.q, after, only }, take);
        return rows.map((r) => r.id);
      },
      keep: async (ids) => (only ? new Set(ids) : this.ledger.among(where, ids)),
    });
    return {
      items: await this.partyItems(query.ownerType, found.ids),
      nextCursor: found.nextCursor,
    };
  }

  /** What was delivered, newest first: the order's number, the store and the courier. */
  async deliveryPage(query: ChoiceQuery & { courierId?: string }): Promise<ChoicePage> {
    const rows = await this.couriers.carried(
      { courierId: query.courierId, marketId: query.marketId, after: query.cursor, id: query.id },
      CHOICES_PAGE + 1,
    );
    const [numbers, stores, names] = await Promise.all([
      this.orders.numbers(rows.map((r) => r.orderId)),
      this.merchants.storeSummaries(rows.map((r) => r.storeId)),
      this.accounts.displayNames(rows.flatMap((r) => r.courierId ?? [])),
    ]);
    return page(
      rows,
      rows.map((r) => {
        const store = stores.get(r.storeId);
        const courier = names.get(r.courierId ?? '');
        const beside = (name?: string | null) =>
          [name, courier].filter(Boolean).join(' · ') || null;
        return choice({
          id: r.id,
          name: numbers.get(r.orderId) ?? r.id,
          detail: beside(store?.name),
          detailAr: beside(store?.nameAr ?? store?.name),
          status: r.status,
          at: r.createdAt,
        });
      }),
    );
  }

  private async partyItems(type: PartyType, ids: string[]): Promise<Choice[]> {
    if (type === 'COURIER') return this.courierItems(ids);
    if (type === 'CUSTOMER' || type === 'EMPLOYEE') return this.accountItems(ids);
    const rows = await this.merchants.merchantChoices({ only: ids }, ids.length || 1);
    return this.merchantItems(rows);
  }

  private async merchantItems(
    rows: { id: string; name: string; nameAr: string | null; status: string; marketId: string }[],
  ): Promise<Choice[]> {
    const markets = await this.markets.names(rows.map((r) => r.marketId));
    return rows.map((m) =>
      choice({
        id: m.id,
        name: m.name,
        nameAr: m.nameAr,
        detail: markets.get(m.marketId) ?? null,
        status: m.status,
      }),
    );
  }

  private async courierItems(ids: string[]): Promise<Choice[]> {
    const [names, profiles] = await Promise.all([
      this.accounts.displayNames(ids),
      this.couriers.profiles(ids),
    ]);
    return ids.map((id) => {
      const profile = profiles.get(id);
      return choice({
        id,
        name: names.get(id) ?? '',
        detail: profile?.city.nameEn ?? null,
        detailAr: profile?.city.nameAr ?? null,
        status: profile?.status ?? null,
      });
    });
  }

  private async accountItems(ids: string[]): Promise<Choice[]> {
    const found = await this.accounts.summaries(ids);
    return ids.flatMap((id) => {
      const a = found.get(id);
      if (!a) return [];
      return [
        choice({
          id,
          name: a.displayName,
          detail: a.phoneMasked ?? a.emailMasked,
          status: a.suspended ? 'SUSPENDED' : null,
        }),
      ];
    });
  }
}

/** One row more than a page was asked for: it says whether there is a next page. */
function page(rows: readonly { id: string }[], items: Choice[]): ChoicePage {
  const more = rows.length > CHOICES_PAGE;
  return {
    items: items.slice(0, CHOICES_PAGE),
    nextCursor: more ? rows[CHOICES_PAGE - 1]!.id : null,
  };
}
