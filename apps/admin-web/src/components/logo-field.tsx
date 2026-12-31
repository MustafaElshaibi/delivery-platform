import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import { completeUpload, fileView, startBrandingUpload } from '../server/files.functions';
import { Alert, Button } from './ui';

export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
type LogoType = (typeof LOGO_TYPES)[number];

/** The address of a finished picture, or null while there is none. */
export function useFileUrl(fileId: string): string | null {
  const viewFn = useServerFn(fileView);
  const q = useQuery({
    queryKey: ['file', fileId],
    queryFn: () => viewFn({ data: { fileId } }),
    enabled: /^[0-9a-f-]{36}$/.test(fileId),
  });
  return fileId && q.data?.ok ? (q.data.value.url ?? null) : null;
}

/** Upload: ask the API for a URL, PUT the image to storage, then have the API check it. */
export function LogoField({
  name,
  label,
  fileId,
  onChange,
  types = LOGO_TYPES,
  builtIn,
  dark = false,
  wrongType,
}: {
  name: string;
  label: string;
  fileId: string;
  onChange: (fileId: string) => void;
  /** Fewer types where a picture must also fit in a document. */
  types?: readonly LogoType[];
  wrongType?: string;
  /** What is shown to people while nothing was uploaded. */
  builtIn?: string;
  /** The picture is meant for a dark ground. */
  dark?: boolean;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const startFn = useServerFn(startBrandingUpload);
  const completeFn = useServerFn(completeUpload);
  const url = useFileUrl(fileId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    if (!(types as readonly string[]).includes(file.type)) {
      return setError(wrongType ?? t.branding.wrongType);
    }
    if (file.size > 2 * 1024 * 1024) return setError(t.branding.tooLarge);
    setBusy(true);
    try {
      const ticket = await startFn({
        data: {
          contentType: file.type as LogoType,
          sizeBytes: file.size,
          fileName: file.name,
        },
      });
      if (!ticket.ok) return setError(describe(ticket.error));
      const put = await fetch(ticket.value.uploadUrl, {
        method: 'PUT',
        body: file,
        headers: { 'Content-Type': ticket.value.headers['Content-Type'] },
      });
      if (!put.ok) return setError(t.branding.uploadFailed);
      const done = await completeFn({ data: { fileId: ticket.value.fileId } });
      if (!done.ok) return setError(describe(done.error));
      onChange(done.value.id);
    } catch {
      setError(t.branding.uploadFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 ws-body-sm" data-testid={`logo-${name}`}>
      <span className="block font-medium text-text">{label}</span>
      <div
        className="flex h-20 items-center justify-center rounded-sm border border-dashed border-border bg-surface-sunken px-2"
        style={{ background: builtIn && `var(--ws-clay-${dark ? 900 : 0})` }}
      >
        {url ? (
          <img src={url} alt={label} className="max-h-16 max-w-full" />
        ) : builtIn ? (
          <img src={builtIn} alt={label} className="max-h-14 max-w-full" />
        ) : (
          <span className="text-text-muted">{t.branding.noLogo}</span>
        )}
      </div>
      {builtIn && !fileId && <p className="ws-caption ws-muted">{t.branding.builtIn}</p>}
      <input
        type="file"
        className="file-input"
        aria-label={`${t.branding.upload}: ${label}`}
        accept={types.join(',')}
        disabled={!hydrated || busy}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void upload(file);
          e.target.value = '';
        }}
      />
      {busy && <p className="text-text-muted">{t.branding.uploading}</p>}
      {fileId && (
        <Button type="button" variant="ghost" onClick={() => onChange('')}>
          {t.branding.removeLogo}
        </Button>
      )}
      {error && <Alert>{error}</Alert>}
    </div>
  );
}
