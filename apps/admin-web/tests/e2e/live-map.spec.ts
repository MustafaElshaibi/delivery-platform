import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import {
  api,
  courierApplicant,
  courierOnline,
  type DeliveryBranch,
  escalate,
  merchantAction,
  orderRefOf,
  placeOrder,
  seedDeliveryBranch,
} from './delivery-seed';
import { seedingAdmin } from './refunds-seed';
import { operationsSignIn, staffAccount } from './staff';

/**
 * The maps of the console (ADR-0053) in a real browser, under the real Content-Security-Policy.
 * The map files come from the committed styles; with E2E_MAP_DIR (a built `map-tiles/<version>`)
 * the pictures of a failed run show the real map too.
 */
const MAPS = 'https://tiles.example.com/map-tiles/e2e';
const STYLES = resolve(import.meta.dirname, '../../../../deploy/maps/style');

async function serveMap(page: Page): Promise<string[]> {
  const violations: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) violations.push(message.text());
  });
  const built = process.env.E2E_MAP_DIR;
  await page.route(`${MAPS}/**`, async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname).split('/e2e/')[1]!;
    const file = resolve(built ?? STYLES, path);
    const headers = { 'access-control-allow-origin': '*' };
    if (!existsSync(file)) return route.fulfill({ status: 404, headers });
    const body = readFileSync(file);
    const range = /bytes=(\d+)-(\d+)/.exec(route.request().headers().range ?? '');
    if (!range) return route.fulfill({ status: 200, headers, body });
    const [from, to] = [Number(range[1]), Math.min(Number(range[2]), body.length - 1)];
    return route.fulfill({
      status: 206,
      headers: { ...headers, 'content-range': `bytes ${from}-${to}/${body.length}` },
      body: body.subarray(from, to + 1),
    });
  });
  return violations;
}

/** The market's own map, so other runs keep "no tiles" as the platform's answer. */
async function switchMapOn(marketId: string, token: string): Promise<void> {
  const off = { provider: null, enabled: false, attribution: null, cacheTtlSeconds: null };
  await api(
    'PUT',
    `/admin/policies/maps.providers/scopes/MARKET?subjectId=${marketId}`,
    {
      value: {
        tiles: {
          provider: 'self_hosted',
          enabled: true,
          attribution: '© OpenStreetMap contributors, Protomaps',
          cacheTtlSeconds: null,
          urlTemplate: `${MAPS}-{design}-{style}/{z}/{x}/{y}.png`,
          vectorStyleUrl: `${MAPS}/{design}-{style}.json`,
          design: 'streets',
          minZoom: 8,
          maxZoom: 16,
          bounds: { west: 44.75, south: 12.7, east: 45.25, north: 13.05 },
        },
        geocoding: off,
        reverseGeocoding: off,
        routing: off,
        travelTime: off,
      },
      reason: 'E2E map',
      expectedRevision: 0,
    },
    token,
  );
}

let branch: DeliveryBranch;
test.beforeAll(async () => {
  const token = await seedingAdmin();
  branch = await seedDeliveryBranch();
  await switchMapOn(branch.marketId, token);
});

/** With the real map files, a picture of the finished map to look at. */
async function picture(page: Page, name: string): Promise<void> {
  if (!process.env.E2E_MAP_DIR) return;
  await page.waitForTimeout(1500);
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

const mapOf = (page: Page) => page.locator('.ws-map').first();

test('Operations sees couriers and deliveries, opens one on the map and assigns it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const token = await seedingAdmin();
  const applicant = await courierApplicant(branch.cityId);
  await api(
    'POST',
    `/admin/couriers/${applicant.userId}/approve`,
    { reason: 'E2E documents checked' },
    token,
  );
  const orderId = await placeOrder(branch);
  await merchantAction(branch, orderId, 'accept', 'PLACED');
  await escalate(orderId);
  await courierOnline(applicant);
  const ref = await orderRefOf(orderId);

  // Without the gliding camera: a click during it would stop the map halfway.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const violations = await serveMap(page);
  await operationsSignIn(page, await staffAccount('OPS_ADMIN'));
  await page.getByRole('link', { name: 'Live map', exact: true }).click();
  // The overview has its own Market select and stays on screen until this page is ready.
  await expect(page.getByRole('heading', { level: 1, name: 'Live map' })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByLabel('Market').selectOption(branch.marketId);
  await expect(mapOf(page)).toHaveAttribute('data-map-source', 'vector', { timeout: 30_000 });

  const counts = page.getByTestId('live-counts');
  await expect(counts.locator('[data-count=ESCALATED] dd')).toHaveText('1');
  await expect(counts.locator('[data-count=WAITING] dd')).toHaveText('1');

  await page.getByRole('button', { name: /^Couriers \(1\)/ }).click();
  await expect(page.getByTestId(`live-courier-${applicant.userId}`)).toContainText('Motorcycle');

  await page.getByRole('button', { name: /^Deliveries \(1\)/ }).click();
  await page.getByTestId(`live-delivery-${ref.slice(1)}`).click();
  const panel = page.getByTestId('live-delivery-panel');
  await expect(panel).toContainText(branch.storeName);
  // No routing provider is on: a straight line, and the page says so.
  await expect(page.getByTestId('live-no-route')).toBeVisible();

  // The map moved to the delivery, so its pin is in the middle: a click there opens it again.
  await page.getByRole('button', { name: 'Back to the lists' }).click();
  await expect(panel).toBeHidden();
  const canvas = page.locator('.ws-map__canvas canvas').first();
  await expect(async () => {
    const box = (await canvas.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 - 20);
    await expect(panel).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });

  await picture(page, 'live-map');
  await page.getByRole('button', { name: 'Dark map' }).click();
  await expect(mapOf(page)).toHaveAttribute('data-map-theme', 'dark');

  await page.getByLabel(applicant.displayName).check();
  await page.getByLabel('Reason (recorded in the audit log)').fill('Nearest courier');
  await page.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(page.getByRole('status')).toContainText(`${ref} assigned to`);
  await expect(counts.locator('[data-count=BUSY] dd')).toHaveText('1');
  await picture(page, 'live-map-assigned');
  await page.getByTestId('language-switch').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('الخريطة المباشرة');
  await page.locator('select').first().selectOption(branch.marketId);
  await expect(mapOf(page)).toHaveAttribute('data-map-source', 'vector', { timeout: 30_000 });
  await picture(page, 'live-map-arabic');
  expect(violations).toEqual([]);
});

test('Operations draws a delivery zone on the map', async ({ page }) => {
  test.setTimeout(120_000);
  await serveMap(page);
  await operationsSignIn(page, await staffAccount('OPS_ADMIN'));
  await page.goto(`/geo/${branch.cityId}`);
  const form = page.locator('form').filter({ hasText: 'Boundary (GeoJSON)' });
  const editor = form.locator('.ws-map--editor');
  await expect(editor).toHaveAttribute('data-map-source', 'vector', { timeout: 30_000 });
  const centre = () => editor.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await centre();
  const text = form.getByLabel('Boundary (GeoJSON)');

  const corners = [
    [0.3, 0.3],
    [0.6, 0.3],
    [0.6, 0.7],
    [0.3, 0.7],
    [0.3, 0.3],
  ] as const;
  await expect(async () => {
    const box = (await editor.boundingBox())!;
    for (const [x, y] of corners) {
      // Moved in steps, like a hand: the tool follows the pointer.
      await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 6 });
      await page.mouse.click(box.x + box.width * x, box.y + box.height * y, { delay: 60 });
      await page.waitForTimeout(350); // a second click sooner is a double click
    }
    await expect(text).toHaveValue(/"Polygon"/, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  const drawn = JSON.parse(await text.inputValue()) as { coordinates: [number, number][][] };
  expect(drawn.coordinates[0]).toHaveLength(5);
  await picture(page, 'zone-drawn');

  // Moving a corner changes the text; undo brings it back.
  await form.getByRole('button', { name: 'Move corners' }).click();
  const before = await text.inputValue();
  await centre();
  const box = (await editor.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.7);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.8, { steps: 8 });
  await page.mouse.up();
  await expect(text).not.toHaveValue(before);
  await form.getByRole('button', { name: 'Undo' }).click();
  await expect(text).toHaveValue(before);

  await page.getByLabel('Area name').fill('Drawn zone');
  await form.getByRole('button', { name: 'Create area' }).click();
  await expect(page.getByTestId('area-Drawn zone')).toBeVisible();
});
