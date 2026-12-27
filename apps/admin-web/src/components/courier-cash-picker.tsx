import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useDescribeError, useT } from '../i18n/i18n';
import { formatMinor } from '../lib/money';
import { plain } from '../lib/page-finder';
import { cashReconciliation } from '../server/cash.functions';
import { MarketSelect, useCurrencyExponents, useMarketChoice } from './finance';
import { useKeptState } from './kept-state';
import { Alert, Loading, StatusTag, TextField } from './ui';

/** The couriers of a market by name, those whose cash is late first (T-WEB-018). */
export function CourierCashPicker({ current }: { current?: string }) {
  const t = useT();
  const describe = useDescribeError();
  const reportFn = useServerFn(cashReconciliation);
  const digits = useCurrencyExponents();
  const [chosen, setChosen] = useKeptState<string | undefined>('market', undefined);
  const [name, setName] = useKeptState('courier', '');
  const { marketId, several } = useMarketChoice(chosen);
  const report = useQuery({
    queryKey: ['admin-cash-reconciliation', marketId],
    queryFn: () => reportFn({ data: { marketId: marketId! } }),
    enabled: Boolean(marketId),
    staleTime: 0,
  });
  const cash = report.data?.ok ? report.data.value : null;
  const words = plain(name).split(/\s+/).filter(Boolean);
  const rows = (cash?.rows ?? [])
    .filter((row) => words.every((w) => plain(row.courierName ?? '').includes(w)))
    .sort((a, b) => Number(b.overdue) - Number(a.overdue));
  const exponent = cash ? digits.get(cash.currency) : undefined;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {several && <MarketSelect value={marketId} onChange={setChosen} />}
        <TextField
          label={t.cash.byName}
          value={name}
          autoComplete="off"
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      {marketId && report.isPending && !report.isError && <Loading>{t.common.loading}</Loading>}
      {report.data && !report.data.ok && <Alert>{describe(report.data.error)}</Alert>}
      {cash && rows.length === 0 && (
        <p className="ws-body-sm ws-muted">
          {cash.rows.length === 0 ? t.recon.noCouriers : t.directory.none}
        </p>
      )}
      {rows.length > 0 && (
        <ul
          className="max-h-80 divide-y divide-border overflow-y-auto"
          data-testid="courier-cash-list"
        >
          {rows.map((row) => (
            <li
              key={row.courierId}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 pe-2 ws-body-sm"
            >
              <Link
                to="/courier-cash"
                search={{ id: row.courierId }}
                className="link"
                aria-current={row.courierId === current ? 'true' : undefined}
              >
                <bdi>{row.courierName || row.courierId}</bdi>
              </Link>
              {row.overdue && <StatusTag status="OVERDUE">{t.recon.overdue}</StatusTag>}
              <span className="ms-auto whitespace-nowrap">
                <span className="ws-muted">{t.recon.held}: </span>
                <bdi dir="ltr" className="ws-num">
                  {exponent === undefined ? row.heldMinor : formatMinor(row.heldMinor, exponent)}{' '}
                  {cash?.currency}
                </bdi>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
