import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, Loading, TextField } from '../../components/ui';
import { useFormatTime } from '../../components/support';
import { ListField } from '../../components/choices';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import {
  failedJobDetail,
  failedJobs,
  failedJobTypes,
  retryFailedJob,
} from '../../server/failed-jobs.functions';

export const Route = createFileRoute('/_authed/failed-jobs')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'operations.failed_jobs')) throw redirect({ to: '/' });
  },
  component: FailedJobsPage,
});

function FailedJobsPage() {
  const formatTime = useFormatTime();
  const texts = useT();
  const t = texts.failedJobs;
  const describe = useDescribeError();
  const listFn = useServerFn(failedJobs);
  const typesFn = useServerFn(failedJobTypes);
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
  const types = useQuery({ queryKey: ['failed-jobs', 'types'], queryFn: () => typesFn() });
  const retry = useMutation({
    mutationFn: (jobId: string) => retryFn({ data: { jobId, reason } }),
    onSuccess: (result) => {
      if (result.ok) void client.invalidateQueries({ queryKey: ['failed-jobs'] });
    },
  });
  const page = list.data?.ok ? list.data.value : undefined;
  return (
    <div className="space-y-6">
      <h1 className="ws-title-lg">{t.title}</h1>
      <p className="ws-body-sm text-text-muted">{t.intro}</p>
      <Card>
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <ListField
            label={t.eventType}
            empty={texts.choices.all}
            data-testid="failed-event-type"
            options={(types.data?.ok ? types.data.value : []).map((x) => ({
              id: x.eventType,
              name: x.eventType,
              detail: String(x.count),
            }))}
            value={eventType || undefined}
            onChange={(id) => {
              setEventType(id ?? '');
              setOffset(0);
            }}
          />
          <TextField
            label={t.reason}
            hint={t.reasonHint}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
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
        {list.isPending && !list.isError && <Loading shape="table">{texts.common.loading}</Loading>}
        <div className="overflow-x-auto">
          <table className="ws-table">
            <thead>
              <tr>
                <th>{t.eventType}</th>
                <th>{t.attempts}</th>
                <th>{t.created}</th>
                <th>{t.action}</th>
              </tr>
            </thead>
            <tbody>
              {page?.items.map((job) => (
                <tr key={job.id} className="border-t">
                  <td>
                    {job.eventType}
                    <div className="font-mono ws-caption">{job.id}</div>
                  </td>
                  <td>{job.attempts}</td>
                  <td>{formatTime(job.createdAt)}</td>
                  <td>
                    <Button size="sm" variant="ghost" onClick={() => setSelectedId(job.id)}>
                      {t.details}
                    </Button>
                    <Button
                      size="sm"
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
        {page?.items.length === 0 && <p className="py-4 ws-body-sm">{t.empty}</p>}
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
