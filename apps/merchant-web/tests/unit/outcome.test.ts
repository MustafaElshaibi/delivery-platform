import { redirect } from '@tanstack/react-router';
import { describe, expect, it } from 'vitest';
import { outcomeOf, said, SaidError } from '../../src/lib/outcome';

const plain = { meta: undefined, options: {} };
const refusal = (code: string, details?: unknown) => ({
  result: { ok: false, error: { code, message: 'No.', details } },
});

describe('how an action ended (T-WEB-023)', () => {
  it('tells a refusal, a success and a lost answer apart', () => {
    expect(outcomeOf({ result: { ok: true } }, plain)).toEqual({ kind: 'done' });
    expect(outcomeOf(refusal('FORBIDDEN'), plain)).toEqual({
      kind: 'refused',
      error: { code: 'FORBIDDEN', message: 'No.' },
    });
    expect(outcomeOf({ error: new TypeError('Failed to fetch') }, plain)).toEqual({ kind: 'lost' });
  });

  it('says nothing of a success that only read or opened something, but does of its failure', () => {
    const quiet = { meta: { quiet: true }, options: {} };
    expect(outcomeOf({ result: { ok: true } }, quiet)).toBeNull();
    expect(outcomeOf(refusal('FORBIDDEN'), quiet)?.kind).toBe('refused');
    expect(outcomeOf({ error: new Error() }, quiet)?.kind).toBe('lost');
  });

  it('leaves alone what is said elsewhere', () => {
    // The identity dialog, the sign-in page, and a page with its own handling.
    expect(outcomeOf(refusal('RECENT_AUTH_REQUIRED'), plain)).toBeNull();
    expect(outcomeOf({ error: redirect({ to: '/login' }) }, plain)).toBeNull();
    expect(
      outcomeOf({ error: new Error() }, { ...plain, options: { onError: () => {} } }),
    ).toBeNull();
    // An answer that is no result, such as a file.
    for (const result of [undefined, null, 'text', { value: 1 }])
      expect(outcomeOf({ result }, plain)).toBeNull();
  });

  it('shows only words written for the reader', () => {
    expect(said(new SaidError('Store not found.'), 'Could not load.')).toBe('Store not found.');
    expect(said(new Error('[{"code":"invalid_format"}]'), 'Could not load.')).toBe(
      'Could not load.',
    );
  });
});
