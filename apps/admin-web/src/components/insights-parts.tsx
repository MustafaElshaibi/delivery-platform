import type { ReactNode } from 'react';
import { useT } from '../i18n/i18n';
import { change, count } from '../lib/figures';
import type { Column } from './column-chart';

/** One figure beside the period before, with how much it moved. */
export function Figure({
  id,
  label,
  value,
  before,
  moved,
  lessIsBetter = false,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  before: string | null;
  /** This period and the one before, to compare; nothing where one of them is unknown. */
  moved: readonly [bigint, bigint] | null;
  lessIsBetter?: boolean;
  hint?: string;
}) {
  const t = useT().insights;
  const percent = moved && change(...moved);
  const good = percent === null || percent === 0 ? null : percent > 0 !== lessIsBetter;
  return (
    <div className="flex flex-col gap-1" data-testid={`figure-${id}`}>
      <dt className="ws-body-sm">{label}</dt>
      <dd className="ws-title-lg">
        <bdi>{value}</bdi>
      </dd>
      {before !== null && (
        <dd className="flex flex-wrap gap-x-2 ws-body-sm ws-muted">
          {percent !== null && (
            <bdi
              dir="ltr"
              className={`font-medium ${good === null ? '' : good ? 'text-success' : 'text-danger'}`}
            >
              {percent > 0 ? '+' : percent < 0 ? '−' : ''}
              {Math.abs(percent)}%
            </bdi>
          )}
          <span>
            {t.before} <bdi>{before}</bdi>
          </span>
        </dd>
      )}
      {hint && <dd className="ws-caption ws-muted">{hint}</dd>}
    </div>
  );
}

/** The numbers of a chart as a table: for a screen reader, and for whoever wants them exactly. */
export function AsTable({ head, rows }: { head: [string, string]; rows: Column[] }) {
  const t = useT().insights;
  return (
    <details className="mt-3">
      <summary className="link inline-flex min-h-11 cursor-pointer items-center ws-body-sm">
        {t.asTable}
      </summary>
      <div className="max-h-80 overflow-auto">
        <Table head={[head[0], { label: head[1], end: true }]}>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.title}</td>
              <td className="ws-end">
                <bdi>{r.detail}</bdi>
              </td>
            </tr>
          ))}
        </Table>
      </div>
    </details>
  );
}

type Head = string | { label: string; end: true };

/** A table that scrolls by itself on a narrow screen. */
export function Table({ head, children }: { head: readonly Head[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="ws-table">
        <thead>
          <tr>
            {head.map((h) =>
              typeof h === 'string' ? (
                <th key={h} scope="col">
                  {h}
                </th>
              ) : (
                <th key={h.label} scope="col" className="ws-end">
                  {h.label}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Lines of one name and one value, with the value of the period before where it is known. */
export function Lines({
  rows,
  id,
}: {
  rows: readonly { key: string; label: string; value: number; before?: number }[];
  id: string;
}) {
  const t = useT().insights;
  return (
    <dl className="divide-y divide-border">
      {rows.map(({ key, label, value, before }, i) => (
        <div
          key={key}
          className="flex items-baseline justify-between gap-4 py-2"
          data-testid={`${id}-${key}`}
        >
          <dt className={i === 0 ? 'font-semibold' : ''}>{label}</dt>
          <dd className="flex items-baseline gap-3">
            {before !== undefined && (
              <span className="ws-caption ws-muted">
                {t.before} <bdi>{count(before)}</bdi>
              </span>
            )}
            <span className="ws-num min-w-8 text-end font-medium">{count(value)}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
