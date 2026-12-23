import { type ReactNode, useLayoutEffect, useRef } from 'react';

/**
 * A modal window: a drawer at the end of the line (full screen on a phone) or a small box in the
 * middle. The browser's own <dialog> keeps the keyboard inside, closes on Escape and gives the
 * focus back. Clicking beside it closes it too.
 */
export function Dialog({
  label,
  kind,
  onClose,
  children,
  ...rest
}: {
  label: string;
  kind: 'drawer' | 'box';
  onClose: () => void;
  children: ReactNode;
  'data-testid'?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className={`drawer bg-surface text-text shadow-sheet ${
        kind === 'drawer'
          ? 'ms-auto me-0 h-dvh max-h-none w-full max-w-none sm:w-[30rem] sm:rounded-s-sheet'
          : 'm-auto w-[min(26rem,calc(100%-2rem))] rounded-card'
      }`}
      {...rest}
    >
      {children}
    </dialog>
  );
}
