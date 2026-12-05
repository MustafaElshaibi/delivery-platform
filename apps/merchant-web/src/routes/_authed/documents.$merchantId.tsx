import { createFileRoute, Link } from '@tanstack/react-router';
import { DocumentsCard } from '../../components/documents-card';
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
      <Link to="/" className="text-sm underline">
        {t.branch.back}
      </Link>
      <h1 className="text-2xl font-semibold">{membership?.merchantName}</h1>
      <DocumentsCard
        merchantId={merchantId}
        readOnly={['SUSPENDED', 'REJECTED'].includes(membership?.merchantStatus ?? '')}
      />
    </div>
  );
}
