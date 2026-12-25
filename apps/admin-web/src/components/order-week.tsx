import type { components } from '@dp/api-client';
import { useState } from 'react';
import { useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { Card, SelectField } from './ui';

type Market = components['schemas']['MarketOverviewDto'];

/** Today's orders of one market and the week behind them, on the market's own clock. */
export function OrderWeek({ markets }: { markets: Market[] }) {
  const t = useT();
  const words = t.overview;
  const [chosen, setChosen] = useState('');
  const market = markets.find((m) => m.marketId === chosen) ?? markets[0];
  const today = market?.days.at(-1);
  if (!market || !today) {
    return (
      <Card title={words.day}>
        <p className="ws-body-sm ws-muted">{words.noMarkets}</p>
      </Card>
    );
  }
  const figures: { label: string; value: number; hint?: string }[] = [
    { label: words.figures.open, value: market.open, hint: words.openHint },
    { label: words.figures.placed, value: today.placed },
    { label: words.figures.completed, value: today.completed },
    {
      label: words.figures.unsuccessful,
      value: today.unsuccessful,
      hint: words.unsuccessfulHint,
    },
    { label: words.figures.couriers, value: market.couriersOnline },
  ];
  return (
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
      <dl className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3 lg:grid-cols-5">
        {figures.map(({ label, value, hint }) => (
          <div key={label} className="flex flex-col-reverse justify-end">
            {hint && <dd className="ws-caption ws-muted">{hint}</dd>}
            <dt className="ws-body-sm">{label}</dt>
            <dd className="ws-title-lg ws-num">{value}</dd>
          </div>
        ))}
      </dl>
      <h3 className="ws-title-sm mt-6">{words.week}</h3>
      <p className="ws-body-sm ws-muted mb-2">{words.weekIntro}</p>
      <WeekTable days={market.days} />
    </Card>
  );
}

const PARTS = [
  { key: 'completed', colour: 'bg-success' },
  { key: 'unsuccessful', colour: 'bg-danger' },
  { key: 'open', colour: 'bg-info' },
] as const;

/** Numbers first, with a bar for the eye: the columns are its legend. Newest day on top. */
function WeekTable({ days }: { days: Market['days'] }) {
  const t = useT();
  const locale = useLocale();
  const words = t.overview.columns;
  const most = Math.max(...days.map((d) => d.placed));
  if (most === 0) return <p className="ws-body-sm ws-muted">{t.overview.noOrders}</p>;
  // The API sends the market's calendar day; read as UTC it is the same day everywhere.
  const format = new Intl.DateTimeFormat(intlLocale(locale), {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  return (
    <div className="overflow-x-auto">
      <table className="ws-table" data-testid="order-week">
        <thead>
          <tr>
            <th scope="col">{words.day}</th>
            <th scope="col" className="ws-end">
              {words.orders}
            </th>
            <th aria-hidden className="hidden w-2/5 sm:table-cell" />
            {PARTS.map(({ key, colour }) => (
              <th key={key} scope="col" className="ws-end">
                <span
                  aria-hidden
                  className={`me-1.5 inline-block size-2.5 rounded-[3px] ${colour}`}
                />
                {words[key]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...days].reverse().map((day) => {
            const parts = { ...day, open: day.placed - day.completed - day.unsuccessful };
            return (
              <tr key={day.date}>
                <th scope="row" className="whitespace-nowrap">
                  <bdi>{format.format(new Date(`${day.date}T00:00:00Z`))}</bdi>
                </th>
                <td className="ws-end font-semibold">{day.placed}</td>
                <td aria-hidden className="hidden sm:table-cell">
                  <div
                    className="flex h-3 gap-0.5"
                    style={{ width: `${(100 * day.placed) / most}%` }}
                  >
                    {PARTS.filter(({ key }) => parts[key] > 0).map(({ key, colour }) => (
                      <span
                        key={key}
                        className={`min-w-0.5 basis-0 first:rounded-s-sm last:rounded-e-sm ${colour}`}
                        style={{ flexGrow: parts[key] }}
                      />
                    ))}
                  </div>
                </td>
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
  );
}
