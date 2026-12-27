import { useT } from '../i18n/i18n';
import { count, wholeMinutes } from '../lib/figures';
import type { InsightsDelivery } from '../server/insights.functions';
import { Lines, Table } from './insights-parts';
import { Card, Empty } from './ui';

type Props = { delivery: InsightsDelivery };

/** How long deliveries take, and who makes them (T-WEB-020). */
export function DeliveryInsights({ delivery }: Props) {
  return (
    <>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Times delivery={delivery} />
        <Deliveries delivery={delivery} />
      </div>
      <Couriers delivery={delivery} />
    </>
  );
}

/** Whole minutes; a dash where nothing was measured. */
function useMinutes() {
  const t = useT().insights;
  return (seconds: number | null) => (seconds === null ? t.none : t.minutes(wholeMinutes(seconds)));
}

const STEPS = ['doorToDoor', 'search', 'storeWait', 'ride'] as const;

function Times({ delivery: d }: Props) {
  const t = useT().insights;
  const minutes = useMinutes();
  return (
    <Card title={t.times} data-testid="insights-times">
      <p className="-mt-2 mb-2 ws-body-sm ws-muted">{t.timesIntro}</p>
      <Table
        head={[
          t.step,
          { label: t.typical, end: true },
          { label: t.nineOfTen, end: true },
          { label: t.typicalBefore, end: true },
        ]}
      >
        {STEPS.map((step) => (
          <tr key={step} data-testid={`time-${step}`}>
            <th scope="row" className={step === 'doorToDoor' ? '' : 'font-normal!'}>
              {t.steps[step]}
            </th>
            <td className="ws-end font-semibold whitespace-nowrap">
              {minutes(d.current[step].medianSeconds)}
            </td>
            <td className="ws-end whitespace-nowrap">{minutes(d.current[step].p90Seconds)}</td>
            <td className="ws-end ws-muted whitespace-nowrap">
              {minutes(d.previous[step].medianSeconds)}
            </td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

const PARTS = [
  'deliveries',
  'delivered',
  'open',
  'failed',
  'cancelled',
  'escalated',
  'offers',
  'accepted',
] as const;

function Deliveries({ delivery: d }: Props) {
  const t = useT().insights;
  return (
    <Card title={t.deliveries} data-testid="insights-deliveries">
      <Lines
        id="delivery"
        rows={PARTS.map((key) => ({
          key,
          label: t.delivery[key],
          value: d.current[key],
          before: d.previous[key],
        }))}
      />
    </Card>
  );
}

function Couriers({ delivery: d }: Props) {
  const t = useT().insights;
  const minutes = useMinutes();
  // Ratings come only to staff who may read reviews.
  const rated = d.couriers.some((c) => c.rating !== undefined);
  return (
    <Card title={t.couriers} data-testid="insights-couriers">
      {d.couriers.length === 0 ? (
        <Empty icon="bike">{t.couriersEmpty}</Empty>
      ) : (
        <>
          {d.courierCount > d.couriers.length && (
            <p className="-mt-2 mb-2 ws-body-sm ws-muted">
              {t.couriersShown(d.couriers.length, d.courierCount)}
            </p>
          )}
          <Table
            head={[
              t.courier,
              ...[
                t.outcome.delivered,
                t.failed,
                t.accepted,
                t.declined,
                t.unanswered,
                t.ride,
                ...(rated ? [t.rating] : []),
              ].map((label) => ({ label, end: true as const })),
            ]}
          >
            {d.couriers.map((c) => (
              <tr key={c.courierId}>
                <th scope="row">
                  <bdi>{c.displayName}</bdi>
                </th>
                <td className="ws-end font-semibold">{count(c.delivered)}</td>
                <td className="ws-end">{c.failed}</td>
                <td className="ws-end whitespace-nowrap">
                  {t.acceptedOf(count(c.accepted), count(c.offers))}
                </td>
                <td className="ws-end">{count(c.declined)}</td>
                <td className="ws-end">{count(c.unanswered)}</td>
                <td className="ws-end whitespace-nowrap">{minutes(c.rideMedianSeconds)}</td>
                {rated && (
                  <td className="ws-end whitespace-nowrap">
                    <bdi>
                      {c.rating ? t.rated(c.rating.average.toFixed(1), c.rating.count) : t.none}
                    </bdi>
                  </td>
                )}
              </tr>
            ))}
          </Table>
        </>
      )}
    </Card>
  );
}
