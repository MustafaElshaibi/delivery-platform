import { useEffect, useState } from 'react';

/**
 * False during SSR and until React has hydrated. Submit buttons stay disabled until then, so a
 * fast click can never trigger a native (non-JS) form submission.
 */
export function useHydrated(): boolean {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return hydrated;
}
