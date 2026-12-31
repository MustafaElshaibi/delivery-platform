import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { z } from '../../lib/zod';
import { Card, MarketSelect, Money, useFinReport, useMarketChoice } from '../../components/finance';
import { Icon } from '../../components/icon';
import { Alert, Loading } from '../../components/ui';
import { useT } from '../../i18n/i18n';
import { debtStateIcon } from '../../lib/finance';
import { hasPermission } from '../../lib/permissions';
import { finStoreDebts } from '../../server/finance.functions';

/** Who owes the platform in a market, against the store debt limit (D-074). */
export const Route = createFileRoute('/_authed/finance/store-debts')({
  validateSearch: z.object({ marketId: z.uuid().optional() }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'settlements.read')) throw redirect({ to: '/' });
  },
  component: StoreDebtsPage,
});

function StoreDebtsPage() {
  const t = useT();
  const { marketId } = useMarketChoice(Route.useSearch().marketId);
  const navigate = useNavigate({ from: Route.fullPath });
  const fetchFn = useServerFn(finStoreDebts);
  const report = useFinReport(
    ['store-debts', marketId],
    () => fetchFn({ data: { marketId: marketId! } }),
    Boolean(marketId),
  );
  const list = report.data;
  const texts = t.finance.storeDebts;
  return (
    <div className="space-y-5">
      <Card title={texts.title}>
        <MarketSelect
          value={marketId}
          onChange={(id) => void navigate({ search: { marketId: id } })}
        />
      </Card>
      {report.error && <Alert>{report.error}</Alert>}
      {report.loading && <Loading shape="table">{t.finance.common.loading}</Loading>}
      {list && (
        <Card>
          {list.marketLimitMinor === null && (
            <p className="mb-3 ws-body-sm text-text-muted" data-testid="no-limit">
              {texts.noLimit}
            </p>
          )}
          {list.items.length === 0 ? (
            <p className="ws-body-sm text-text-muted">{texts.empty}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="ws-table" data-testid="store-debts-table">
                <thead>
                  <tr>
                    <th>{texts.store}</th>
                    <th className="ws-end">{texts.debt}</th>
                    <th className="ws-end">{texts.limit}</th>
                    <th>{texts.state}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.items.map((s) => (
                    <tr key={s.merchantId} data-testid={`debtor-${s.merchantId}`}>
                      <td>
                        <bdi>{s.name}</bdi>
                        {!s.usesOwnCouriers && (
                          <span className="block ws-caption text-text-muted">
                            {texts.noOwnCouriers}
                          </span>
                        )}
                      </td>
                      <td className="ws-end whitespace-nowrap">
                        <Money
                          minor={s.debtMinor}
                          currency={list.currency}
                          exponent={list.exponent}
                        />
                      </td>
                      <td className="ws-end whitespace-nowrap">
                        {s.limitMinor === null ? (
                          '—'
                        ) : (
                          <Money
                            minor={s.limitMinor}
                            currency={list.currency}
                            exponent={list.exponent}
                          />
                        )}
                        {s.limitScope === 'MERCHANT' && (
                          <span className="block ws-caption text-text-muted">{texts.ownLimit}</span>
                        )}
                      </td>
                      <td data-testid="debt-state" data-status={s.state}>
                        <span
                          className={`inline-flex items-center gap-1 ${
                            s.state === 'OVER' || s.state === 'WARNING'
                              ? 'font-medium text-warning'
                              : ''
                          }`}
                        >
                          <Icon name={debtStateIcon(s.state)} small />
                          {texts.states[s.state] ?? s.state}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {list.total > list.items.length && (
            <p className="mt-3 ws-caption text-text-muted">
              {texts.shown(list.items.length, list.total)}
            </p>
          )}
        </Card>
      )}
    </div>
  );
}
