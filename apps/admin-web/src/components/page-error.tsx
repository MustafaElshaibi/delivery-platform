import { type ErrorComponentProps, useRouter } from '@tanstack/react-router';
import { useT } from '../i18n/i18n';
import { Alert, Button } from './ui';

/** A page that could not be opened, usually for want of a connection: words, and another try. */
export function PageError({ reset }: ErrorComponentProps) {
  const t = useT();
  const router = useRouter();
  return (
    <main className="mx-auto max-w-lg space-y-4 px-4 py-16" data-testid="page-failed">
      <Alert>{t.overview.pageFailed}</Alert>
      <Button
        onClick={() => {
          reset();
          void router.invalidate();
        }}
      >
        {t.overview.retry}
      </Button>
    </main>
  );
}
