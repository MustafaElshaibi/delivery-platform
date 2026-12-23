import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import {
  PICTURE_TYPES,
  type PicturePurpose,
  type PictureType,
  pictureProblem,
  putPicture,
} from '../lib/picture';
import { useHydrated } from '../lib/use-hydrated';
import type { Result } from '../server/call';
import { completeUpload, startPictureUpload } from '../server/files.functions';

/**
 * Uploads a picture and hands its file id to `attach` (a product, or a branch's logo or cover).
 * The API cleans the image and checks its size; the browser checks type and size first.
 */
export function usePictureUpload(
  purpose: PicturePurpose,
  tooLarge: string,
  attach: (fileId: string) => Promise<Result<unknown>>,
) {
  const t = useT();
  const describe = useDescribeError();
  const startFn = useServerFn(startPictureUpload);
  const completeFn = useServerFn(completeUpload);
  /** 0 to 100 while a picture is on its way, otherwise null. */
  const [progress, setProgress] = useState<number | null>(null);
  /** The chosen picture, shown until the stored one replaces it. */
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  async function upload(file: File) {
    setError(null);
    const problem = pictureProblem(purpose, file);
    if (problem) return setError(problem === 'type' ? t.pictures.wrongType : tooLarge);
    setPreview(URL.createObjectURL(file));
    setProgress(0);
    try {
      const ticket = await startFn({
        data: {
          purpose,
          contentType: file.type as PictureType,
          sizeBytes: file.size,
          fileName: file.name,
        },
      });
      if (!ticket.ok) return setError(describe(ticket.error));
      const stored = await putPicture(
        ticket.value.uploadUrl,
        ticket.value.headers['Content-Type'],
        file,
        setProgress,
      );
      if (!stored) return setError(t.pictures.failed);
      const done = await completeFn({ data: { fileId: ticket.value.fileId } });
      if (!done.ok) return setError(describe(done.error));
      const saved = await attach(done.value.id);
      if (!saved.ok) setError(describe(saved.error));
    } catch {
      setError(t.pictures.failed);
    } finally {
      setProgress(null);
      setPreview(null);
    }
  }

  return { busy: progress !== null, progress, preview, error, upload };
}

/** A file chooser that looks like the link or button given in `className`. */
export function PicturePicker({
  label,
  name,
  className,
  progress,
  disabled = false,
  onPick,
}: {
  label: string;
  /** What the picture is of, for people who hear the page. */
  name: string;
  className: string;
  progress: number | null;
  disabled?: boolean;
  onPick: (file: File) => Promise<void>;
}) {
  const t = useT();
  const hydrated = useHydrated();
  return (
    <label className={`${className} cursor-pointer focus-within:outline-3`}>
      <span role={progress === null ? undefined : 'status'}>
        {progress === null ? label : t.pictures.uploading(progress)}
      </span>
      <input
        type="file"
        className="sr-only"
        aria-label={`${t.pictures.upload}: ${name}`}
        accept={PICTURE_TYPES.join(',')}
        disabled={!hydrated || disabled || progress !== null}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void onPick(file);
          e.target.value = '';
        }}
      />
    </label>
  );
}
