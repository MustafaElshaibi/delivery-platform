import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { useHydrated } from '../lib/use-hydrated';
import type { Result } from '../server/call';
import {
  completeUpload,
  PICTURE_MAX_BYTES,
  PICTURE_TYPES,
  type PicturePurpose,
  startPictureUpload,
} from '../server/files.functions';

/**
 * Uploads a picture and hands its file id to `attach` (a product, or a branch's logo or cover).
 * The API cleans the image and checks its size; the browser checks type and size first.
 */
export function usePictureUpload(
  purpose: PicturePurpose,
  attach: (fileId: string) => Promise<Result<unknown>>,
) {
  const t = useT();
  const describe = useDescribeError();
  const startFn = useServerFn(startPictureUpload);
  const completeFn = useServerFn(completeUpload);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File) {
    setError(null);
    if (!(PICTURE_TYPES as readonly string[]).includes(file.type)) {
      return setError(t.catalog.pictureWrongType);
    }
    if (file.size > PICTURE_MAX_BYTES) return setError(t.catalog.pictureTooLarge);
    setBusy(true);
    try {
      const ticket = await startFn({
        data: {
          purpose,
          contentType: file.type as (typeof PICTURE_TYPES)[number],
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
      if (!put.ok) return setError(t.catalog.pictureUploadFailed);
      const done = await completeFn({ data: { fileId: ticket.value.fileId } });
      if (!done.ok) return setError(describe(done.error));
      const saved = await attach(done.value.id);
      if (!saved.ok) setError(describe(saved.error));
    } catch {
      setError(t.catalog.pictureUploadFailed);
    } finally {
      setBusy(false);
    }
  }

  return { busy, error, upload };
}

/** A file chooser that looks like the link or button given in `className`. */
export function PicturePicker({
  label,
  name,
  className,
  busy,
  onPick,
}: {
  label: string;
  /** What the picture is of, for people who hear the page. */
  name: string;
  className: string;
  busy: boolean;
  onPick: (file: File) => Promise<void>;
}) {
  const t = useT();
  const hydrated = useHydrated();
  return (
    <label className={`${className} cursor-pointer focus-within:outline-3`}>
      {busy ? t.catalog.pictureUploading : label}
      <input
        type="file"
        className="sr-only"
        aria-label={`${label}: ${name}`}
        accept={PICTURE_TYPES.join(',')}
        disabled={!hydrated || busy}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void onPick(file);
          e.target.value = '';
        }}
      />
    </label>
  );
}
