import { expect, type Locator, type Page } from '@playwright/test';
import { Redis } from 'ioredis';
import pg from 'pg';
import { apiTestEnv } from './env';

/**
 * Reads the code delivered for the latest password-reset challenge of `email` from the
 * development OTP provider (Redis key dev:otp:<challengeId>; never available in production).
 */
export async function latestResetCode(email: string): Promise<string> {
  const env = apiTestEnv();
  const db = new pg.Client({ connectionString: env.DATABASE_URL });
  const redis = new Redis(env.REDIS_URL ?? '', { lazyConnect: true, maxRetriesPerRequest: 1 });
  await db.connect();
  await redis.connect();
  try {
    for (let i = 0; i < 100; i += 1) {
      const result = await db.query<{ id: string }>(
        `SELECT c.id FROM verification_challenges c JOIN users u ON u.id = c.user_id
          WHERE u.email = $1 AND c.purpose = 'PASSWORD_RESET'
          ORDER BY c.created_at DESC LIMIT 1`,
        [email],
      );
      const challengeId = result.rows[0]?.id;
      const code = challengeId ? await redis.get(`dev:otp:${challengeId}`) : null;
      if (code) return code;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`No reset code delivered for ${email}`);
  } finally {
    await db.end();
    redis.disconnect();
  }
}

/** Fills the login form once React has hydrated (the button is disabled before). */
export async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Links by the exact name of their page. One with waiting work carries its number after the name. */
const linkNamed = (page: Page, name: string): Locator =>
  page.locator('a').filter({ hasText: new RegExp(`^${name}(\\s*\\d.*)?$`) });

/** The menu's link to a page; `scope` is the menu of a small screen, or the whole page. */
export const menuLink = (page: Page, name: string, scope: Page | Locator = page): Locator =>
  scope.getByRole('navigation', { name: /^(Pages|الصفحات)$/ }).locator(linkNamed(page, name));

/**
 * Opens a page from the menu by its exact name. Setup and Administration are folded until they are
 * opened or hold the current page, so their title may have to be pressed first (T-WEB-018).
 */
export async function openPage(page: Page, name: string): Promise<void> {
  const link = menuLink(page, name);
  await expect(link).toHaveCount(1);
  if (!(await link.isVisible()))
    await page
      .getByRole('navigation', { name: /^(Pages|الصفحات)$/ })
      .locator('details')
      .filter({ has: linkNamed(page, name) })
      .locator('summary')
      .click();
  await link.click();
}

/**
 * Chooses one line of a list field (T-WEB-019). The list opens by itself; `typed` narrows it where
 * other tests may have filled it.
 */
export async function choose(
  scope: Page | Locator,
  testId: string,
  id: string,
  typed?: string,
): Promise<void> {
  const field = scope.getByTestId(testId);
  await field.click();
  if (typed) await field.fill(typed);
  await scope.getByTestId(`${testId}-list`).locator(`[data-value="${id}"]`).click();
  await expect(field).toHaveAttribute('data-value', id);
}
