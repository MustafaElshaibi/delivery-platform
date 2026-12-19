import { useQuery } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Alert, Card, FIN } from '../../components/finance';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { finPostingRules } from '../../server/finance.functions';

export const Route = createFileRoute('/_authed/finance/posting-rules')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'accounting.read')) throw redirect({ to: '/' });
  },
  component: PostingRulesPage,
});

function PostingRulesPage() {
  const t = useT();
  const describe = useDescribeError();
  const fetchFn = useServerFn(finPostingRules);
  const q = useQuery({ queryKey: [FIN, 'posting-rules'], queryFn: () => fetchFn() });
  if (q.isPending) return <p className="text-sm text-slate-500">{t.finance.common.loading}</p>;
  if (!q.data?.ok)
    return <Alert>{q.data ? describe(q.data.error) : t.finance.common.notFound}</Alert>;
  const rules = q.data.value;
  return (
    <Card title={t.finance.postingRules.title}>
      <p className="mb-3 text-sm text-slate-600">{t.finance.postingRules.intro}</p>
      {rules.length === 0 ? (
        <p className="text-sm text-slate-500">{t.finance.postingRules.empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="rules-table">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2 text-start font-medium">{t.finance.postingRules.key}</th>
                <th className="py-2 text-start font-medium">{t.finance.postingRules.version}</th>
                <th className="py-2 text-start font-medium">{t.finance.postingRules.review}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rules.map((r) => (
                <tr key={`${r.key}:${r.version}`}>
                  <td className="py-2">
                    <bdi dir="ltr">{r.key}</bdi>
                  </td>
                  <td className="py-2">
                    {r.version}
                    {r.current ? ` · ${t.finance.postingRules.current}` : ''}
                  </td>
                  <td className="py-2">
                    {r.review.status === 'ACCOUNTING_APPROVED'
                      ? t.finance.postingRules.approved
                      : t.finance.postingRules.development}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
