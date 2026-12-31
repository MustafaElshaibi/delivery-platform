import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { useHydrated } from '../lib/use-hydrated';
import {
  attachEvidence,
  evidenceLink,
  type IncidentEvidence,
  listEvidence,
  startIncidentUpload,
  supersedeEvidence,
} from '../server/evidence.functions';
import { completeUpload, DOCUMENT_FILE_TYPES, DOCUMENT_MAX_BYTES } from '../server/files.functions';
import { Alert, Button, Loading, TextField } from './ui';

const evidenceKey = (incidentId: string) => ['admin-incident-evidence', incidentId];

/**
 * The photos and PDF of one incident (T-DELIVERY-014), loaded when opened. `canAttach` follows
 * deliveries.manage; the API refuses otherwise. A wrong file is marked with a reason and stays.
 */
export function IncidentEvidencePanel({
  incidentId,
  canAttach,
}: {
  incidentId: string;
  canAttach: boolean;
}) {
  const t = useT();
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2" data-testid={`evidence-${incidentId}`}>
      <Button variant="ghost" disabled={!hydrated} onClick={() => setOpen(!open)}>
        {open ? t.incidentEvidence.hide : t.incidentEvidence.show}
      </Button>
      {open && <EvidenceList incidentId={incidentId} canAttach={canAttach} />}
    </div>
  );
}

function EvidenceList({ incidentId, canAttach }: { incidentId: string; canAttach: boolean }) {
  const t = useT();
  const describe = useDescribeError();
  const listFn = useServerFn(listEvidence);
  const list = useQuery({
    queryKey: evidenceKey(incidentId),
    queryFn: () => listFn({ data: { incidentId } }),
    staleTime: 0,
  });
  if (list.isPending) return <Loading>{t.common.loading}</Loading>;
  if (list.data && !list.data.ok) return <Alert>{describe(list.data.error)}</Alert>;
  const rows = list.data?.ok ? list.data.value : [];
  return (
    <div className="space-y-3 rounded-control bg-surface-sunken p-3">
      {rows.length === 0 && <p className="ws-body-sm text-text-muted">{t.incidentEvidence.none}</p>}
      {rows.length > 0 && (
        <ul className="divide-y divide-border">
          {rows.map((e) => (
            <EvidenceRow key={e.id} evidence={e} canAttach={canAttach} />
          ))}
        </ul>
      )}
      {canAttach && <AttachForm incidentId={incidentId} />}
    </div>
  );
}

function EvidenceRow({
  evidence: e,
  canAttach,
}: {
  evidence: IncidentEvidence;
  canAttach: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const linkFn = useServerFn(evidenceLink);
  const supersedeFn = useServerFn(supersedeEvidence);
  const [reason, setReason] = useState('');
  const [marking, setMarking] = useState(false);
  const ids = { incidentId: e.incidentId, evidenceId: e.id };
  const view = useMutation({
    meta: { quiet: true },
    mutationFn: () => linkFn({ data: ids }),
    onSuccess: (result) => {
      if (result.ok) window.open(result.value.url, '_blank', 'noopener,noreferrer');
    },
  });
  const supersede = useMutation({
    mutationFn: () => supersedeFn({ data: { ...ids, reason } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: evidenceKey(e.incidentId) }),
  });
  const when = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(e.createdAt));
  return (
    <li className="space-y-1 py-2 ws-body-sm">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <bdi className="font-medium">{e.fileName ?? e.contentType}</bdi>
        <span className="ws-caption text-text-muted">
          {e.uploader === 'COURIER' ? t.incidentEvidence.byCourier : t.incidentEvidence.byStaff} ·{' '}
          {when}
        </span>
        <button type="button" className="link" onClick={() => view.mutate()}>
          {t.incidentEvidence.open}
        </button>
        {canAttach && !e.supersededAt && (
          <button type="button" className="link" onClick={() => setMarking(!marking)}>
            {t.incidentEvidence.markWrong}
          </button>
        )}
      </div>
      {e.note && <p className="text-text-muted">“{e.note}”</p>}
      {e.supersededAt && (
        <p className="text-warning">{t.incidentEvidence.wrong(e.supersedeReason ?? '')}</p>
      )}
      {marking && !e.supersededAt && (
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            label={t.incidentEvidence.reason}
            value={reason}
            onChange={(ev) => setReason(ev.target.value)}
          />
          <Button
            disabled={supersede.isPending || reason.trim().length < 3}
            onClick={() => supersede.mutate()}
          >
            {t.incidentEvidence.confirmWrong}
          </Button>
        </div>
      )}
      {view.data && !view.data.ok && <Alert>{describe(view.data.error)}</Alert>}
      {supersede.data && !supersede.data.ok && <Alert>{describe(supersede.data.error)}</Alert>}
    </li>
  );
}

function AttachForm({ incidentId }: { incidentId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const startFn = useServerFn(startIncidentUpload);
  const completeFn = useServerFn(completeUpload);
  const attachFn = useServerFn(attachEvidence);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pick = async (file: File) => {
    setError('');
    const type = DOCUMENT_FILE_TYPES.find((x) => x === file.type);
    if (!type || file.size > DOCUMENT_MAX_BYTES) return setError(t.incidentEvidence.rules);
    setBusy(true);
    try {
      const ticket = await startFn({
        data: { contentType: type, sizeBytes: file.size, fileName: file.name.slice(0, 255) },
      });
      if (!ticket.ok) return setError(describe(ticket.error));
      const put = await fetch(ticket.value.uploadUrl, {
        method: 'PUT',
        body: file,
        headers: { 'Content-Type': type },
      });
      if (!put.ok) return setError(t.incidentEvidence.failed);
      const done = await completeFn({ data: { fileId: ticket.value.fileId } });
      if (!done.ok) return setError(describe(done.error));
      const attached = await attachFn({ data: { incidentId, fileId: ticket.value.fileId } });
      if (!attached.ok) return setError(describe(attached.error));
      await queryClient.invalidateQueries({ queryKey: evidenceKey(incidentId) });
    } catch {
      setError(t.incidentEvidence.failed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1 ws-body-sm">
      <label className="link block cursor-pointer">
        {busy ? t.incidentEvidence.uploading : t.incidentEvidence.attach}
        <input
          type="file"
          className="sr-only"
          data-testid="incident-evidence-input"
          aria-label={t.incidentEvidence.attach}
          accept={DOCUMENT_FILE_TYPES.join(',')}
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void pick(file);
            e.target.value = '';
          }}
        />
      </label>
      <p className="ws-caption text-text-muted">{t.incidentEvidence.rules}</p>
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
