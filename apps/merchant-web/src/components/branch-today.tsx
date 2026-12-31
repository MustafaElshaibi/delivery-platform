import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { formatMoney } from '../lib/money';
import { getSales } from '../server/sales.functions';
import { ColumnChart } from './column-chart';
import { Rolling } from './rolling';

/**
 * How one branch does today, on the first page: orders waiting now, then today's orders and
 * sales with the week behind them for whoever may see sales. The API computes every figure.
 */
export function BranchToday({
  storeId,
  waiting,
  maySeeSales,
}: {
  storeId: string;
  /** Undefined for a member who does not handle orders. */
  waiting: number | undefined;
  maySeeSales: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const words = t.shell.today;
  const salesFn = useServerFn(getSales);
  const query = useQuery({
    queryKey: ['sales', storeId, 7],
    queryFn: () => salesFn({ data: { storeId, days: 7 } }),
    enabled: maySeeSales,
    staleTime: 60_000,
    refetchInterval: 120_000,
  });
  const sales = query.data?.ok ? query.data.value : undefined;
  const today = sales?.byDay.at(-1);
  const day = new Intl.DateTimeFormat(intlLocale(locale), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
  const whole = sales ? 10n ** BigInt(sales.currency.exponent) : 1n;
  const compact = new Intl.NumberFormat(intlLocale(locale), {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
  if (waiting === undefined && !maySeeSales) return null;
  return (
    <div className="space-y-4">
      <dl className="flex flex-wrap gap-3 *:min-w-30 *:flex-1">
        {waiting !== undefined && (
          <div
            data-testid="today-waiting"
            className={`rounded-control p-3 ${waiting ? 'bg-warning-soft' : 'bg-surface'}`}
          >
            <dt className="ws-caption ws-muted">{words.waiting}</dt>
            <dd className={`ws-title ws-num ${waiting ? 'text-warning' : ''}`}>
              <Rolling value={waiting} />
            </dd>
          </div>
        )}
        {maySeeSales &&
          (query.isPending ? (
            <>
              <div aria-hidden className="ws-skeleton h-16 rounded-control" />
              <div aria-hidden className="ws-skeleton h-16 rounded-control" />
            </>
          ) : (
            sales &&
            today && (
              <>
                <div className="rounded-control bg-surface p-3" data-testid="today-delivered">
                  <dt className="ws-caption ws-muted">{words.delivered}</dt>
                  <dd className="ws-title ws-num">
                    <Rolling value={today.delivered} />
                  </dd>
                </div>
                <div className="rounded-control bg-surface p-3" data-testid="today-sales">
                  <dt className="ws-caption ws-muted">{words.sales}</dt>
                  <dd className="ws-title ws-num">
                    <bdi>{formatMoney(today.salesMinor, sales.currency)}</bdi>
                  </dd>
                </div>
              </>
            )
          ))}
      </dl>
      {sales && sales.current.salesMinor !== '0' && (
        <div>
          <p className="ws-caption ws-muted">
            {t.shell.week} ({sales.currency.code})
          </p>
          <ColumnChart
            label={t.shell.week}
            unit={whole}
            axis={(minor) => compact.format(minor / whole)}
            columns={sales.byDay.map((d) => ({
              key: d.date,
              tick: String(Number(d.date.slice(-2))),
              value: BigInt(d.salesMinor),
              title: `${day.format(new Date(`${d.date}T00:00:00Z`))} · ${t.sales.delivered(d.delivered)}`,
              detail: formatMoney(d.salesMinor, sales.currency),
            }))}
          />
        </div>
      )}
    </div>
  );
}
