import { type KeyboardEvent, useState } from 'react';
import { useLocale } from '../i18n/i18n';
import { directionOf } from '../i18n/locale';
import { axisMarks, share } from '../lib/figures';

export interface Column {
  key: string;
  /** Under the column; empty where a label would not fit. */
  tick: string;
  value: bigint;
  /** Said when the column is pointed at: what it is, and its exact value. */
  title: string;
  detail: string;
  /** What the value is made of, from the bottom: a share and its colour. The page has the legend. */
  parts?: { value: number; colour: string }[];
}

/**
 * One series as columns, in the reading direction. A pointer or the arrow keys show the exact
 * value of a column. It is a picture for a screen reader, so the page also gives the numbers as a
 * table beside it.
 */
export function ColumnChart({
  label,
  columns,
  unit,
  axis,
}: {
  label: string;
  columns: Column[];
  /** The smallest step worth a line on the axis: 1 order, or one whole currency unit. */
  unit: bigint;
  axis: (value: bigint) => string;
}) {
  const locale = useLocale();
  const [active, setActive] = useState<number | null>(null);
  const marks = axisMarks(
    columns.reduce((m, c) => (c.value > m ? c.value : m), 0n),
    unit,
  );
  const top = marks.at(-1)!;
  const shown = active === null ? undefined : columns[active];

  function onKeyDown(e: KeyboardEvent) {
    const forward = directionOf(locale) === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const back = directionOf(locale) === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    const last = columns.length - 1;
    const to =
      e.key === forward
        ? Math.min((active ?? -1) + 1, last)
        : e.key === back
          ? Math.max((active ?? columns.length) - 1, 0)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : undefined;
    if (to === undefined) return;
    e.preventDefault();
    setActive(to);
  }

  return (
    <div className="ws-columns">
      <div className="ws-columns__axis" aria-hidden>
        {marks.map((m) => (
          <span key={m.toString()} style={{ insetBlockEnd: `${share(m, top)}%` }}>
            {axis(m)}
          </span>
        ))}
      </div>
      <div
        className="ws-columns__plot"
        role="img"
        aria-label={shown ? `${label}: ${shown.title}, ${shown.detail}` : label}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
      >
        {marks.map((m) => (
          <i key={m.toString()} style={{ insetBlockEnd: `${share(m, top)}%` }} />
        ))}
        {columns.map((c, i) => (
          <span
            key={c.key}
            className="ws-columns__slot"
            data-active={i === active || undefined}
            onPointerEnter={() => setActive(i)}
            onPointerDown={() => setActive(i)}
          >
            {c.value > 0n && (
              <b
                className={c.parts && 'ws-columns__parts'}
                style={{ blockSize: `${share(c.value, top)}%` }}
              >
                {c.parts
                  ?.filter((part) => part.value > 0)
                  .map((part) => (
                    <span
                      key={part.colour}
                      className={part.colour}
                      style={{ flexGrow: part.value }}
                    />
                  ))}
              </b>
            )}
          </span>
        ))}
        {shown && (
          <span
            className="ws-columns__tip"
            style={
              // Beside the column, on the side with more room.
              active! * 2 < columns.length
                ? { insetInlineStart: `${((active! + 1) / columns.length) * 100}%` }
                : { insetInlineEnd: `${(1 - active! / columns.length) * 100}%` }
            }
          >
            <strong>{shown.detail}</strong>
            <span>{shown.title}</span>
          </span>
        )}
      </div>
      <div className="ws-columns__ticks" aria-hidden>
        {columns.map((c) => (
          <span key={c.key}>{c.tick}</span>
        ))}
      </div>
    </div>
  );
}
