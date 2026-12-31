import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { askForOrders, askForPeople, type Option, toOption } from '../lib/choices';
import type { Result } from '../server/call';
import {
  accountChoices,
  type Choice,
  cityChoices,
  courierChoices,
  deliveryChoices,
  ledgerAccountChoices,
  ledgerPartyChoices,
  merchantChoices,
  storeChoices,
} from '../server/choices.functions';
import { listOrders } from '../server/orders.functions';
import { policySubjects } from '../server/policies.functions';
import { ChoiceField, type ChoiceSource } from './choice-field';

/** The pickers of the console by what they choose (T-WEB-019). */
type FieldProps = Omit<Parameters<typeof ChoiceField>[0], 'source' | 'label'> & { label?: string };

type Ask = { q?: string; cursor?: string; id?: string };
type ServerPage = { items: Choice[]; nextCursor: string | null };

/** Turns the server's rows into lines of the picker, in the language of the page. */
function useLines() {
  const t = useT();
  const ar = useLocale() === 'ar';
  const words = {
    ar,
    unnamed: t.couriers.unnamed,
    status: (status: string) => t.choices.status[status] ?? null,
  };
  return async (page: Promise<Result<ServerPage>>) => {
    const result = await page;
    if (!result.ok) return result;
    const items = result.value.items.map((row) => toOption(row, words));
    return { ok: true as const, value: { items, nextCursor: result.value.nextCursor } };
  };
}

export function MerchantField({ marketId, ...props }: FieldProps & { marketId?: string }) {
  const t = useT().choices;
  const fetchFn = useServerFn(merchantChoices);
  const lines = useLines();
  const source: ChoiceSource = {
    key: ['merchants', marketId ?? '', useLocale()],
    load: (ask: Ask) => lines(fetchFn({ data: { ...ask, ...(marketId ? { marketId } : {}) } })),
  };
  return <ChoiceField label={t.merchant} {...props} source={source} />;
}

export function CityField({ marketId, ...props }: FieldProps & { marketId?: string }) {
  const t = useT().choices;
  const fetchFn = useServerFn(cityChoices);
  const lines = useLines();
  const source: ChoiceSource = {
    key: ['cities', marketId ?? '', useLocale()],
    load: ({ q, id }) =>
      lines(
        fetchFn({
          data: { ...(q ? { q } : {}), ...(id ? { id } : {}), ...(marketId ? { marketId } : {}) },
        }),
      ),
  };
  return <ChoiceField label={t.city} {...props} source={source} />;
}

export function StoreField({
  marketId,
  merchantId,
  ...props
}: FieldProps & { marketId?: string; merchantId?: string }) {
  const t = useT().choices;
  const fetchFn = useServerFn(storeChoices);
  const lines = useLines();
  const source: ChoiceSource = {
    key: ['stores', marketId ?? '', merchantId ?? '', useLocale()],
    load: (ask: Ask) =>
      lines(
        fetchFn({
          data: {
            ...ask,
            ...(marketId ? { marketId } : {}),
            ...(merchantId ? { merchantId } : {}),
          },
        }),
      ),
  };
  return <ChoiceField label={t.store} {...props} source={source} />;
}

export function CourierField({ marketId, ...props }: FieldProps & { marketId?: string }) {
  const t = useT().choices;
  const fetchFn = useServerFn(courierChoices);
  const lines = useLines();
  const source: ChoiceSource = {
    key: ['couriers', marketId ?? '', useLocale()],
    asks: askForPeople,
    load: (ask: Ask) => lines(fetchFn({ data: { ...ask, ...(marketId ? { marketId } : {}) } })),
  };
  return <ChoiceField label={t.courier} {...props} source={source} />;
}

/** An account by name; `role` keeps to customers or to staff. */
export function AccountField({ role, ...props }: FieldProps & { role?: 'CUSTOMER' | 'STAFF' }) {
  const t = useT().choices;
  const fetchFn = useServerFn(accountChoices);
  const lines = useLines();
  const source: ChoiceSource = {
    key: ['accounts', role ?? '', useLocale()],
    asks: askForPeople,
    load: (ask: Ask) => lines(fetchFn({ data: { ...ask, ...(role ? { role } : {}) } })),
  };
  const label = role === 'CUSTOMER' ? t.customer : role === 'STAFF' ? t.staff : t.account;
  return <ChoiceField label={label} {...props} source={source} />;
}

/** The name behind an account's id; the id itself while it is not known. */
export function AccountName({ id }: { id: string }) {
  const fetchFn = useServerFn(accountChoices);
  const lines = useLines();
  const named = useQuery({
    queryKey: ['account-name', id, useLocale()],
    queryFn: () => lines(fetchFn({ data: { id } })),
    staleTime: 60_000,
  });
  return <bdi>{(named.data?.ok && named.data.value.items[0]?.name) || id}</bdi>;
}

/** The deliveries of a courier, newest first. They are listed, not searched. */
export function DeliveryField({
  courierId,
  marketId,
  ...props
}: FieldProps & { courierId?: string; marketId?: string }) {
  const t = useT();
  const locale = useLocale();
  const ar = locale === 'ar';
  const fetchFn = useServerFn(deliveryChoices);
  const when = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const source: ChoiceSource = {
    key: ['deliveries', courierId ?? '', marketId ?? '', locale],
    load: async ({ cursor, id }) => {
      const page = await fetchFn({
        data: {
          ...(cursor ? { cursor } : {}),
          ...(id ? { id } : {}),
          ...(courierId ? { courierId } : {}),
          ...(marketId ? { marketId } : {}),
        },
      });
      if (!page.ok) return page;
      const items = page.value.items.map((d): Option => ({
        id: d.id,
        name: `#${d.name}`,
        detail: [
          ar ? (d.detailAr ?? d.detail) : d.detail,
          d.at ? when.format(new Date(d.at)) : null,
          d.status ? (t.orders.deliveryStatus[d.status] ?? null) : null,
        ]
          .filter(Boolean)
          .join(' · '),
      }));
      return { ok: true, value: { items, nextCursor: page.value.nextCursor } };
    },
  };
  return <ChoiceField label={t.choices.delivery} {...props} source={source} />;
}

/** Merchants, then couriers: whoever a market settles with. `only` keeps to one of the two. */
export function PartyField({
  marketId,
  only,
  ...props
}: FieldProps & { marketId?: string; only?: 'MERCHANT' | 'COURIER' }) {
  const t = useT().choices;
  const merchantsFn = useServerFn(merchantChoices);
  const couriersFn = useServerFn(courierChoices);
  const lines = useLines();
  const market = marketId ? { marketId } : {};
  const COURIERS = 'couriers:';
  const source: ChoiceSource = {
    key: ['parties', marketId ?? '', only ?? '', useLocale()],
    load: async ({ q, cursor, id }) => {
      const merchants = (ask: Ask) => lines(merchantsFn({ data: { ...ask, ...market } }));
      const couriers = async (ask: Ask) => {
        const page = await lines(couriersFn({ data: { ...ask, ...market } }));
        if (!page.ok) return page;
        const items = page.value.items.map((o) => ({
          ...o,
          detail: [t.courier, o.detail].filter(Boolean).join(' · '),
        }));
        const next = page.value.nextCursor;
        return { ok: true as const, value: { items, nextCursor: next && COURIERS + next } };
      };
      if (id) {
        const page = only === 'COURIER' ? null : await merchants({ id });
        if (page && (!page.ok || page.value.items.length > 0 || only)) return page;
        return couriers({ id });
      }
      const search = q ? { q } : {};
      if (only === 'COURIER' || cursor?.startsWith(COURIERS)) {
        const from = cursor?.slice(COURIERS.length);
        return couriers({ ...search, ...(from ? { cursor: from } : {}) });
      }
      const page = await merchants({ ...search, ...(cursor ? { cursor } : {}) });
      if (!page.ok || page.value.nextCursor || only || (q && !askForPeople(q))) return page;
      return { ok: true, value: { ...page.value, nextCursor: COURIERS } };
    },
  };
  const label = only === 'MERCHANT' ? t.merchant : only === 'COURIER' ? t.courier : t.party;
  return <ChoiceField label={label} {...props} source={source} />;
}

/** An order by its number, newest first. A number or a phone typed whole is asked of the server. */
export function OrderField(props: FieldProps) {
  const t = useT();
  const locale = useLocale();
  const fetchFn = useServerFn(listOrders);
  const when = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const source: ChoiceSource = {
    key: ['orders', locale],
    asks: askForOrders,
    load: async ({ q, cursor, id }) => {
      // An order is asked for by the end of its id, so the answer may hold a neighbour.
      const wanted = id ? id.slice(-12) : q;
      const page = await fetchFn({
        data: { ...(wanted ? { q: wanted } : {}), ...(cursor ? { cursor } : {}) },
      });
      if (!page.ok) return page;
      const rows = page.value.items.filter((o) => !id || o.id === id);
      const items = rows.map((o): Option => ({
        id: o.id,
        name: `#${o.orderNumber}`,
        detail: [
          o.storeName,
          o.placedAt ? when.format(new Date(o.placedAt)) : null,
          t.orders.status[o.status] ?? o.status,
        ]
          .filter(Boolean)
          .join(' · '),
      }));
      return { ok: true, value: { items, nextCursor: page.value.nextCursor } };
    },
  };
  return <ChoiceField label={t.choices.order} {...props} source={source} />;
}

export type PartyType = 'MERCHANT' | 'COURIER' | 'CUSTOMER' | 'EMPLOYEE';

/** The accounts a market's ledger has. */
export function useLedgerAccounts(marketId: string | undefined) {
  const fetchFn = useServerFn(ledgerAccountChoices);
  const query = useQuery({
    queryKey: ['ledger-accounts', marketId],
    queryFn: () => fetchFn({ data: { marketId: marketId! } }),
    enabled: Boolean(marketId),
    staleTime: 30_000,
  });
  return query.data?.ok ? query.data.value : [];
}

/** A ledger account by its name and code. */
export function LedgerAccountField({
  marketId,
  ...props
}: FieldProps & { marketId: string | undefined }) {
  const t = useT().choices;
  const ar = useLocale() === 'ar';
  const accounts = useLedgerAccounts(marketId);
  const source: ChoiceSource = {
    key: ['ledger-accounts', marketId ?? '', useLocale()],
    options: accounts.map((a) => ({
      id: a.code,
      name: ar ? a.nameAr : a.nameEn,
      detail: a.ownerType === 'PLATFORM' ? a.code : `${a.code} · ${t.accountsOf(a.accounts)}`,
    })),
    ...(marketId ? {} : { waiting: t.marketFirst }),
  };
  return <ChoiceField label={t.ledgerAccount} {...props} source={source} />;
}

/** Who has an account in a market's ledger. */
export function LedgerPartyField({
  marketId,
  ownerType,
  code,
  ...props
}: FieldProps & { marketId: string | undefined; ownerType: PartyType; code?: string }) {
  const t = useT().choices;
  const fetchFn = useServerFn(ledgerPartyChoices);
  const lines = useLines();
  const source: ChoiceSource = {
    key: ['ledger-parties', marketId ?? '', ownerType, code ?? '', useLocale()],
    asks: ownerType === 'MERCHANT' ? undefined : askForPeople,
    load: (ask: Ask) =>
      lines(
        fetchFn({
          data: { ...ask, marketId: marketId!, ownerType, ...(code ? { code } : {}) },
        }),
      ),
    ...(marketId ? {} : { waiting: t.marketFirst }),
  };
  const labels = {
    MERCHANT: t.merchant,
    COURIER: t.courier,
    CUSTOMER: t.customer,
    EMPLOYEE: t.staff,
  };
  return <ChoiceField label={labels[ownerType]} {...props} source={source} />;
}

/** The countries of the platform, chosen by their two-letter code. */
export function CountryField(props: FieldProps) {
  const t = useT().choices;
  const locale = useLocale();
  const fetchFn = useServerFn(policySubjects);
  const query = useQuery({
    queryKey: ['admin-policy-subjects', 'COUNTRY'],
    queryFn: () => fetchFn({ data: { scope: 'COUNTRY' } }),
  });
  const names = new Intl.DisplayNames(intlLocale(locale), { type: 'region' });
  // The server names a country "Yemen (YE)".
  const options = (query.data?.ok ? query.data.value : []).flatMap((c) => {
    const code = /\(([A-Z]{2})\)$/.exec(c.label)?.[1];
    return code ? [{ id: code, name: names.of(code) ?? c.label, detail: code }] : [];
  });
  return <ChoiceField label={t.country} {...props} source={{ key: ['countries'], options }} />;
}

/** A list that is on the page already: countries, currencies, words of the audit log. */
export function ListField({
  options,
  label,
  ...props
}: FieldProps & { options: readonly Option[]; label: string }) {
  return <ChoiceField label={label} {...props} source={{ key: ['list', label], options }} />;
}
