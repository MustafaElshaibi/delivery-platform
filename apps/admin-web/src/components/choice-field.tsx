import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { askAlways, type Option, shown, step } from '../lib/choices';
import { useHydrated } from '../lib/use-hydrated';
import type { Result } from '../server/call';
import { Icon } from './icon';

interface OptionPage {
  items: Option[];
  nextCursor: string | null;
}

/** Where a picker's lines come from: a list already on the page, or pages from the server. */
export interface ChoiceSource {
  key: readonly unknown[];
  options?: readonly Option[];
  load?: (ask: { q?: string; cursor?: string; id?: string }) => Promise<Result<OptionPage>>;
  /** Which typed texts the server understands; every one when absent. */
  asks?: (typed: string) => boolean;
  /** Why nothing can be chosen yet, e.g. "Choose the market first." */
  waiting?: string;
}

class Refused extends Error {
  constructor(readonly failure: { code: string; message: string }) {
    super(failure.code);
  }
}

const NONE: readonly Option[] = [];
/** A page kept short by the server is followed by the next, until the list has this many lines. */
const ENOUGH = 8;

/** The pages of a source for one text; nothing is asked before the list is open. */
function usePages(source: ChoiceSource, q: string, enabled: boolean) {
  const { load } = source;
  return useInfiniteQuery({
    queryKey: ['choices', ...source.key, q],
    enabled: enabled && Boolean(load),
    staleTime: 30_000,
    retry: false,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const result = await load!({
        ...(q ? { q } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      });
      if (!result.ok) throw new Refused(result.error);
      return result.value;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

const linesOf = (query: ReturnType<typeof usePages>) =>
  (query.data?.pages ?? []).flatMap((page) => page.items);

/** `value` once it has stayed the same for a moment. */
function useSettled(value: string, ms = 250) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * Chooses one thing from a list that opens by itself: every item is there without typing, typing
 * narrows it, and the list goes on to its end (T-WEB-019). Used wherever staff would otherwise
 * have to know an internal id.
 */
export function ChoiceField({
  label,
  source,
  value,
  onChange,
  empty,
  hint,
  errors,
  own,
  disabled = false,
  'data-testid': testId,
}: {
  label: string;
  source: ChoiceSource;
  /** The id chosen, or nothing. */
  value: string | undefined;
  onChange: (id: string | undefined, option?: Option) => void;
  /** What the field means while nothing is chosen, e.g. "All"; it can then be cleared. */
  empty?: string;
  hint?: string;
  errors?: string[];
  /** Offers what was typed as a choice of its own, where the list may not hold every item. */
  own?: (typed: string) => Option | null;
  disabled?: boolean;
  'data-testid'?: string;
}) {
  const t = useT().choices;
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [active, setActive] = useState(-1);
  const [picked, setPicked] = useState<Option | null>(null);

  const all = usePages(source, '', open);
  const wanted = useSettled(typed.trim());
  // The whole list is here already: the server has nothing to add to it.
  const asking =
    open && Boolean(all.hasNextPage) && (source.asks ?? askAlways)(wanted) && wanted !== '';
  const found = usePages(source, wanted, asking);

  const loaded = source.options ?? linesOf(all);
  const listed = shown(loaded, asking ? linesOf(found) : NONE, typed);
  const written = own && typed.trim() ? own(typed.trim()) : null;
  const lines = written && !listed.some((o) => o.id === written.id) ? [...listed, written] : listed;
  const busy = all.isFetching || (asking && found.isFetching);
  const error = (typed.trim() && asking ? found.error : null) ?? all.error;
  const next = typed.trim() ? (asking ? found : null) : all;
  const more = Boolean(next?.hasNextPage);
  const loadMore = () => {
    if (next?.hasNextPage && !next.isFetching) void next.fetchNextPage();
  };
  const tooFew = open && more && !busy && !error && lines.length < ENOUGH;
  useEffect(() => {
    if (tooFew) loadMore();
  });

  // The name behind an id that came with the address of the page.
  const known =
    (picked?.id === value ? picked : null) ?? loaded.find((o) => o.id === value) ?? null;
  const { load } = source;
  const named = useQuery({
    queryKey: ['choice', ...source.key, value],
    enabled: Boolean(value) && !known && Boolean(load) && !source.waiting,
    staleTime: 60_000,
    retry: false,
    queryFn: () => load!({ id: value! }),
  });
  const answered = named.data?.ok ? named.data.value.items[0] : undefined;
  const chosen = known ?? answered ?? (value && own ? own(value) : null);
  const lost = Boolean(value) && !chosen && (named.data !== undefined || Boolean(source.options));

  const lineId = (i: number) => `${id}-${i}`;
  useEffect(() => {
    if (open && active >= 0) {
      document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [open, active, id]);

  const start = () => {
    if (open || disabled || source.waiting) return;
    setTyped('');
    setActive(loaded.findIndex((o) => o.id === value));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setTyped('');
    setActive(-1);
  };
  const choose = (option: Option) => {
    setPicked(option);
    onChange(option.id, option);
    close();
  };
  const clear = () => {
    setPicked(null);
    onChange(undefined);
    close();
    input.current?.focus();
  };

  const shownText = open ? typed : (chosen?.name ?? (lost ? t.gone : ''));
  const invalid = Boolean(errors?.length);
  return (
    <div
      className="ws-field choice"
      onBlur={(e) => {
        if (open && !e.currentTarget.contains(e.relatedTarget)) close();
      }}
    >
      <label htmlFor={id} className="ws-field__label">
        {label}
      </label>
      <div className="choice__box">
        <input
          ref={input}
          id={id}
          className="ws-input choice__input"
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? lineId(active) : undefined}
          aria-describedby={`${id}-notes`}
          aria-invalid={invalid}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled || Boolean(source.waiting) || !hydrated}
          placeholder={
            open ? (chosen?.name ?? t.typeToFilter) : (source.waiting ?? empty ?? t.choose)
          }
          value={shownText}
          data-testid={testId}
          data-value={value ?? ''}
          onClick={start}
          onFocus={start}
          onChange={(e) => {
            if (!open) setOpen(true);
            setTyped(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              if (!open) return start();
              const to = step(active, e.key === 'ArrowDown' ? 1 : -1, lines.length);
              if (to >= lines.length - 2) loadMore();
              setActive(to);
            } else if (e.key === 'Enter' && open) {
              // Never sends the form around it: nothing was chosen yet.
              e.preventDefault();
              const line = lines[active];
              if (line) choose(line);
            } else if (e.key === 'Escape' && open) {
              e.preventDefault();
              e.stopPropagation();
              close();
            }
          }}
        />
        {empty !== undefined && value && !disabled ? (
          <button type="button" className="choice__side" aria-label={t.clear} onClick={clear}>
            <Icon name="close" small />
          </button>
        ) : (
          <span aria-hidden className="choice__side choice__arrow">
            <Icon name="chevron" small />
          </span>
        )}
        {open && (
          <div className="choice__panel">
            <ul
              id={`${id}-list`}
              role="listbox"
              aria-label={`${label}: ${t.results}`}
              className="choice__list"
              data-testid={testId ? `${testId}-list` : undefined}
              onScroll={(e) => {
                const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
                if (scrollTop + clientHeight > scrollHeight - 120) loadMore();
              }}
            >
              {lines.map((option, i) => (
                <li
                  key={option.id}
                  id={lineId(i)}
                  role="option"
                  aria-selected={i === active}
                  className="finder-option choice__option"
                  data-value={option.id}
                  // The field keeps the focus, so the list stays open until the click is done.
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => setActive(i)}
                  onClick={() => choose(option)}
                >
                  <bdi className="min-w-0 break-words">{option.name}</bdi>
                  {option.id === value && <Icon name="check" small />}
                  {option.detail && (
                    <bdi className="choice__detail ws-caption ws-muted">{option.detail}</bdi>
                  )}
                </li>
              ))}
            </ul>
            <div role="status" className="choice__foot ws-caption ws-muted">
              {error
                ? error instanceof Refused
                  ? describe(error.failure)
                  : t.failed
                : busy
                  ? lines.length > 0
                    ? t.loadingMore
                    : t.loading
                  : lines.length === 0
                    ? typed.trim()
                      ? t.noMatch
                      : t.none
                    : ''}
              {more && !busy && !error && lines.length > 0 && (
                <button
                  type="button"
                  className="link"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={loadMore}
                >
                  {t.more}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      <span id={`${id}-notes`} className="contents">
        {(hint || (!open && chosen?.detail)) && (
          <span className="ws-field__hint">
            <bdi>{(!open && chosen?.detail) || hint}</bdi>
          </span>
        )}
        {errors?.map((message) => (
          <span key={message} className="ws-field__error">
            {message}
          </span>
        ))}
      </span>
    </div>
  );
}
