import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { useHydrated } from '../lib/use-hydrated';
import {
  addDocument,
  DOCUMENT_FILE_TYPES,
  DOCUMENT_MAX_BYTES,
  DOCUMENT_TYPES,
  type DocumentType,
  documentLink,
  listDocuments,
  startDocumentUpload,
} from '../server/documents.functions';
import { completeUpload } from '../server/files.functions';
import { Alert, Badge, Button, buttonClass, Card, SelectField } from './ui';

type FileContentType = (typeof DOCUMENT_FILE_TYPES)[number];

/** Verification documents of one merchant: list, open, upload. */
export function DocumentsCard({ merchantId, readOnly }: { merchantId: string; readOnly: boolean }) {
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
  const [type, setType] = useState<DocumentType>('COMMERCIAL_REGISTRATION');
  const [error, setError] = useState<string | null>(null);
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
    meta: { quiet: true },
    mutationFn: async (documentId: string) => {
      const result = await linkFn({ data: { merchantId, documentId } });
      if (!result.ok) return setError(describe(result.error));
      setLink({ id: documentId, url: result.value.url });
    },
  });

  const list = documents.data?.ok ? documents.data.value : [];

  return (
    <Card title={t.documents.title}>
      {documents.data && !documents.data.ok && <Alert>{describe(documents.data.error)}</Alert>}
      {error && <Alert>{error}</Alert>}
      {documents.data?.ok && list.length === 0 && (
        <p className="ws-body-sm text-text-muted">{t.documents.none}</p>
      )}
      <ul className="divide-y divide-border ws-body-sm" data-testid="documents">
        {list.map((d) => {
          const name = d.fileName ?? t.documents.type[d.type as DocumentType];
          return (
            <li key={d.id} className="flex flex-wrap items-center gap-3 py-3">
              <span className="font-medium">{t.documents.type[d.type as DocumentType]}</span>
              <bdi className="text-text-muted">{name}</bdi>
              <span className="text-text-muted">{date.format(new Date(String(d.createdAt)))}</span>
              <Badge
                tone={d.status === 'ACCEPTED' ? 'green' : d.status === 'REJECTED' ? 'red' : 'amber'}
              >
                <span data-testid="document-status" data-status={d.status}>
                  {t.documents.status[d.status as 'SUBMITTED' | 'ACCEPTED' | 'REJECTED']}
                </span>
              </Badge>
              {d.reviewReason && <bdi className="text-text-muted">({d.reviewReason})</bdi>}
              <span className="ms-auto flex items-center gap-2">
                {link?.id === d.id ? (
                  <a href={link.url} target="_blank" rel="noreferrer" className="link">
                    {t.documents.openFile}
                  </a>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`${t.documents.getLink}: ${name}`}
                    disabled={!hydrated || open.isPending}
                    onClick={() => open.mutate(d.id)}
                  >
                    {t.documents.getLink}
                  </Button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {!readOnly && (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <SelectField
            label={t.documents.typeLabel}
            value={type}
            onChange={(e) => setType(e.target.value as DocumentType)}
          >
            {DOCUMENT_TYPES.map((value) => (
              <option key={value} value={value}>
                {t.documents.type[value]}
              </option>
            ))}
          </SelectField>
          <label className={`${buttonClass()} focus-within:outline-3`}>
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
          <p className="w-full ws-caption text-text-muted">{t.documents.rules}</p>
        </div>
      )}
    </Card>
  );
}
