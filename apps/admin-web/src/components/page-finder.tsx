import { useMutation } from '@tanstack/react-query';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useId, useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { findPages, orderNumberIn } from '../lib/page-finder';
import { hasPermission } from '../lib/permissions';
import { listOrders } from '../server/orders.functions';
import { Dialog } from './dialog';
import { Icon, type IconName } from './icon';
import { handOver } from './kept-state';
import { Alert, TextField } from './ui';

interface Choice {
  id: string;
  icon: IconName;
  label: string;
  open: () => void;
}

/** Places whose own search takes what was typed. The API checks each permission again. */
const PLACES = [
  { name: 'orders', to: '/orders', icon: 'receipt', needs: ['orders.read'] },
  { name: 'customers', to: '/customers', icon: 'user', needs: ['users.read'] },
  {
    name: 'couriers',
    to: '/courier-directory',
    icon: 'bike',
    needs: ['deliveries.manage', 'courier_cash.read'],
  },
  { name: 'merchants', to: '/merchants', icon: 'store', needs: ['merchants.manage'] },
] as const;

/** Ctrl+K or ⌘K, from anywhere in the console. */
export function useFinderKey(open: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyK') {
        e.preventDefault();
        open();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
}

/** One box that opens a page by name, an order by number, or a search with what was typed. */
export function PageFinder({
  profile,
  onClose,
}: {
  profile: { permissions: string[] };
  onClose: () => void;
}) {
  const t = useT();
  const words = t.overview.finder;
  const describe = useDescribeError();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const listFn = useServerFn(listOrders);
  const listId = useId();
  const [text, setText] = useState('');
  const [active, setActive] = useState(0);
  const typed = text.trim();
  const number = hasPermission(profile, 'orders.read') ? orderNumberIn(typed) : null;

  const findOrder = useMutation({
    meta: { quiet: true },
    mutationFn: (q: string) => listFn({ data: { q } }),
    onSuccess: (result) => {
      // The digits can match a phone number as well: open only an order with this very number.
      if (!result.ok) return;
      const order = result.value.items.find((o) => String(o.orderNumber) === number);
      if (!order) return;
      onClose();
      void navigate({ to: '/orders/$orderId', params: { orderId: order.id } });
    },
  });
  const notFound =
    findOrder.data?.ok &&
    !findOrder.data.value.items.some((o) => String(o.orderNumber) === findOrder.variables);

  const choices: Choice[] = [
    ...(number
      ? [
          {
            id: 'order',
            icon: 'receipt' as const,
            label: words.order(number),
            open: () => findOrder.mutate(number),
          },
        ]
      : []),
    ...findPages(t, profile, typed).map((page) => ({
      id: page.to,
      icon: 'chevron' as const,
      label: page.name,
      open: () => {
        onClose();
        void navigate({ to: page.to });
      },
    })),
    ...(typed.length >= 2
      ? PLACES.filter(
          (place) => place.to !== pathname && place.needs.every((p) => hasPermission(profile, p)),
        ).map((place) => ({
          id: `in-${place.name}`,
          icon: place.icon,
          label: `${words.lookFor(typed)} ${words.places[place.name]}`,
          open: () => {
            handOver('search', typed);
            onClose();
            void navigate({ to: place.to });
          },
        }))
      : []),
  ];
  const chosen = Math.min(active, choices.length - 1);
  const optionId = (i: number) => `${listId}-${i}`;
  useEffect(() => {
    document.getElementById(`${listId}-${chosen}`)?.scrollIntoView({ block: 'nearest' });
  }, [chosen, listId]);

  return (
    <Dialog kind="box" label={words.title} onClose={onClose} data-testid="finder">
      <form
        className="space-y-3 p-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          choices[chosen]?.open();
        }}
      >
        <TextField
          label={words.label}
          hint={words.hint}
          value={text}
          autoComplete="off"
          role="combobox"
          aria-expanded={choices.length > 0}
          aria-controls={listId}
          aria-activedescendant={choices.length > 0 ? optionId(chosen) : undefined}
          onChange={(e) => {
            setText(e.target.value);
            setActive(0);
            findOrder.reset();
          }}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
            if (!step || choices.length === 0) return;
            e.preventDefault();
            setActive((chosen + step + choices.length) % choices.length);
          }}
        />
        {findOrder.data && !findOrder.data.ok && <Alert>{describe(findOrder.data.error)}</Alert>}
        {findOrder.isError && <Alert>{t.overview.connection}</Alert>}
        {notFound && <Alert>{words.noOrder}</Alert>}
        <ul
          id={listId}
          role="listbox"
          aria-label={words.results}
          className="max-h-[50dvh] overflow-y-auto"
        >
          {choices.map((choice, i) => (
            <li
              key={choice.id}
              id={optionId(i)}
              role="option"
              aria-selected={i === chosen}
              className="finder-option"
              onMouseMove={() => setActive(i)}
              onClick={choice.open}
            >
              <Icon name={choice.icon} small />
              <bdi className="min-w-0 break-words">{choice.label}</bdi>
            </li>
          ))}
        </ul>
        {choices.length === 0 && (
          <p role="status" className="ws-body-sm ws-muted">
            {words.none}
          </p>
        )}
      </form>
    </Dialog>
  );
}
