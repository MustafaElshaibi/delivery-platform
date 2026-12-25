import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import { searchCustomers } from '../server/directory.functions';
import { useKeptState } from './kept-state';
import { Alert, Button, Loading, TextField } from './ui';

/**
 * Finds an account by what staff are told on the phone. Customers here; couriers and staff are
 * found in their own lists, which open the same page (T-WEB-018).
 */
export function AccountSearch() {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const searchFn = useServerFn(searchCustomers);
  const [q, setQ] = useKeptState('account-search', '');
  const [text, setText] = useState(q);
  const found = useQuery({
    queryKey: ['customer-directory', 'accounts', q],
    queryFn: () => searchFn({ data: { q } }),
    enabled: q !== '',
    staleTime: 0,
  });
  const rows = found.data?.ok ? found.data.value.items : [];
  return (
    <div className="space-y-3">
      <form
        className="flex flex-wrap items-end gap-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setQ(text.trim());
        }}
      >
        <div className="min-w-64 flex-1">
          <TextField
            label={t.directory.customerSearch}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={!hydrated}>
          {t.directory.search}
        </Button>
      </form>
      {q !== '' && found.isPending && !found.isError && <Loading>{t.common.loading}</Loading>}
      {found.data && !found.data.ok && <Alert>{describe(found.data.error)}</Alert>}
      {found.data?.ok && rows.length === 0 && (
        <p className="ws-body-sm ws-muted">{t.directory.none}</p>
      )}
      {rows.length > 0 && (
        <ul className="divide-y divide-border" data-testid="accounts-found">
          {rows.map((c) => (
            <li key={c.userId} className="flex flex-wrap items-center gap-x-4 py-2 ws-body-sm">
              <Link to="/users" search={{ id: c.userId }} className="link">
                {c.displayName || t.couriers.unnamed}
              </Link>
              <bdi dir="ltr" className="font-mono ws-muted">
                {c.phoneMasked ?? '—'}
              </bdi>
            </li>
          ))}
        </ul>
      )}
      {found.data?.ok && found.data.value.nextCursor && (
        <p className="ws-body-sm ws-muted">{t.users.manyFound}</p>
      )}
    </div>
  );
}
