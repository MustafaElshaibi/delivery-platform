import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { LedgerReports } from '../../components/ledger-reports';
import { PageHead } from '../../components/ui';
import { useT } from '../../i18n/i18n';
import { ledgerReportSearch } from '../../lib/finance-reports';
import { hasPermission } from '../../lib/permissions';

export const Route = createFileRoute('/_authed/ledger-reports')({
  // Navigation UX only: the API refuses every call without accounting.read.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'accounting.read')) throw redirect({ to: '/' });
  },
  validateSearch: ledgerReportSearch,
  component: LedgerReportsPage,
});

const REPORTS = [
  'account',
  'merchant',
  'courier',
  'custody',
  'receivables',
  'payables',
  'suspense',
] as const;

function LedgerReportsPage() {
  const words = useT().reportFiles.ledger;
  const navigate = useNavigate({ from: Route.fullPath });
  const { profile } = Route.useRouteContext();
  return (
    <div className="space-y-5">
      <PageHead title={words.title} intro={words.intro} />
      <LedgerReports
        reports={REPORTS}
        search={Route.useSearch()}
        onChange={(change) =>
          void navigate({ search: (now) => ({ ...now, ...change }), replace: true })
        }
        canDesign={hasPermission(profile, 'branding.manage')}
      />
    </div>
  );
}
