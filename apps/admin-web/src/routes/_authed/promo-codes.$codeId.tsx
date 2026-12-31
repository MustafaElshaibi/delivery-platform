import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  Action,
  LimitsMissing,
  useLimits,
  useMarkets,
  useTerms,
} from '../../components/promotions';
import { Alert, BackLink, Card, Loading, Notice, StatusTag } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { moneyText } from '../../lib/finance';
import { hasPermission } from '../../lib/permissions';
import { canRaise, positiveMinor } from '../../lib/promotions';
import { askStepUp } from '../../lib/step-up';
import {
  actOnPromoCode,
  getPromoCode,
  raisePromoCodeBudget,
} from '../../server/promotions.functions';

/** One promo code (ADR-0048): its terms, its use per store, and what may be done with it. */
export const Route = createFileRoute('/_authed/promo-codes/$codeId')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'promotions.read')) throw redirect({ to: '/' });
  },
  component: PromoCodePage,
});

/** Chosen stores where this code cannot work now (D-074b). A warning, not a block. */
function OwnCourierStores({
  stores,
}: {
  stores: readonly { storeId: string; storeName: string | null }[] | undefined;
}) {
  const t = useT();
  if (!stores?.length) return null;
  return (
    <div className="ws-banner ws-banner--warning" data-testid="own-courier-stores">
      <p className="ws-body-sm">
        {t.promotions.ownCourierStores(stores.map((s) => s.storeName ?? s.storeId).join(', '))}
      </p>
    </div>
  );
}

type Move = 'activate' | 'resume' | 'pause' | 'end';

function PromoCodePage() {
  const t = useT();
  const describe = useDescribeError();
  const { codeId } = Route.useParams();
  const { profile } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const markets = useMarkets(profile);
  const getFn = useServerFn(getPromoCode);
  const actFn = useServerFn(actOnPromoCode);
  const raiseFn = useServerFn(raisePromoCodeBudget);
  const terms = useTerms();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [round, setRound] = useState(0);
  const key = ['admin-promo-code', codeId];
  const code = useQuery({ queryKey: key, queryFn: () => getFn({ data: { codeId } }) });
  const limits = useLimits(code.data?.ok ? code.data.value.marketId : undefined);
  const act = useMutation({
    mutationFn: (input: {
      action: Move | 'raise';
      reason: string;
      expectedVersion: number;
      budgetMinor?: string;
    }) => {
      const { action, budgetMinor, ...body } = input;
      return action === 'raise'
        ? raiseFn({ data: { codeId, ...body, budgetMinor: budgetMinor! } })
        : actFn({ data: { codeId, action, ...body } });
    },
    onSuccess: async (result) => {
      askStepUp(result);
      setMessage(
        result.ok
          ? { ok: true, text: t.promotions.done }
          : {
              ok: false,
              text:
                result.error.code === 'VERSION_CONFLICT'
                  ? t.promotions.changed
                  : result.error.code === 'FOUR_EYES_REQUIRED'
                    ? t.promotions.fourEyes
                    : describe(result.error),
            },
      );
      // Closes the confirmation after success; after a refusal the typed reason stays.
      if (result.ok) setRound((n) => n + 1);
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });

  if (code.isPending) return <Loading shape="table">{t.common.loading}</Loading>;
  if (code.isError || !code.data.ok) {
    return (
      <Alert>{code.data && !code.data.ok ? describe(code.data.error) : t.promotions.failed}</Alert>
    );
  }
  const c = code.data.value;
  const market = markets.find((m) => m.id === c.marketId);
  const words = terms(c, market);
  const approves = hasPermission(profile, 'promotions.approve');
  const manages = hasPermission(profile, 'promotions.manage');
  const own = limits?.value?.ownApprovalMaxBudget as { amountMinor: string } | undefined;
  const moves: Move[] = [
    approves && c.status === 'DRAFT' ? ('activate' as const) : null,
    approves && c.status === 'PAUSED' ? ('resume' as const) : null,
    manages && c.status === 'ACTIVE' ? ('pause' as const) : null,
    manages && c.status !== 'ENDED' ? ('end' as const) : null,
  ].filter((m): m is Move => m !== null);

  return (
    <div className="space-y-6">
      <BackLink to="/promo-codes" label={t.promotions.codesTitle} />
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-mono ws-title-lg" dir="ltr">
          {c.code}
        </h1>
        <span data-testid="code-status">
          <StatusTag status={c.status}>{t.promotions.status[c.status] ?? c.status}</StatusTag>
        </span>
        <bdi className="text-text-muted">{c.name}</bdi>
      </div>
      {limits && !(limits.value?.maxCodeBudget && own) && (
        <LimitsMissing marketId={c.marketId} text={t.promotions.limitsMissing} />
      )}
      <p className="max-w-3xl ws-body-sm text-text-muted" data-testid="never-own-couriers">
        {t.promotions.neverOwnCouriers}
      </p>
      <OwnCourierStores stores={c.ownCourierStores} />
      {message && (message.ok ? <Notice>{message.text}</Notice> : <Alert>{message.text}</Alert>)}
      <Card>
        <dl className="grid gap-x-6 gap-y-2 ws-body-sm md:grid-cols-[max-content_1fr]">
          <dt className="text-text-muted">{t.promotions.discount}</dt>
          <dd>{[words.discount, ...words.conditions].join(' · ')}</dd>
          <dt className="text-text-muted">{t.promotions.period}</dt>
          <dd>
            <bdi>{words.period}</bdi> ({market?.timeZone ?? 'UTC'})
          </dd>
          <dt className="text-text-muted">{t.promotions.budget}</dt>
          <dd data-testid="code-budget">
            <bdi>{words.money(c.budgetMinor ?? '0')}</bdi>
          </dd>
          <dt className="text-text-muted">{t.promotions.reserved}</dt>
          <dd>
            <bdi>{words.money(c.reservedMinor)}</bdi>
          </dd>
          <dt className="text-text-muted">{t.promotions.spent}</dt>
          <dd>
            <bdi>{words.money(c.spentMinor)}</bdi>
          </dd>
        </dl>
      </Card>
      {c.status !== 'ENDED' && (approves || manages) && (
        <Card>
          {own && (
            <p className="mb-3 ws-body-sm text-text-muted" data-testid="approver-rule">
              {t.promotions.approverRule(moneyText(own.amountMinor, c.currency, market?.exponent))}
            </p>
          )}
          <div className="flex flex-wrap gap-2" key={round}>
            {moves.map((move) => (
              <Action
                key={move}
                id={move}
                label={t.promotions.actions[move]}
                help={t.promotions.help[move]}
                danger={move === 'end'}
                busy={act.isPending}
                onConfirm={({ reason }) =>
                  act.mutate({ action: move, reason, expectedVersion: c.version })
                }
              />
            ))}
            {approves && canRaise(c.budgetMinor, own?.amountMinor) && (
              <Action
                id="raise"
                label={t.promotions.actions.raise}
                help={t.promotions.help.raise}
                busy={act.isPending}
                budgetLabel={t.promotions.newBudget(c.currency)}
                onConfirm={({ reason, budget }) => {
                  const budgetMinor = market && positiveMinor(budget, market.exponent);
                  if (!budgetMinor) return t.promotions.field.amount;
                  act.mutate({
                    action: 'raise',
                    reason,
                    budgetMinor,
                    expectedVersion: c.version,
                  });
                }}
              />
            )}
          </div>
        </Card>
      )}
      <Card title={t.promotions.storeUse}>
        <p className="mb-3 ws-body-sm text-text-muted">{t.promotions.storeUseWhy}</p>
        {c.stores.length === 0 ? (
          <p className="ws-body-sm text-text-muted">{t.promotions.noUse}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="ws-table" data-testid="store-use">
              <thead>
                <tr>
                  <th>{t.promotions.store}</th>
                  <th>{t.promotions.uses}</th>
                  <th>{t.promotions.reserved}</th>
                  <th>{t.promotions.spent}</th>
                </tr>
              </thead>
              <tbody>
                {c.stores.map((s) => (
                  <tr key={s.storeId}>
                    <td>
                      <bdi>{s.storeName ?? s.storeId}</bdi>
                    </td>
                    <td>{s.uses}</td>
                    <td>
                      <bdi>{words.money(s.reservedMinor)}</bdi>
                    </td>
                    <td>
                      <bdi>{words.money(s.spentMinor)}</bdi>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
