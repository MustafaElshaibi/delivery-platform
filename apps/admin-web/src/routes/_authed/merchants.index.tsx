import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Filter } from '../../components/directory';
import { useKeptState } from '../../components/kept-state';
import {
  Alert,
  Badge,
  Button,
  buttonClass,
  Card,
  Loading,
  Notice,
  PageHead,
  StatusTag,
  TextField,
} from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { plain } from '../../lib/page-finder';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { listMarkets } from '../../server/geo.functions';
import { createMerchant, listMerchants } from '../../server/merchants.functions';

export const Route = createFileRoute('/_authed/merchants/')({
  // Navigation UX only: the API refuses every call without merchants.manage.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'merchants.manage')) throw redirect({ to: '/' });
  },
  component: MerchantsPage,
});

const MERCHANTS_KEY = ['admin-merchants'];

function MerchantsPage() {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const listFn = useServerFn(listMerchants);
  const marketsFn = useServerFn(listMarkets);
  const createFn = useServerFn(createMerchant);
  const merchants = useQuery({ queryKey: MERCHANTS_KEY, queryFn: () => listFn() });
  const markets = useQuery({ queryKey: ['admin-geo-markets'], queryFn: () => marketsFn() });
  const marketList = markets.data?.ok ? markets.data.markets : [];
  const marketCode = (id: string) => marketList.find((m) => m.id === id)?.code ?? '—';

  const [search, setSearch] = useKeptState('search', '');
  const [status, setStatus] = useKeptState('status', '');
  const all = merchants.data?.ok ? merchants.data.merchants : [];
  const words = plain(search).split(/\s+/).filter(Boolean);
  const shown = all.filter(
    (m) =>
      (!status || m.status === status) &&
      words.every((w) => plain(`${m.name} ${m.nameAr ?? ''}`).includes(w)),
  );

  const [name, setName] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [marketId, setMarketId] = useState('');
  const [created, setCreated] = useState<{ id: string; name: string } | null>(null);
  const create = useMutation({
    mutationFn: () =>
      createFn({
        data: {
          name,
          marketId,
          ...(nameAr.trim() ? { nameAr } : {}),
          ...(contactEmail.trim() ? { contactEmail: contactEmail.trim() } : {}),
        },
      }),
    onSuccess: async (result) => {
      if (!result.ok) return;
      setCreated({ id: result.merchantId, name });
      setName('');
      setNameAr('');
      setContactEmail('');
      await queryClient.invalidateQueries({ queryKey: MERCHANTS_KEY });
    },
  });

  return (
    <div className="space-y-6">
      <PageHead
        title={t.merchants.title}
        actions={
          <a href="#add-merchant" className={buttonClass({ variant: 'soft', size: 'sm' })}>
            {t.merchants.addTitle}
          </a>
        }
      />
      <Card title={t.merchants.organisations}>
        {merchants.isPending && <Loading shape="table">{t.common.loading}</Loading>}
        {merchants.data && !merchants.data.ok && <Alert>{describe(merchants.data.error)}</Alert>}
        {merchants.data?.ok && merchants.data.merchants.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.merchants.empty}</p>
        )}
        {all.length > 0 && (
          <div className="mb-4 grid gap-3 sm:grid-cols-[2fr_1fr]">
            <TextField
              label={t.merchants.byName}
              value={search}
              autoComplete="off"
              onChange={(e) => setSearch(e.target.value)}
            />
            <Filter
              label={t.common.status}
              value={status}
              onChange={setStatus}
              options={[...new Set(all.map((m) => m.status))].map((s) => ({
                value: s,
                label: t.merchantStatus[s] ?? s,
              }))}
            />
          </div>
        )}
        {all.length > 0 && shown.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.directory.none}</p>
        )}
        {shown.length > 0 && (
          <div className="overflow-x-auto">
            <table className="ws-table" data-testid="merchants">
              <thead>
                <tr>
                  <th>{t.common.name}</th>
                  <th>{t.merchants.market}</th>
                  <th>{t.merchants.branches}</th>
                  <th>{t.common.status}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <Link
                        to="/merchants/$merchantId"
                        params={{ merchantId: m.id }}
                        className="link"
                      >
                        <bdi>{m.name}</bdi>
                      </Link>
                      {m.nameAr && (
                        <bdi dir="rtl" className="ms-2 text-text-muted">
                          {m.nameAr}
                        </bdi>
                      )}
                      {m.fromApplication && (
                        <span className="ms-2">
                          <Badge tone="warn">{t.applications.fromApplication}</Badge>
                        </span>
                      )}
                    </td>
                    <td className="font-mono">{marketCode(m.marketId)}</td>
                    <td>{m.storeCount}</td>
                    <td data-status={m.status}>
                      <StatusTag status={m.status}>
                        {t.merchantStatus[m.status] ?? m.status}
                      </StatusTag>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title={t.merchants.addTitle} id="add-merchant" className="scroll-mt-20">
        <form
          className="grid gap-4 sm:grid-cols-2"
          noValidate
          method="post"
          onSubmit={(event) => {
            event.preventDefault();
            setCreated(null);
            create.mutate();
          }}
        >
          <div className="sm:col-span-2 space-y-2">
            {create.data && !create.data.ok && <Alert>{describe(create.data.error)}</Alert>}
            {created && (
              <Notice>
                {t.merchants.created(created.name)}{' '}
                <Link
                  to="/merchants/$merchantId"
                  params={{ merchantId: created.id }}
                  className="link"
                >
                  {t.merchants.open}
                </Link>
              </Notice>
            )}
          </div>
          <TextField
            label={t.merchants.merchantName}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <TextField
            label={t.merchants.arabicName}
            dir="rtl"
            value={nameAr}
            onChange={(e) => setNameAr(e.target.value)}
          />
          <TextField
            label={t.merchants.contactEmail}
            type="email"
            dir="ltr"
            value={contactEmail}
            onChange={(e) => setContactEmail(e.target.value)}
          />
          <div className="ws-body-sm">
            <label htmlFor="merchant-market" className="ws-field__label">
              {t.merchants.market}
            </label>
            <select
              id="merchant-market"
              value={marketId}
              onChange={(e) => setMarketId(e.target.value)}
              className="ws-input"
            >
              <option value="">{t.merchants.chooseMarket}</option>
              {marketList.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.code} ({m.currencyCode})
                </option>
              ))}
            </select>
          </div>
          <Button
            type="submit"
            disabled={!hydrated || create.isPending || !name.trim() || !marketId}
            className="sm:col-span-2 justify-self-start"
          >
            {t.merchants.createMerchant}
          </Button>
        </form>
      </Card>
    </div>
  );
}
