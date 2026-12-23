import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { DocumentsCard } from '../../components/documents-card';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { hasPermission } from '../../lib/permissions';
import { storeTypeName } from '../../lib/store-types';
import { useHydrated } from '../../lib/use-hydrated';
import { getApplication } from '../../server/merchant-applications.functions';
import { setMerchantStatus } from '../../server/merchants.functions';

export const Route = createFileRoute('/_authed/applications/$applicationId')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'merchants.manage')) throw redirect({ to: '/' });
  },
  component: ApplicationPage,
});

function ApplicationPage() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const { applicationId } = Route.useParams();
  const getFn = useServerFn(getApplication);
  const statusFn = useServerFn(setMerchantStatus);
  const key = ['admin-application', applicationId];
  const application = useQuery({
    queryKey: key,
    queryFn: () => getFn({ data: { applicationId } }),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const [reason, setReason] = useState('');
  const decide = useMutation({
    mutationFn: (input: { merchantId: string; status: 'ACTIVE' | 'REJECTED' }) =>
      statusFn({ data: { ...input, reason } }),
    // Read again either way: a colleague may have decided first.
    onSuccess: async (r) => {
      if (r.ok) setReason('');
      await refresh();
    },
  });

  if (application.isPending) return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  if (application.isError) return <Alert>{t.applications.loadFailed}</Alert>;
  if (!application.data.ok) return <Alert>{describe(application.data.error)}</Alert>;
  const a = application.data.application;
  const when = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const rows: [string, React.ReactNode][] = [
    [t.applications.applicant, <bdi key="n">{a.applicantName}</bdi>],
    [
      t.applications.applicantPhone,
      <bdi key="p" dir="ltr">
        {a.applicantPhone}
      </bdi>,
    ],
    [t.merchant.kind, storeTypeName(a.storeType, locale)],
    [t.applications.city, locale === 'ar' ? a.cityNameAr : a.cityNameEn],
    [t.applications.address, <bdi key="a">{a.addressText}</bdi>],
    [
      t.applications.position,
      <bdi key="l" dir="ltr">
        {a.location.lat.toFixed(5)}, {a.location.lng.toFixed(5)}
      </bdi>,
    ],
    [
      t.applications.storePhone,
      <bdi key="s" dir="ltr">
        {a.phone ?? '—'}
      </bdi>,
    ],
    [t.applications.note, <bdi key="t">{a.note ?? '—'}</bdi>],
    [t.applications.submitted, when.format(new Date(a.submittedAt))],
  ];

  return (
    <div className="space-y-6">
      <Link to="/applications" className="text-sm underline">
        {t.applications.back}
      </Link>
      <h1 className="text-2xl font-semibold">
        <bdi>{a.name}</bdi>
        {a.nameAr && (
          <bdi dir="rtl" className="ms-3 text-slate-500">
            {a.nameAr}
          </bdi>
        )}
      </h1>

      <Card>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-slate-500">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-sm">
          <Link
            to="/merchants/$merchantId"
            params={{ merchantId: a.merchantId }}
            className="underline"
          >
            {t.applications.openMerchant}
          </Link>
        </p>
      </Card>

      <Card title={t.applications.decision}>
        <p className="mb-3 text-sm">
          <strong data-testid="application-status" data-status={a.state}>
            {t.applications.state[a.state] ?? a.state}
          </strong>
          {a.decisionReason && (
            <span className="ms-2 text-slate-500">
              (<bdi>{a.decisionReason}</bdi>
              {a.decidedByName && <>, {a.decidedByName}</>})
            </span>
          )}
        </p>
        {decide.data && !decide.data.ok && <Alert>{describe(decide.data.error)}</Alert>}
        {a.documents.length > 0 && (
          <ul className="mb-3 text-sm" data-testid="required-documents">
            {a.documents.map((d) => (
              <li key={d.type}>
                {t.documents.type[d.type as keyof typeof t.documents.type]}:{' '}
                {d.status === 'MISSING'
                  ? t.applications.missing
                  : t.documents.status[d.status as keyof typeof t.documents.status]}
              </li>
            ))}
          </ul>
        )}
        {a.state === 'PENDING_REVIEW' && (
          <div className="flex items-end gap-3">
            <div className="flex-1">
              <TextField
                label={t.merchant.auditReason}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <p className="mt-1 text-xs text-slate-500">{t.applications.reasonShown}</p>
            </div>
            <Button
              disabled={!hydrated || decide.isPending || reason.trim().length < 3}
              onClick={() => decide.mutate({ merchantId: a.merchantId, status: 'ACTIVE' })}
            >
              {t.merchant.approve}
            </Button>
            <Button
              variant="danger"
              disabled={!hydrated || decide.isPending || reason.trim().length < 3}
              onClick={() => decide.mutate({ merchantId: a.merchantId, status: 'REJECTED' })}
            >
              {t.merchant.reject}
            </Button>
          </div>
        )}
      </Card>

      <DocumentsCard
        merchantId={a.merchantId}
        readOnly={a.state === 'REJECTED' || a.state === 'CLOSED'}
        onBranchesPaused={refresh}
      />
    </div>
  );
}
