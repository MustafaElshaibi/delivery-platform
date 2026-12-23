import { createFileRoute } from '@tanstack/react-router';
import { DocumentsCard } from '../../components/documents-card';
import { PageHead } from '../../components/ui';
import { useT } from '../../i18n/i18n';
import { useMemberships } from '../../lib/branch';

/** Owners manage the merchant's verification documents. The API refuses everyone else (403). */
export const Route = createFileRoute('/_authed/documents/$merchantId')({
  component: DocumentsPage,
});

function DocumentsPage() {
  const t = useT();
  const { merchantId } = Route.useParams();
  const memberships = useMemberships();
  const membership = memberships.data?.ok
    ? memberships.data.value.find((m) => m.merchantId === merchantId)
    : undefined;
  return (
    <div className="space-y-6">
      <PageHead back={{ to: '/', label: t.branch.back }} title={membership?.merchantName} />
      <DocumentsCard
        merchantId={merchantId}
        readOnly={['SUSPENDED', 'REJECTED'].includes(membership?.merchantStatus ?? '')}
      />
    </div>
  );
}
