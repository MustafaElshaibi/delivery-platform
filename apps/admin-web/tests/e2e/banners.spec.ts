import { randomInt } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { api, seedDeliveryBranch, STORE_AT, withDb } from './delivery-seed';
import { ADMIN_PASSWORD } from './env';
import { nextCode } from './finance-seed';
import { signIn } from './helpers';
import { operationsAdmin } from './banners-seed';
import { seedingAdmin } from './refunds-seed';

/**
 * Home banners (T-CONTENT-001, D-070): browser → BFF → API → PostgreSQL and storage. An
 * Operations admin adds a banner linked to a store, orders it, switches it off and removes it;
 * what customers get is read from the public API each time.
 */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'base64',
);

/** `datetime-local` wall time, `days` from now (the market's zone is within a day of this). */
const wall = (days: number) =>
  new Date(Date.now() + days * 24 * 3600_000).toISOString().slice(0, 16);

interface Shown {
  altEn: string;
  imageUrl: string;
  link: { type: string; storeId: string | null } | null;
}

test('a banner is added, ordered, switched off and removed', async ({ page }) => {
  test.setTimeout(150_000);
  await seedingAdmin();
  const seeded = await seedDeliveryBranch();
  const storeName = await withDb(async (db) => {
    const found = await db.query<{ name: string }>('SELECT name FROM stores WHERE id = $1', [
      seeded.storeId,
    ]);
    return found.rows[0]!.name;
  });
  const shown = () =>
    api<Shown[]>(
      'GET',
      `/banners?lat=${STORE_AT.lat}&lng=${STORE_AT.lng}&marketId=${seeded.marketId}`,
    );
  const run = randomInt(0, 1e9);
  const first = `Week offer ${run}`;
  const second = `New bakery ${run}`;

  const admin = await operationsAdmin();
  // The first page of a run waits for the dev server to compile the app on demand.
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled({ timeout: 45_000 });
  await signIn(page, admin.email, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/, { timeout: 30_000 });
  await page.getByLabel('6-digit code').fill(await nextCode(admin.email, admin.totp));
  await page.getByRole('button', { name: 'Verify' }).click();

  await page.getByRole('link', { name: 'Home banners' }).click();
  await expect(page.getByRole('heading', { name: 'Home banners', level: 1 })).toBeVisible();
  await page.getByLabel('Market').selectOption(seeded.marketId);
  await expect(page.getByText('No banners in this market yet.')).toBeVisible();
  const add = page.getByTestId('add-banner');
  const card = (alt: string) => page.getByTestId(`banner-${alt}`);

  const fill = async (alt: string, position: string) => {
    await expect(add.getByLabel('Picture')).toBeEnabled();
    await add
      .getByLabel('Picture')
      .setInputFiles({ name: 'banner.png', mimeType: 'image/png', buffer: PNG });
    await expect(add.getByTestId('banner-uploaded')).toBeVisible();
    await add.getByLabel('Description in Arabic').fill('عرض الأسبوع');
    await add.getByLabel('Description in English').fill(alt);
    await add.getByLabel('Starts').fill(wall(-2));
    await add.getByLabel('Ends').fill(wall(5));
    await add.getByLabel('Position').fill(position);
  };

  await test.step('adds one that opens the store', async () => {
    await fill(first, '10');
    await add.getByLabel('Opens').selectOption('STORE');
    await add.getByLabel('Store', { exact: true }).selectOption({ label: storeName });
    await add.getByRole('button', { name: 'Add banner' }).click();
    await expect(card(first).getByTestId('banner-state')).toHaveAttribute('data-state', 'ACTIVE');
    await expect(card(first)).toContainText(storeName);
    await expect(card(first).getByRole('img')).toBeVisible();
    const banners = await shown();
    expect(banners).toMatchObject([
      { altEn: first, link: { type: 'STORE', storeId: seeded.storeId } },
    ]);
    expect((await fetch(banners[0]!.imageUrl)).status).toBe(200);
  });

  await test.step('adds another and puts it first', async () => {
    await fill(second, '20');
    await add.getByRole('button', { name: 'Add banner' }).click();
    await expect(card(second)).toContainText('Opens nothing');
    expect((await shown()).map((b) => b.altEn)).toEqual([first, second]);
    await card(second).getByRole('button', { name: 'Edit' }).click();
    await card(second).getByLabel('Position').fill('1');
    await card(second).getByRole('button', { name: 'Save' }).click();
    await expect(card(second)).toContainText('Position 1');
    expect((await shown()).map((b) => b.altEn)).toEqual([second, first]);
  });

  await test.step('switches one off and on', async () => {
    await card(first).getByRole('button', { name: 'Switch off' }).click();
    await expect(card(first).getByTestId('banner-state')).toHaveAttribute('data-state', 'OFF');
    expect((await shown()).map((b) => b.altEn)).toEqual([second]);
    await card(first).getByRole('button', { name: 'Switch on' }).click();
    await expect(card(first).getByTestId('banner-state')).toHaveAttribute('data-state', 'ACTIVE');
  });

  await test.step('removes one', async () => {
    await card(second).getByRole('button', { name: 'Remove', exact: true }).click();
    await card(second).getByRole('button', { name: 'Yes, remove' }).click();
    await expect(card(second)).toHaveCount(0);
    expect((await shown()).map((b) => b.altEn)).toEqual([first]);
  });

  await test.step('reads in Arabic, right to left', async () => {
    await page.getByTestId('language-switch').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { name: 'لافتات الرئيسية', level: 1 })).toBeVisible();
  });

  const audited = await withDb(async (db) => {
    const r = await db.query<{ action: string }>(
      `SELECT action FROM audit_logs
        WHERE resource_type = 'banner' AND metadata->>'marketId' = $1 ORDER BY occurred_at, id`,
      [seeded.marketId],
    );
    return r.rows.map((row) => row.action);
  });
  expect(audited).toEqual([
    'banner.created',
    'banner.created',
    'banner.updated',
    'banner.updated',
    'banner.updated',
    'banner.removed',
  ]);
});
