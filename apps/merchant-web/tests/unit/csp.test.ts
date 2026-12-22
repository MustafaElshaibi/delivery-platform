import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, newNonce } from '../../src/lib/csp';

describe('contentSecurityPolicy', () => {
  it('allows scripts by nonce, never inline or eval in a build', () => {
    const policy = contentSecurityPolicy('abc', false);
    expect(policy).toContain("script-src 'self' 'nonce-abc';");
    expect(policy).not.toContain('unsafe');
    for (const directive of ['base-uri', 'form-action', 'frame-ancestors', 'object-src']) {
      expect(policy).toContain(directive);
    }
  });

  it('allows eval for the development server only', () => {
    expect(contentSecurityPolicy('abc', true)).toContain("'unsafe-eval'");
  });

  it('gives every request its own nonce', () => {
    expect(newNonce()).not.toBe(newNonce());
  });
});
