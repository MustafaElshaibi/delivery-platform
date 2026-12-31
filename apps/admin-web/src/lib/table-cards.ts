import { type RefObject, useEffect } from 'react';

/** Wider windows have room to scroll a table sideways without losing the line. */
const NARROW = 768;

/** Turns one table into cards if its columns do not fit, or back if they do. */
export function fitTable(table: HTMLTableElement, windowWidth: number): void {
  table.removeAttribute('data-cards');
  const box = table.parentElement;
  const heads = table.tHead?.rows.length === 1 ? [...table.tHead.rows[0]!.cells] : [];
  if (!box || heads.length < 2 || heads.some((h) => h.colSpan > 1)) return;
  if (windowWidth >= NARROW || table.scrollWidth <= box.clientWidth + 1) return;
  for (const row of [...table.tBodies].flatMap((body) => [...body.rows])) {
    // A line that spans the columns, for example a form under its record, needs no names.
    const own = row.cells.length === heads.length;
    [...row.cells].forEach((cell, i) => {
      const label = own ? heads[i]!.textContent.trim() : '';
      if (label) cell.setAttribute('data-label', label);
      else cell.removeAttribute('data-label');
    });
  }
  table.setAttribute('data-cards', '');
}

/**
 * Every wide table of a page as cards on a phone. It only sets attributes of its own, after React
 * has drawn, so no page needs to know about it; a printed report keeps its table.
 */
export function useTableCards(page: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = page.current;
    if (!root) return;
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        root
          .querySelectorAll<HTMLTableElement>('table.ws-table')
          .forEach((table) => fitTable(table, window.innerWidth)),
      );
    };
    const drawn = new MutationObserver(fit);
    drawn.observe(root, { childList: true, subtree: true, characterData: true });
    window.addEventListener('resize', fit);
    fit();
    return () => {
      cancelAnimationFrame(frame);
      drawn.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [page]);
}
