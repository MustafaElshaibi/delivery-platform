import { useEffect, useRef, useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { type Outcome, OUTCOME_EVENT, tell } from '../lib/outcome';
import { Icon } from './icon';

interface Toast {
  id: number;
  good: boolean;
  text: string;
}

const STAY = { good: 4000, bad: 10_000 };
/** A page has drawn its own answer by then, if it has one. */
const PAGE_SPEAKS_MS = 120;
const MOST = 3;

const inView = (element: Element) => {
  const { top, bottom, width } = element.getBoundingClientRect();
  return width > 0 && bottom > 0 && top < window.innerHeight;
};

/** Whether the page already says it where the person is looking. */
const pageSays = (outcome: Outcome) =>
  [
    ...document.querySelectorAll(
      outcome.kind === 'done'
        ? 'main [role=status], dialog [role=status]'
        : 'main [role=alert], dialog [role=alert]',
    ),
  ].some((e) => !e.closest('[data-testid=connection-failed]') && inView(e));

/**
 * Says how an action ended where the page itself does not: a refusal scrolled out of sight, a lost
 * connection, a plain success. Hears of every mutation through router.tsx, so no page has to ask.
 * The box is a popover, which stands above an open dialog.
 */
export function Toaster() {
  const t = useT();
  const describe = useDescribeError();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [held, setHeld] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const next = useRef(0);

  useEffect(() => {
    const waiting = new Set<number>();
    const hear = (e: Event) => {
      const outcome = (e as CustomEvent<Outcome>).detail;
      const timer = window.setTimeout(() => {
        waiting.delete(timer);
        if (pageSays(outcome)) return;
        const text =
          outcome.kind === 'refused' ? describe(outcome.error) : t.common.toast[outcome.kind];
        const toast = { id: next.current++, good: outcome.kind === 'done', text };
        setToasts((all) => [...all.filter((x) => x.text !== text), toast].slice(-MOST));
      }, PAGE_SPEAKS_MS);
      waiting.add(timer);
    };
    window.addEventListener(OUTCOME_EVENT, hear);
    // A form that waits for its answer itself: the browser reports a request that got none.
    const unanswered = (e: PromiseRejectionEvent) => {
      if (e.reason instanceof TypeError && /fetch|network|load failed/i.test(e.reason.message))
        tell({ kind: 'lost' });
    };
    window.addEventListener('unhandledrejection', unanswered);
    return () => {
      window.removeEventListener('unhandledrejection', unanswered);
      window.removeEventListener(OUTCOME_EVENT, hear);
      waiting.forEach((timer) => window.clearTimeout(timer));
    };
  }, [describe, t]);

  const last = toasts.at(-1)?.id;
  useEffect(() => {
    // Shown again for each message, so that it comes above a dialog opened since.
    const element = box.current;
    if (!element?.showPopover) return;
    if (element.matches(':popover-open')) element.hidePopover();
    if (last !== undefined) element.showPopover();
  }, [last]);

  const close = (id: number) => setToasts((all) => all.filter((x) => x.id !== id));
  return (
    <div
      ref={box}
      popover="manual"
      aria-live="polite"
      data-testid="toasts"
      className="ws-toasts print:hidden"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      {toasts.map((toast) => (
        <Message
          key={toast.id}
          toast={toast}
          held={held}
          closeLabel={t.common.close}
          onClose={() => close(toast.id)}
        />
      ))}
    </div>
  );
}

function Message({
  toast,
  held,
  closeLabel,
  onClose,
}: {
  toast: Toast;
  held: boolean;
  closeLabel: string;
  onClose: () => void;
}) {
  const leave = useRef(onClose);
  useEffect(() => {
    leave.current = onClose;
  });
  // Stays while someone reads it with the pointer or the keyboard on it.
  useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(() => leave.current(), toast.good ? STAY.good : STAY.bad);
    return () => window.clearTimeout(timer);
  }, [held, toast.good]);
  return (
    <div
      className={`ws-toast ws-toast--in ${toast.good ? '' : 'ws-toast--bad'}`}
      data-tone={toast.good ? 'good' : 'bad'}
    >
      <span className="ws-toast__mark">
        <Icon name={toast.good ? 'check' : 'alert'} small />
      </span>
      <span className="min-w-0 flex-1 ws-body-sm">{toast.text}</span>
      <button type="button" onClick={onClose}>
        {closeLabel}
      </button>
    </div>
  );
}
