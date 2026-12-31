import type { components } from '@dp/api-client';
import { type ReactNode, useState } from 'react';
import { useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { busiest } from '../lib/figures';
import { ColumnChart } from './column-chart';
import { Icon, type IconName } from './icon';
import { Rolling } from './rolling';
import { Card, SelectField } from './ui';

type Market = components['schemas']['MarketOverviewDto'];

/**
 * Today's orders of one market and the week behind them, on the market's own clock. It opens on
 * the market with the most orders. `beside` stands next to both on a wide screen, and between
 * them on a phone.
 */
export function OrderWeek({ markets, beside }: { markets: Market[]; beside?: ReactNode }) {
  const t = useT();
  const words = t.overview;
  const [chosen, setChosen] = useState('');
  const market = markets.find((m) => m.marketId === chosen) ?? busiest(markets);
  const today = market?.days.at(-1);
  if (!market || !today) {
    return (
      <div className="space-y-6">
        <Card title={words.day}>
          <p className="ws-body-sm ws-muted">{words.noMarkets}</p>
        </Card>
        {beside}
      </div>
    );
  }
  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem] xl:grid-rows-[auto_1fr]">
      <Card
        title={words.day}
        data-testid="order-figures"
        actions={
          markets.length > 1 && (
            <SelectField
              label={words.market}
              value={market.marketId}
              onChange={(e) => setChosen(e.target.value)}
            >
              {markets.map((m) => (
                <option key={m.marketId} value={m.marketId}>
                  {m.name}
                </option>
              ))}
            </SelectField>
          )
        }
      >
        <Today market={market} today={today} />
      </Card>
      <div className="min-w-0 xl:row-span-2">{beside}</div>
      <Card title={words.week}>
        <p className="ws-body-sm ws-muted -mt-3">{words.weekIntro}</p>
        <Week days={market.days} />
      </Card>
    </div>
  );
}

function Today({ market, today }: { market: Market; today: Market['days'][number] }) {
  const words = useT().overview;
  const figures: { label: string; value: number; icon: IconName; hint?: string }[] = [
    { label: words.figures.placed, value: today.placed, icon: 'receipt' },
    { label: words.figures.open, value: market.open, icon: 'clock', hint: words.openHint },
    {
      label: words.figures.unsuccessful,
      value: today.unsuccessful,
      icon: 'close',
      hint: words.unsuccessfulHint,
    },
    { label: words.figures.couriers, value: market.couriersOnline, icon: 'bike' },
  ];
  return (
    <div className="flex flex-col items-center gap-6 sm:flex-row sm:gap-8">
      <Ring part={today.completed} whole={today.placed} label={words.figures.completed} />
      <dl className="grid w-full flex-1 grid-cols-2 gap-3">
        {figures.map(({ label, value, icon, hint }) => (
          <div key={label} className="rounded-card bg-surface-sunken p-4">
            <dt className="flex items-center gap-2 ws-body-sm">
              <Icon name={icon} small className="flex-none text-primary" />
              {label}
            </dt>
            <dd className="mt-1 ws-title-lg ws-num">
              <Rolling value={value} />
            </dd>
            {hint && <dd className="ws-caption ws-muted">{hint}</dd>}
          </div>
        ))}
      </dl>
    </div>
  );
}

const RADIUS = 58;
const ROUND = 2 * Math.PI * RADIUS;

/** Completed out of placed, as a ring round the number. */
function Ring({ part, whole, label }: { part: number; whole: number; label: string }) {
  const words = useT().overview;
  // An order of yesterday can be completed today: never more than the whole ring.
  const share = whole === 0 ? 0 : Math.min(1, part / whole);
  return (
    <div className="flex flex-none flex-col items-center gap-2">
      <div className="ws-ring">
        <svg aria-hidden viewBox="0 0 132 132">
          <circle className="ws-ring__track" cx="66" cy="66" r={RADIUS} />
          {share > 0 && (
            <circle
              className="ws-ring__value"
              cx="66"
              cy="66"
              r={RADIUS}
              strokeDasharray={ROUND}
              strokeDashoffset={ROUND * (1 - share)}
            />
          )}
        </svg>
        <p className="text-center">
          <span className="ws-title-lg ws-num">
            <Rolling value={part} />
          </span>
          <span className="block ws-caption ws-muted">{words.outOf(whole)}</span>
        </p>
      </div>
      <p className="ws-body-sm">{label}</p>
    </div>
  );
}

const PARTS = [
  { key: 'completed', colour: 'bg-success' },
  { key: 'unsuccessful', colour: 'bg-danger' },
  { key: 'open', colour: 'bg-info' },
] as const;

const partsOf = (day: Market['days'][number]) => ({
  completed: day.completed,
  unsuccessful: day.unsuccessful,
  open: Math.max(0, day.placed - day.completed - day.unsuccessful),
});

/** A column a day, made of how its orders ended; the same numbers as a table under it. */
function Week({ days }: { days: Market['days'] }) {
  const t = useT();
  const locale = useLocale();
  const words = t.overview.columns;
  if (days.every((d) => d.placed === 0)) {
    return <p className="mt-4 ws-body-sm ws-muted">{t.overview.noOrders}</p>;
  }
  // The API sends the market's calendar day; read as UTC it is the same day everywhere.
  const format = (date: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(intlLocale(locale), { timeZone: 'UTC', ...options }).format(
      new Date(`${date}T00:00:00Z`),
    );
  const full = (date: string) => format(date, { weekday: 'short', day: 'numeric', month: 'short' });
  return (
    <>
      <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-1 ws-body-sm">
        {PARTS.map(({ key, colour }) => (
          <li key={key} className="flex items-center gap-1.5">
            <span aria-hidden className={`size-2.5 rounded-[3px] ${colour}`} />
            {words[key]}
          </li>
        ))}
      </ul>
      <ColumnChart
        label={t.overview.week}
        unit={1n}
        axis={String}
        columns={days.map((day) => {
          const parts = partsOf(day);
          return {
            key: day.date,
            tick: format(day.date, { weekday: 'short' }),
            value: BigInt(day.placed),
            title: full(day.date),
            detail: [
              `${words.orders}: ${day.placed}`,
              ...PARTS.filter(({ key }) => parts[key] > 0).map(
                ({ key }) => `${words[key]}: ${parts[key]}`,
              ),
            ].join(' · '),
            parts: PARTS.map(({ key, colour }) => ({ value: parts[key], colour })),
          };
        })}
      />
      <details className="mt-3">
        <summary className="link inline-flex min-h-11 cursor-pointer items-center ws-body-sm">
          {t.insights.asTable}
        </summary>
        <div className="overflow-x-auto">
          <table className="ws-table" data-testid="order-week">
            <thead>
              <tr>
                <th scope="col">{words.day}</th>
                <th scope="col" className="ws-end">
                  {words.orders}
                </th>
                {PARTS.map(({ key }) => (
                  <th key={key} scope="col" className="ws-end">
                    {words[key]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {/* Newest day on top. */}
              {[...days].reverse().map((day) => {
                const parts = partsOf(day);
                return (
                  <tr key={day.date}>
                    <th scope="row" className="whitespace-nowrap">
                      <bdi>{full(day.date)}</bdi>
                    </th>
                    <td className="ws-end font-semibold">{day.placed}</td>
                    {PARTS.map(({ key }) => (
                      <td key={key} className="ws-end">
                        {parts[key]}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
