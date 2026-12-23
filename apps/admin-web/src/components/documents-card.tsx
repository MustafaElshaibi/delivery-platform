import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { useHydrated } from '../lib/use-hydrated';
import {
  addDocument,
  completeUpload,
  DOCUMENT_FILE_TYPES,
  DOCUMENT_MAX_BYTES,
  DOCUMENT_TYPES,
  type DocumentType,
  documentLink,
  listDocuments,
  reviewDocument,
  startDocumentUpload,
  withdrawDocument,
} from '../server/files.functions';
import { Alert, Button, Card, TextField } from './ui';

type FileContentType = (typeof DOCUMENT_FILE_TYPES)[number];

/** Verification documents of one merchant: list, open, upload and review. */
export function DocumentsCard({
  merchantId,
  readOnly,
  onBranchesPaused,
}: {
  merchantId: string;
  readOnly: boolean;
  onBranchesPaused: () => Promise<void>;
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const listFn = useServerFn(listDocuments);
  const startFn = useServerFn(startDocumentUpload);
  const completeFn = useServerFn(completeUpload);
  const addFn = useServerFn(addDocument);
  const linkFn = useServerFn(documentLink);
  const reviewFn = useServerFn(reviewDocument);
  const withdrawFn = useServerFn(withdrawDocument);
  const [reason, setReason] = useState('');
  const [type, setType] = useState<DocumentType>('COMMERCIAL_REGISTRATION');
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [paused, setPaused] = useState<number | null>(null);
  const [link, setLink] = useState<{ id: string; url: string } | null>(null);
  const key = ['merchant-documents', merchantId];
  const documents = useQuery({ queryKey: key, queryFn: () => listFn({ data: { merchantId } }) });
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  const date = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium' });

  const upload = useMutation({
    mutationFn: async (file: File) => {
      setError(null);
      if (!(DOCUMENT_FILE_TYPES as readonly string[]).includes(file.type)) {
        return setError(t.documents.wrongType);
      }
      if (file.size > DOCUMENT_MAX_BYTES) return setError(t.documents.tooLarge);
      const ticket = await startFn({
        data: {
          contentType: file.type as FileContentType,
          sizeBytes: file.size,
          fileName: file.name.slice(0, 255),
        },
      });
      if (!ticket.ok) return setError(describe(ticket.error));
      // The bytes go straight to private storage, never through the BFF.
      const put = await fetch(ticket.value.uploadUrl, {
        method: 'PUT',
        body: file,
        headers: { 'Content-Type': file.type },
      });
      if (!put.ok) return setError(t.documents.uploadFailed);
      const done = await completeFn({ data: { fileId: ticket.value.fileId } });
      if (!done.ok) return setError(describe(done.error));
      const added = await addFn({ data: { merchantId, fileId: ticket.value.fileId, type } });
      if (!added.ok) return setError(describe(added.error));
      await refresh();
    },
    onError: () => setError(t.documents.uploadFailed),
  });
  const open = useMutation({
    mutationFn: async (documentId: string) => {
      const result = await linkFn({ data: { merchantId, documentId } });
      if (!result.ok) return setError(describe(result.error));
      setLink({ id: documentId, url: result.value.url });
    },
  });
  const review = useMutation({
    mutationFn: (input: { documentId: string; decision: 'ACCEPTED' | 'REJECTED' }) =>
      reviewFn({ data: { merchantId, reason, ...input } }),
    onSuccess: async (result) => {
      if (!result.ok) return setError(describe(result.error));
      setReason('');
      await refresh();
    },
  });

  const withdraw = useMutation({
    mutationFn: (documentId: string) => withdrawFn({ data: { merchantId, documentId, reason } }),
    onSuccess: async (result) => {
      if (!result.ok) return setError(describe(result.error));
      setReason('');
      setConfirming(null);
      setPaused(result.value.pausedBranches);
      await refresh();
      await onBranchesPaused();
    },
  });

  const list = documents.data?.ok ? documents.data.value : [];

  return (
    <Card title={t.documents.title}>
      {documents.data && !documents.data.ok && <Alert>{describe(documents.data.error)}</Alert>}
      {error && <Alert>{error}</Alert>}
      {documents.data?.ok && list.length === 0 && (
        <p className="text-sm text-slate-500">{t.documents.none}</p>
      )}
      <ul className="divide-y divide-slate-100 text-sm" data-testid="documents">
        {list.map((d) => {
          const name = d.fileName ?? t.documents.type[d.type as DocumentType];
          return (
            <li key={d.id} className="flex flex-wrap items-center gap-3 py-3">
              <span className="font-medium">{t.documents.type[d.type as DocumentType]}</span>
              <bdi className="text-slate-500">{name}</bdi>
              <span className="text-slate-500">{date.format(new Date(String(d.createdAt)))}</span>
              <span data-testid="document-status" data-status={d.status}>
                {t.documents.status[d.status as 'SUBMITTED' | 'ACCEPTED' | 'REJECTED']}
              </span>
              {d.reviewReason && <bdi className="text-slate-500">({d.reviewReason})</bdi>}
              <span className="ms-auto flex items-center gap-2">
                {link?.id === d.id ? (
                  <a href={link.url} target="_blank" rel="noreferrer" className="underline">
                    {t.documents.openFile}
                  </a>
                ) : (
                  <Button
                    variant="ghost"
                    aria-label={`${t.documents.getLink}: ${name}`}
                    disabled={!hydrated || open.isPending}
                    onClick={() => open.mutate(d.id)}
                  >
                    {t.documents.getLink}
                  </Button>
                )}
                {d.status === 'ACCEPTED' && !readOnly && (
                  <Button
                    variant="ghost"
                    aria-label={`${t.documents.withdraw}: ${name}`}
                    disabled={!hydrated || withdraw.isPending || reason.trim().length < 3}
                    onClick={() => setConfirming(d.id)}
                  >
                    {t.documents.withdraw}
                  </Button>
                )}
                {d.status === 'SUBMITTED' &&
                  (['ACCEPTED', 'REJECTED'] as const).map((decision) => (
                    <Button
                      key={decision}
                      variant={decision === 'REJECTED' ? 'danger' : 'primary'}
                      aria-label={`${t.documents.decide[decision]}: ${name}`}
                      disabled={!hydrated || review.isPending || reason.trim().length < 3}
                      onClick={() => review.mutate({ documentId: d.id, decision })}
                    >
                      {t.documents.decide[decision]}
                    </Button>
                  ))}
              </span>
              {confirming === d.id && (
                <div role="alert" className="flex w-full flex-wrap items-center gap-2">
                  <p className="text-amber-800">{t.documents.withdrawWarning}</p>
                  <Button
                    variant="danger"
                    disabled={withdraw.isPending || reason.trim().length < 3}
                    onClick={() => withdraw.mutate(d.id)}
                  >
                    {t.documents.confirmWithdraw}
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirming(null)}>
                    {t.documents.keep}
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {paused !== null && paused > 0 && (
        <p className="text-sm text-amber-800" role="status">
          {t.documents.paused(paused)}
        </p>
      )}
      {list.some((d) => d.status !== 'REJECTED') && (
        <div className="mt-3">
          <TextField
            label={
              list.some((d) => d.status === 'SUBMITTED')
                ? t.documents.reviewReason
                : t.documents.withdrawReason
            }
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      )}
      {!readOnly && (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t.documents.typeLabel}</span>
            <select
              className="rounded-md border border-slate-300 px-3 py-2"
              value={type}
              onChange={(e) => setType(e.target.value as DocumentType)}
            >
              {DOCUMENT_TYPES.map((value) => (
                <option key={value} value={value}>
                  {t.documents.type[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="cursor-pointer text-sm underline">
            {upload.isPending ? t.documents.uploading : t.documents.upload}
            <input
              type="file"
              className="sr-only"
              aria-label={t.documents.upload}
              accept={DOCUMENT_FILE_TYPES.join(',')}
              disabled={!hydrated || upload.isPending}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) upload.mutate(file);
                e.target.value = '';
              }}
            />
          </label>
          <p className="w-full text-xs text-slate-500">{t.documents.rules}</p>
        </div>
      )}
    </Card>
  );
}
