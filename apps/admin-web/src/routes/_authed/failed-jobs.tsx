import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { failedJobDetail, failedJobs, retryFailedJob } from '../../server/failed-jobs.functions';

export const Route = createFileRoute('/_authed/failed-jobs')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'operations.failed_jobs')) throw redirect({ to: '/' });
  },
  component: FailedJobsPage,
});

function FailedJobsPage() {
  const t = useT().failedJobs;
  const describe = useDescribeError();
  const listFn = useServerFn(failedJobs);
  const retryFn = useServerFn(retryFailedJob);
  const detailFn = useServerFn(failedJobDetail);
  const client = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [eventType, setEventType] = useState('');
  const [reason, setReason] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const detail = useQuery({
    queryKey: ['failed-job', selectedId],
    queryFn: () => detailFn({ data: { jobId: selectedId! } }),
    enabled: selectedId !== null,
  });
  const list = useQuery({
    queryKey: ['failed-jobs', offset, eventType],
    queryFn: () => listFn({ data: { offset, eventType: eventType || undefined } }),
  });
  const retry = useMutation({
    mutationFn: (jobId: string) => retryFn({ data: { jobId, reason } }),
    onSuccess: (result) => {
      if (result.ok) void client.invalidateQueries({ queryKey: ['failed-jobs'] });
    },
  });
  const page = list.data?.ok ? list.data.value : undefined;
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.title}</h1>
      <p className="text-sm text-slate-600">{t.intro}</p>
      <Card>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label={t.eventType}
            value={eventType}
            onChange={(e) => {
              setEventType(e.target.value);
              setOffset(0);
            }}
          />
          <TextField label={t.reason} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      </Card>
      {list.data && !list.data.ok && <Alert>{describe(list.data.error)}</Alert>}
      {retry.data && !retry.data.ok && <Alert>{describe(retry.data.error)}</Alert>}
      {detail.data && !detail.data.ok && <Alert>{describe(detail.data.error)}</Alert>}
      {detail.data?.ok && (
        <Card title={t.details}>
          <p>
            {t.eventType}: {detail.data.value.eventType}
          </p>
          <p>
            {t.attempts}: {detail.data.value.attempts}
          </p>
          <p>
            {t.error}: {detail.data.value.lastError ?? '—'}
          </p>
        </Card>
      )}
      <Card title={t.title}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="text-start">{t.eventType}</th>
                <th className="text-start">{t.attempts}</th>
                <th className="text-start">{t.created}</th>
                <th className="text-start">{t.action}</th>
              </tr>
            </thead>
            <tbody>
              {page?.items.map((job) => (
                <tr key={job.id} className="border-t">
                  <td className="py-2">
                    {job.eventType}
                    <div className="font-mono text-xs">{job.id}</div>
                  </td>
                  <td>{job.attempts}</td>
                  <td>{new Date(job.createdAt).toLocaleString()}</td>
                  <td>
                    <Button variant="ghost" onClick={() => setSelectedId(job.id)}>
                      {t.details}
                    </Button>
                    <Button
                      disabled={reason.trim().length < 3 || retry.isPending}
                      onClick={() => retry.mutate(job.id)}
                    >
                      {t.retry}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {page?.items.length === 0 && <p className="py-4 text-sm">{t.empty}</p>}
        <div className="mt-4 flex gap-3">
          <Button
            variant="ghost"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - 20))}
          >
            {t.previous}
          </Button>
          <Button
            variant="ghost"
            disabled={!page || offset + page.limit >= page.total}
            onClick={() => setOffset(offset + 20)}
          >
            {t.next}
          </Button>
        </div>
      </Card>
    </div>
  );
}
