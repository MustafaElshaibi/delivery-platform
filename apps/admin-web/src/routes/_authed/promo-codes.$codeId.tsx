import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  Action,
  LimitsMissing,
  useLimits,
  useMarkets,
  useTerms,
} from '../../components/promotions';
import { Alert, Card } from '../../components/ui';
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

  if (code.isPending) return <p className="text-sm text-slate-500">{t.common.loading}</p>;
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
      <Link to="/promo-codes" className="text-sm underline">
        {t.promotions.codesTitle}
      </Link>
      <div className="flex flex-wrap items-baseline gap-4">
        <h1 className="font-mono text-2xl font-semibold" dir="ltr">
          {c.code}
        </h1>
        <span data-testid="code-status">{t.promotions.status[c.status] ?? c.status}</span>
        <bdi className="text-slate-600">{c.name}</bdi>
      </div>
      {limits && !(limits.value?.maxCodeBudget && own) && (
        <LimitsMissing marketId={c.marketId} text={t.promotions.limitsMissing} />
      )}
      {message &&
        (message.ok ? (
          <p role="status" className="text-sm text-green-700">
            {message.text}
          </p>
        ) : (
          <Alert>{message.text}</Alert>
        ))}
      <Card>
        <dl className="grid gap-x-6 gap-y-2 text-sm md:grid-cols-[max-content_1fr]">
          <dt className="text-slate-500">{t.promotions.discount}</dt>
          <dd>{[words.discount, ...words.conditions].join(' · ')}</dd>
          <dt className="text-slate-500">{t.promotions.period}</dt>
          <dd>
            <bdi>{words.period}</bdi> ({market?.timeZone ?? 'UTC'})
          </dd>
          <dt className="text-slate-500">{t.promotions.budget}</dt>
          <dd data-testid="code-budget">
            <bdi>{words.money(c.budgetMinor ?? '0')}</bdi>
          </dd>
          <dt className="text-slate-500">{t.promotions.reserved}</dt>
          <dd>
            <bdi>{words.money(c.reservedMinor)}</bdi>
          </dd>
          <dt className="text-slate-500">{t.promotions.spent}</dt>
          <dd>
            <bdi>{words.money(c.spentMinor)}</bdi>
          </dd>
        </dl>
      </Card>
      {c.status !== 'ENDED' && (approves || manages) && (
        <Card>
          {own && (
            <p className="mb-3 text-sm text-slate-600" data-testid="approver-rule">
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
        <p className="mb-3 text-sm text-slate-600">{t.promotions.storeUseWhy}</p>
        {c.stores.length === 0 ? (
          <p className="text-sm text-slate-500">{t.promotions.noUse}</p>
        ) : (
          <table className="w-full text-sm" data-testid="store-use">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1 text-start">{t.promotions.store}</th>
                <th className="text-start">{t.promotions.uses}</th>
                <th className="text-start">{t.promotions.reserved}</th>
                <th className="text-start">{t.promotions.spent}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {c.stores.map((s) => (
                <tr key={s.storeId}>
                  <td className="py-2">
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
        )}
      </Card>
    </div>
  );
}
