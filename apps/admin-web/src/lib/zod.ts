import { z } from 'zod';

/**
 * Zod for code that reaches the browser: import `z` from here, never from 'zod' (lint checks it).
 * Zod tries `new Function` once to see whether it may compile schemas. Our Content-Security-Policy
 * blocks that and the browser reports a violation on every page, so it is told not to try. The
 * setting must come before the first schema, which importing it with `z` guarantees.
 */
z.config({ jitless: true });

export { z };
