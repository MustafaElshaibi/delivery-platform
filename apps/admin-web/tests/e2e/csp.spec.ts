import { expect, test } from '@playwright/test';

/** T-SEC-004: the page's own scripts run under the Content-Security-Policy it is sent with. */
test('a page loads and hydrates without a CSP violation', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text());
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      console.error(`Content Security Policy: ${event.violatedDirective} ${event.blockedURI}`);
    });
  });

  const response = await page.goto('/login');
  expect(response?.headers()['content-security-policy']).toContain("'nonce-");
  expect(response?.headers()['cache-control']).toBe('no-store');
  // The button is disabled until React has hydrated. This is often the first page of a run, and
  // the development server compiles it then, which can take longer than the usual 5 seconds.
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled({ timeout: 30_000 });
  // A client-side navigation loads the next route's code.
  await page
    .getByRole('link', { name: 'Forgot your password, or setting it for the first time?' })
    .click();
  await expect(page).toHaveURL(/reset-password/);
  expect(violations).toEqual([]);
});
