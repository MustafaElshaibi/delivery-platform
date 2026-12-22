import { useState } from 'react';
import { useDescribeError } from '../i18n/i18n';
import { fetchCsv } from '../lib/ledger-report-view';
import { useHydrated } from '../lib/use-hydrated';
import { Alert } from './ui';

export function saveFile(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
}

/** A CSV link that says so when the download is refused or fails. */
export function CsvDownloadLink({
  href,
  fileName,
  testId,
  children,
}: {
  href: string;
  fileName: string;
  testId: string;
  children: string;
}) {
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const download = async () => {
    setError('');
    setBusy(true);
    const file = await fetchCsv(href);
    setBusy(false);
    if (file.ok) saveFile(file.blob, fileName);
    else setError(describe(file.error));
  };
  return (
    <>
      <button
        type="button"
        className="text-sm underline disabled:opacity-50"
        disabled={!hydrated || busy}
        onClick={() => void download()}
        data-testid={testId}
      >
        {children}
      </button>
      {error && (
        <div data-testid={`${testId}-error`}>
          <Alert>{error}</Alert>
        </div>
      )}
    </>
  );
}
