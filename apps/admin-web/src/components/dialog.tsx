import { type ReactNode, useLayoutEffect, useRef } from 'react';

/**
 * A modal window: the menu at the start of the line, a small box in the middle or
 * a page over the page. The browser's own <dialog> keeps the keyboard inside, closes on Escape and gives the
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
  kind: 'menu' | 'box' | 'page';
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
        kind === 'menu'
          ? 'ms-0 me-auto h-dvh max-h-none w-[min(20rem,calc(100%-3rem))] max-w-none rounded-e-sheet'
          : `m-auto rounded-card ${kind === 'page' ? 'w-[min(64rem,calc(100%-1rem))]' : 'w-[min(26rem,calc(100%-2rem))]'}`
      }`}
      {...rest}
    >
      {children}
    </dialog>
  );
}
