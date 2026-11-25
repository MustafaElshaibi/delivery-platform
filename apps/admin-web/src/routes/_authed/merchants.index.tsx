import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, describeFailure, TextField } from '../../components/ui';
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
  const queryClient = useQueryClient();
  const hydrated = useHydrated();
  const listFn = useServerFn(listMerchants);
  const marketsFn = useServerFn(listMarkets);
  const createFn = useServerFn(createMerchant);
  const merchants = useQuery({ queryKey: MERCHANTS_KEY, queryFn: () => listFn() });
  const markets = useQuery({ queryKey: ['admin-geo-markets'], queryFn: () => marketsFn() });
  const marketList = markets.data?.ok ? markets.data.markets : [];
  const marketCode = (id: string) => marketList.find((m) => m.id === id)?.code ?? '—';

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
      <h1 className="text-2xl font-semibold">Merchants</h1>
      <Card title="Merchant organisations">
        {merchants.isPending && <p className="text-sm text-slate-500">Loading…</p>}
        {merchants.data && !merchants.data.ok && (
          <Alert>{describeFailure(merchants.data.error)}</Alert>
        )}
        {merchants.data?.ok && merchants.data.merchants.length === 0 && (
          <p className="text-sm text-slate-500">No merchants yet.</p>
        )}
        {merchants.data?.ok && merchants.data.merchants.length > 0 && (
          <table className="w-full text-left text-sm" data-testid="merchants">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2">Name</th>
                <th>Market</th>
                <th>Branches</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {merchants.data.merchants.map((m) => (
                <tr key={m.id} className="border-t border-slate-100">
                  <td className="py-2">
                    <Link
                      to="/merchants/$merchantId"
                      params={{ merchantId: m.id }}
                      className="font-medium underline"
                    >
                      {m.name}
                    </Link>
                    {m.nameAr && (
                      <span dir="rtl" className="ml-2 text-slate-500">
                        {m.nameAr}
                      </span>
                    )}
                  </td>
                  <td className="font-mono">{marketCode(m.marketId)}</td>
                  <td>{m.storeCount}</td>
                  <td>{m.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title="Add a merchant">
        <form
          className="grid grid-cols-2 gap-4"
          noValidate
          method="post"
          onSubmit={(event) => {
            event.preventDefault();
            setCreated(null);
            create.mutate();
          }}
        >
          <div className="col-span-2 space-y-2">
            {create.data && !create.data.ok && <Alert>{describeFailure(create.data.error)}</Alert>}
            {created && (
              <p role="status" className="text-sm text-green-700">
                Merchant {created.name} created (pending review).{' '}
                <Link
                  to="/merchants/$merchantId"
                  params={{ merchantId: created.id }}
                  className="underline"
                >
                  Open
                </Link>
              </p>
            )}
          </div>
          <TextField label="Merchant name" value={name} onChange={(e) => setName(e.target.value)} />
          <TextField
            label="Arabic name"
            dir="rtl"
            value={nameAr}
            onChange={(e) => setNameAr(e.target.value)}
          />
          <TextField
            label="Contact email (optional)"
            type="email"
            value={contactEmail}
            onChange={(e) => setContactEmail(e.target.value)}
          />
          <div className="text-sm">
            <label htmlFor="merchant-market" className="mb-1 block font-medium text-slate-700">
              Market
            </label>
            <select
              id="merchant-market"
              value={marketId}
              onChange={(e) => setMarketId(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2"
            >
              <option value="">Choose a market…</option>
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
            className="col-span-2 justify-self-start"
          >
            Create merchant
          </Button>
        </form>
      </Card>
    </div>
  );
}
