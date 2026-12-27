import { useEffect, useState } from 'react';

const ATTENDED_MS = 5 * 60_000;

/**
 * Whether someone used this page in the last few minutes. A console left open must still reach
 * its idle sign-out (D-002c, 30 minutes): a request sent by a timer would renew the session.
 */
export function useAttended(): boolean {
  const [attended, setAttended] = useState(true);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let last = 0;
    const used = () => {
      // Pointer moves come in hundreds: one note a second is enough.
      if (Date.now() - last < 1000) return;
      last = Date.now();
      setAttended(true);
      clearTimeout(timer);
      timer = setTimeout(() => setAttended(false), ATTENDED_MS);
    };
    used();
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove'] as const;
    for (const e of events) window.addEventListener(e, used, { passive: true });
    return () => {
      clearTimeout(timer);
      for (const e of events) window.removeEventListener(e, used);
    };
  }, []);
  return attended;
}
