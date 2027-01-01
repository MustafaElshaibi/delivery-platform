import { expect, request, test } from '@playwright/test';
import {
  sectionLink,
  adenDay,
  adenLocal,
  adminAssign,
  courierStep,
  onlineCourier,
  passAcceptanceDeadline,
  placeOrder,
  pendingApplicant,
  seedMerchant,
  seedOrderingBranch,
  type SeededMerchant,
  signIn,
  takeRecoveryCode,
  startSearch,
} from './helpers';
import { ENGLISH } from './env';

/**
 * Merchant portal through the real stack (browser → merchant-web BFF → API → PostgreSQL):
 * an invited owner creates an account, runs a branch (status, hours in the branch's time zone,
 * closures, busy mode, settings with exact money entry), builds the menu, counts stock, and
 * invites staff whose controls follow their capabilities, and works customer orders on the order
 * board. Cross-site server-function calls are refused (CSRF).
 */
test.describe.configure({ mode: 'serial' });

const ONE_PIXEL_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

let seeded: SeededMerchant;
const OWNER_PASSWORD = 'willow e2e passphrase 1';
const STAFF_PASSWORD = 'birch e2e passphrase 1';
let staffEmail = '';
let staffCode = '';

test.beforeAll(async () => {
  seeded = await seedMerchant();
});

test('an invited owner runs a branch, its menu and its stock', async ({ page, context }) => {
  await test.step('anonymous visitors are sent to the login page', async () => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
  });

  await test.step('the owner accepts the invitation; the code is single use', async () => {
    await page.goto(`/accept-invitation#code=${seeded.ownerToken}`);
    await expect(page.getByLabel('Invitation code')).toHaveValue(seeded.ownerToken);
    await expect(page).toHaveURL(/\/accept-invitation$/); // code removed from the address bar
    await expect(page.getByRole('button', { name: 'Create account' })).toBeEnabled();
    await page.getByLabel('Your name').fill('Owner Omar');
    await page.getByLabel('New password').fill(OWNER_PASSWORD);
    await page.getByLabel('Repeat password').fill(OWNER_PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('status')).toHaveText('Your account is ready.');

    await page.goto('/accept-invitation');
    await expect(page.getByRole('button', { name: 'Create account' })).toBeEnabled();
    await page.getByLabel('Invitation code').fill(seeded.ownerToken);
    await page.getByLabel('Your name').fill('Someone else');
    await page.getByLabel('New password').fill(OWNER_PASSWORD);
    await page.getByLabel('Repeat password').fill(OWNER_PASSWORD);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('alert')).toContainText('not valid, was already used');
  });

  await test.step('signs in and sees the paused branch', async () => {
    await signIn(page, seeded.ownerEmail, OWNER_PASSWORD);
    await expect(page.getByRole('heading', { name: 'My branches' })).toBeVisible();
    await expect(page.getByTestId('signed-in-as')).toContainText(seeded.ownerEmail);
    const branches = page.getByTestId(`branches-${seeded.merchantName}`);
    await expect(branches).toContainText('Branch paused');
    await branches.getByRole('link', { name: seeded.storeName }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(seeded.storeName);
  });

  await test.step('the owner uploads a verification document (T-MERCHANT-006)', async () => {
    const branchPage = page.url();
    await page.goto('/');
    await page.getByRole('link', { name: 'Documents' }).click();
    await page.getByLabel('Upload a document').setInputFiles({
      name: 'registration.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n%%EOF\n'),
    });
    const documents = page.getByTestId('documents');
    await expect(documents).toContainText('registration.pdf');
    await expect(documents.getByTestId('document-status')).toHaveAttribute(
      'data-status',
      'SUBMITTED',
    );
    await documents.getByRole('button', { name: 'View: registration.pdf' }).click();
    await expect(documents.getByRole('link', { name: 'Open file' })).toBeVisible();
    await page.goto(branchPage);
  });

  const openNow = page.getByTestId('open-now');

  await test.step('opens the branch; without hours it is closed', async () => {
    await page.getByRole('button', { name: 'Open branch' }).click();
    await expect(page.getByTestId('store-status')).toHaveAttribute('data-status', 'ACTIVE');
    await expect(openNow).toHaveText('Outside opening hours');
  });

  await test.step('sees where the branch delivers, and that it cannot change it (ADR-0053)', async () => {
    const coverage = page.getByTestId('coverage-card');
    await expect(coverage).toContainText('set by the platform');
    await expect(coverage.getByRole('link', { name: 'Ask support' })).toBeVisible();
    // No map provider is on in this run: the branch and zones still show, on a plain ground.
    await expect(coverage.locator('.ws-map')).toHaveAttribute('data-map-source', 'none');
  });

  await test.step('sets whole-day hours for today and tomorrow (Asia/Aden)', async () => {
    await expect(
      page.getByRole('heading', { name: 'Opening hours (Asia/Aden time)' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Add opening period' }).click();
    const first = page.getByTestId('hours-row').nth(0);
    await first.getByLabel('Day').selectOption(String(adenDay(0)));
    await first.getByLabel('Opens').fill('00:00');
    await first.getByLabel('Closes').fill('00:00'); // midnight = end of the day (24:00)
    await page.getByRole('button', { name: 'Add opening period' }).click();
    const second = page.getByTestId('hours-row').nth(1);
    await expect(second.getByLabel('Day')).toHaveValue(String(adenDay(1)));
    await second.getByLabel('Opens').fill('00:00');
    await second.getByLabel('Closes').fill('00:00');
    await page.getByRole('button', { name: 'Save opening hours' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Opening hours saved.' }),
    ).toBeVisible();
    await expect(openNow).toHaveText('Open now');
  });

  await test.step('a closure entered in branch time closes it; removing it reopens', async () => {
    await page.getByLabel('Closed from (Asia/Aden time)').fill(adenLocal(-5));
    await page.getByLabel('Until (Asia/Aden time)').fill(adenLocal(120));
    await page.getByLabel('Reason').first().fill('Stock count');
    await page.getByRole('button', { name: 'Add closure' }).click();
    await expect(openNow).toHaveText('Temporarily closed');
    const closures = page.getByTestId('closures');
    await expect(closures).toContainText('Stock count');
    await closures.getByRole('button', { name: 'Remove' }).click();
    await expect(openNow).toHaveText('Open now');
  });

  await test.step('busy mode stops new orders until it ends', async () => {
    await page.getByRole('button', { name: 'Set busy' }).click();
    await expect(openNow).toHaveText('Busy: not taking new orders');
    await page.getByRole('button', { name: 'End busy mode' }).click();
    await expect(openNow).toHaveText('Open now');
  });

  await test.step('minimum order is entered exactly in YER', async () => {
    const minimum = page.getByLabel('Minimum order (YER)');
    await minimum.fill('1500.505');
    await expect(page.getByText('Use at most 2 decimals')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save details' })).toBeDisabled();
    await minimum.fill('1,500.50');
    await page.getByRole('button', { name: 'Save details' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Branch details saved.' }),
    ).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Minimum order (YER)')).toHaveValue('1500.50');
  });

  await test.step('builds the menu: category, product with variants, simple product', async () => {
    await sectionLink(page, 'Menu & products').click();
    await page.getByLabel('Category name', { exact: true }).fill('Fruit');
    await page.getByRole('button', { name: 'Add category' }).click();
    await expect(page.getByTestId('category-Fruit')).toBeVisible();

    await page.getByLabel('Product name', { exact: true }).fill('Mango');
    await page.getByLabel('Price (YER)', { exact: true }).fill('350');
    await page.getByRole('button', { name: 'Add variant' }).click();
    await page.getByLabel('Variant 1 name').fill('1 kg');
    await page.getByLabel('Variant 1 price (YER)').fill('350');
    await page.getByRole('button', { name: 'Add variant' }).click();
    await page.getByLabel('Variant 2 name').fill('2 kg');
    await page.getByLabel('Variant 2 price (YER)').fill('650');
    await page.getByRole('button', { name: 'Add product' }).click();
    const mango = page.getByTestId('product-Mango');
    await expect(mango.getByTestId('variant-2 kg')).toContainText('650.00 YER');

    await page.getByLabel('Product name', { exact: true }).fill('Banana');
    await page.getByLabel('Price (YER)', { exact: true }).fill('120.50');
    await page.getByRole('button', { name: 'Add product' }).click();
    const banana = page.getByTestId('product-Banana');
    await expect(banana.getByTestId('product-price')).toHaveText('120.50 YER');

    await banana.getByRole('button', { name: 'Edit price' }).click();
    await banana.getByLabel('New price (YER)').fill('125');
    await banana.getByRole('button', { name: 'Save price' }).click();
    await expect(banana.getByTestId('product-price')).toHaveText('125.00 YER');

    await mango.getByRole('button', { name: 'Mark sold out' }).click();
    await expect(mango.getByTestId('product-availability')).toHaveText('Sold out');
    await mango.getByRole('button', { name: 'Mark available' }).click();
    await expect(mango.getByTestId('product-availability')).toHaveText('Available');
  });

  await test.step('marks a product as needing a prescription, once (T-CATALOG-005)', async () => {
    const mango = page.getByTestId('product-Mango');
    page.once('dialog', (dialog) => void dialog.accept());
    await mango.getByRole('checkbox', { name: 'Needs a prescription: Mango' }).click();
    await expect(mango.getByTestId('prescription-field')).toContainText(
      'Ask support to change it.',
    );
    await expect(mango.getByRole('checkbox', { name: /Needs a prescription/ })).toBeDisabled();
  });

  await test.step('uploads a picture for a product; customers see it (T-CATALOG-003)', async () => {
    const banana = page.getByTestId('product-Banana');
    await banana.getByLabel('Upload picture: Banana').setInputFiles({
      name: 'banana.png',
      mimeType: 'image/png',
      buffer: Buffer.from(ONE_PIXEL_PNG, 'base64'),
    });
    const image = banana.getByTestId('product-picture-image');
    // The chosen file shows as a preview until the stored picture replaces it.
    await expect(image).toHaveAttribute('src', /\/product-images\//, { timeout: 15_000 });
    const src = await image.getAttribute('src');
    expect((await page.request.get(src!)).status()).toBe(200); // public, like the menu
    await banana.getByRole('button', { name: 'Remove picture' }).click();
    await expect(banana.getByTestId('product-picture-image')).toHaveCount(0);
  });

  await test.step('sets the logo and cover, then removes the cover (T-MERCHANT-008)', async () => {
    const menu = page.url();
    await page.goto(menu.replace(/\/catalog$/, ''));
    // Not a picture: refused in the browser, nothing is uploaded.
    await page.getByLabel('Upload picture: Logo').setInputFiles({
      name: 'logo.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg/>'),
    });
    await expect(page.getByTestId('store-logo').getByRole('alert')).toHaveText(
      'Use a PNG, JPEG or WebP picture.',
    );
    for (const [slot, label] of [
      ['logo', 'Logo'],
      ['cover', 'Cover picture'],
    ] as const) {
      await page.getByLabel(`Upload picture: ${label}`).setInputFiles({
        name: `${slot}.png`,
        mimeType: 'image/png',
        buffer: Buffer.from(ONE_PIXEL_PNG, 'base64'),
      });
      const image = page.getByTestId(`store-${slot}`).getByRole('img', { name: label });
      await expect(image).toHaveAttribute('src', new RegExp(`/store-${slot}s/`), {
        timeout: 15_000,
      });
      const src = await image.getAttribute('src');
      expect((await page.request.get(src!)).status()).toBe(200); // public, like the store page
    }
    await page.getByRole('button', { name: 'Remove picture: Cover picture' }).click();
    await expect(page.getByTestId('store-cover').getByRole('img')).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('store-logo').getByRole('img', { name: 'Logo' })).toBeVisible();
    await page.goto(menu);
  });

  await test.step('counts stock; a TRACKED branch has one row per sellable unit', async () => {
    await sectionLink(page, 'Stock').click();
    await expect(page.getByTestId('stock-Mango · 1 kg')).toBeVisible();
    await expect(page.getByTestId('stock-Mango · 2 kg')).toBeVisible();
    const banana = page.getByTestId('stock-Banana');
    await expect(banana.getByTestId('on-hand')).toHaveText('0');
    await banana.getByLabel('Counted').fill('40');
    await banana.getByLabel('Reason').fill('Weekly count');
    await banana.getByRole('button', { name: 'Save count' }).click();
    await expect(banana.getByTestId('on-hand')).toHaveText('40');
    await expect(banana.getByTestId('available')).toHaveText('40');
  });

  await test.step('cross-site calls to server functions are rejected (CSRF)', async () => {
    const banana = page.getByTestId('stock-Banana');
    const call = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().includes('/_serverFn/'),
    );
    await banana.getByLabel('Counted').fill('41');
    await banana.getByLabel('Reason').fill('Recount');
    await banana.getByRole('button', { name: 'Save count' }).click();
    const serverFnUrl = (await call).url();
    await expect(banana.getByTestId('on-hand')).toHaveText('41');

    const cookieHeader = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
    const attacker = await request.newContext();
    const forged = await attacker.post(serverFnUrl, {
      headers: {
        cookie: cookieHeader,
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json',
      },
      data: { data: {} },
    });
    expect(forged.status()).toBe(403);
    await attacker.dispose();
    await page.reload();
    await expect(page.getByTestId('stock-Banana').getByTestId('on-hand')).toHaveText('41');
  });

  await test.step('invites a staff member for this branch', async () => {
    await page.getByRole('link', { name: 'My branches', exact: true }).click();
    await page.getByRole('link', { name: 'Team' }).click();
    await expect(page.getByTestId(`member-${seeded.ownerEmail}`)).toContainText('Owner');
    staffEmail = `staff-${Date.now()}@example.test`;
    await page.getByLabel('Member email').fill(staffEmail);
    await page.getByLabel('Role').selectOption('STAFF');
    await page.getByLabel('All branches, including future ones').uncheck();
    await page.getByLabel(seeded.storeName, { exact: true }).check();
    await page.getByRole('button', { name: 'Create invitation' }).click();
    staffCode = ((await page.getByTestId('invitation-token').textContent()) ?? '').trim();
    expect(staffCode.length).toBeGreaterThan(30);
  });
});

test('staff see only what their role allows; the owner can remove them', async ({ browser }) => {
  expect(staffCode, 'runs after the owner invited staff').not.toBe('');
  const staff = await browser.newPage({ storageState: ENGLISH });

  await test.step('staff accept the invitation and sign in', async () => {
    await staff.goto('/accept-invitation');
    await expect(staff.getByRole('button', { name: 'Create account' })).toBeEnabled();
    await staff.getByLabel('Invitation code').fill(staffCode);
    await staff.getByLabel('Your name').fill('Staff Sara');
    await staff.getByLabel('New password').fill(STAFF_PASSWORD);
    await staff.getByLabel('Repeat password').fill(STAFF_PASSWORD);
    await staff.getByRole('button', { name: 'Create account' }).click();
    await expect(staff.getByRole('status')).toHaveText('Your account is ready.');
    await signIn(staff, staffEmail, STAFF_PASSWORD);
    await expect(staff.getByRole('heading', { name: 'My branches' })).toBeVisible();
    await expect(staff.getByRole('link', { name: 'Team' })).toHaveCount(0);
  });

  await test.step('branch settings, hours and stock counts are read-only', async () => {
    await staff.getByRole('link', { name: seeded.storeName }).click();
    await expect(staff.getByTestId('store-status')).toHaveAttribute('data-status', 'ACTIVE');
    await expect(staff.getByRole('button', { name: 'Pause branch' })).toHaveCount(0);
    await expect(staff.getByRole('button', { name: 'Save details' })).toHaveCount(0);
    await expect(staff.getByRole('button', { name: 'Save opening hours' })).toHaveCount(0);
    await expect(staff.getByText('Minimum order')).toBeVisible();
    await expect(staff.getByText('1,500.50 YER')).toBeVisible();
    await expect(staff.getByRole('button', { name: 'Set busy' })).toBeVisible(); // orders.handle
    await sectionLink(staff, 'Stock').click();
    await expect(staff.getByTestId('stock-Banana').getByTestId('on-hand')).toHaveText('41');
    await expect(staff.getByRole('button', { name: 'Save count' })).toHaveCount(0);
  });

  await test.step('staff mark products sold out but cannot edit the menu', async () => {
    await sectionLink(staff, 'Menu & products').click();
    const mango = staff.getByTestId('product-Mango');
    await expect(mango).toBeVisible();
    await expect(staff.getByRole('button', { name: 'Add category' })).toHaveCount(0);
    await expect(mango.getByRole('button', { name: 'Remove' })).toHaveCount(0);
    await mango.getByRole('button', { name: 'Mark sold out' }).click();
    await expect(mango.getByTestId('product-availability')).toHaveText('Sold out');
  });

  await test.step('the owner removes the staff member, which ends their portal access', async () => {
    const owner = await browser.newPage({ storageState: ENGLISH });
    await signIn(owner, seeded.ownerEmail, OWNER_PASSWORD);
    await owner.getByRole('link', { name: 'Team' }).click();
    const row = owner.getByTestId(`member-${staffEmail}`);
    await expect(row).toContainText('Staff');
    await expect(row).toContainText(seeded.storeName);
    owner.once('dialog', (d) => void d.accept());
    await row.getByRole('button', { name: 'Remove' }).click();
    await expect(row).toHaveCount(0);
    await owner.close();

    await staff.reload();
    await expect(staff).toHaveURL(/\/login$/);
  });
  await staff.close();
});

test('the branch works customer orders on the board: accept, prepare, ready, reject', async ({
  page,
}) => {
  const grillPassword = 'juniper e2e passphrase 1';
  const branch = await seedOrderingBranch(grillPassword);
  const first = await placeOrder(branch, { quantity: 2, notes: 'No pickles please' });
  const card = page.getByTestId(`order-${first}`);

  await test.step('a new order appears in the New column with its countdown', async () => {
    await signIn(page, branch.ownerEmail, grillPassword);
    await page.getByRole('link', { name: branch.storeName }).click();
    await sectionLink(page, 'Orders').click();
    const fresh = page.getByTestId('column-PLACED').getByTestId(`order-${first}`);
    await expect(fresh).toBeVisible();
    await expect(fresh).toContainText('2 items');
    await expect(fresh).toContainText('3,500.00 YER'); // 2 × 1,500 + 500 delivery
    await expect(fresh).toContainText('No pickles please');
    await expect(fresh.getByTestId('arrival')).toContainText('min after you accept');
    await expect(fresh.getByTestId('countdown')).toHaveText(/^[78]:\d\d left to accept$/);
    await expect(page).toHaveTitle(/^\(1\) New orders/);
    // Live updates (T-RT-001): the browser connected with a one-time ticket from the BFF.
    await expect(page.getByTestId('live-status')).toHaveText('Live', { timeout: 15_000 });
  });

  await test.step('details show the items and what the customer pays, not their contact', async () => {
    await card.getByRole('button', { name: 'Details / reject' }).click();
    const panel = page.getByTestId('order-panel');
    await expect(panel.getByTestId('panel-items')).toContainText('2×');
    await expect(panel.getByTestId('panel-items')).toContainText(branch.productName);
    await expect(panel.getByTestId('panel-total')).toHaveText('3,500.00 YER');
    await expect(panel).toContainText('Cash on delivery');
    await expect(panel).not.toContainText('+967');
    await panel.getByRole('button', { name: 'Close' }).click();
  });

  await test.step('accept, start preparing and mark ready move the card along', async () => {
    await card.getByRole('button', { name: 'Accept' }).click();
    await expect(page.getByTestId('column-ACCEPTED').getByTestId(`order-${first}`)).toBeVisible();
    await expect(card.getByTestId('countdown')).toHaveCount(0);
    await expect(card.getByTestId('arrival')).toHaveText(/^Due .*\d\d:\d\d–\d\d:\d\d/);
    await card.getByRole('button', { name: 'Start preparing' }).click();
    await expect(page.getByTestId('column-PREPARING').getByTestId(`order-${first}`)).toBeVisible();
    await card.getByRole('button', { name: 'Mark ready' }).click();
    await expect(page.getByTestId('column-READY').getByTestId(`order-${first}`)).toBeVisible();
    // READY: the courier picks it up next (Phase 6); the branch has no further action.
    await expect(
      card.getByRole('button', { name: /^(Accept|Start preparing|Mark ready)$/ }),
    ).toHaveCount(0);
  });

  await test.step('an order placed while the board is open shows up by itself', async () => {
    const second = await placeOrder(branch);
    await expect(page.getByTestId('column-PLACED').getByTestId(`order-${second}`)).toBeVisible({
      timeout: 15_000,
    });

    await test.step('rejecting needs a reason and a confirmation', async () => {
      await page
        .getByTestId(`order-${second}`)
        .getByRole('button', { name: 'Details / reject' })
        .click();
      const panel = page.getByTestId('order-panel');
      await panel.getByLabel('Reject reason').selectOption('TOO_BUSY');
      page.once('dialog', (d) => void d.accept());
      await panel.getByRole('button', { name: 'Reject order' }).click();
      await expect(panel.getByTestId('panel-status')).toHaveText('Rejected');
      await expect(panel).toContainText('(Too busy)');
      await expect(page.getByTestId(`finished-${second}`)).toContainText('Rejected');
      await expect(page.getByTestId('column-PLACED').getByTestId(`order-${second}`)).toHaveCount(0);
    });
  });

  await test.step('after the acceptance deadline the order can no longer be accepted', async () => {
    const late = await placeOrder(branch);
    const lateCard = page.getByTestId(`order-${late}`);
    await expect(lateCard).toBeVisible({ timeout: 15_000 });
    await passAcceptanceDeadline(late);
    await expect(lateCard.getByTestId('countdown')).toHaveText('Time is up', { timeout: 15_000 });
    await expect(lateCard.getByRole('button', { name: 'Accept' })).toBeDisabled();
  });
});

test('merchant marks an item unavailable and sees the revised order', async ({ page }) => {
  const password = 'quiet e2e passphrase 1';
  // D-015: the missing-items preference is recorded for grocery stores only.
  const branch = await seedOrderingBranch(password, { kind: 'GROCERY' });
  const orderId = await placeOrder(branch, {
    quantity: 2,
    missingItemsPolicy: 'REMOVE_AND_CONTINUE',
  });
  await signIn(page, branch.ownerEmail, password);
  await page.getByRole('link', { name: branch.storeName }).click();
  await sectionLink(page, 'Orders').click();
  await page
    .getByTestId(`order-${orderId}`)
    .getByRole('button', { name: 'Details / reject' })
    .click();
  const panel = page.getByTestId('order-panel');
  await panel
    .getByRole('spinbutton', { name: `Unavailable quantity: ${branch.productName}` })
    .fill('1');
  await panel.getByRole('button', { name: 'Mark items unavailable' }).click();
  await expect(panel.getByTestId('panel-items')).toContainText('1×');
  await expect(panel.getByTestId('panel-total')).toHaveText('2,000.00 YER');
});

test('the board follows the courier; after a failed delivery the branch confirms the return', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const password = 'juniper e2e passphrase 2';
  const branch = await seedOrderingBranch(password);
  const orderId = await placeOrder(branch);
  const courier = await onlineCourier(branch);
  const card = page.getByTestId(`order-${orderId}`);
  const deliveryStatus = card.getByTestId('delivery-status');
  let deliveryId = '';

  await test.step('after acceptance the card shows the courier search', async () => {
    await signIn(page, branch.ownerEmail, password);
    await page.getByRole('link', { name: branch.storeName }).click();
    await sectionLink(page, 'Orders').click();
    await card.getByRole('button', { name: 'Accept' }).click();
    await expect(deliveryStatus).toHaveText('Courier search starts soon');
    deliveryId = await startSearch(orderId);
    await expect(deliveryStatus).toHaveText('Finding a courier', { timeout: 15_000 });
  });

  await test.step('the assigned courier comes, picks up and leaves', async () => {
    await adminAssign(deliveryId, courier.userId);
    await expect(deliveryStatus).toHaveText('Courier on the way to you', { timeout: 15_000 });
    await card.getByRole('button', { name: 'Start preparing' }).click();
    await card.getByRole('button', { name: 'Mark ready' }).click();
    await expect(page.getByTestId('column-READY').getByTestId(`order-${orderId}`)).toBeVisible();
    await courierStep(courier.token, deliveryId, 'arrived');
    await expect(deliveryStatus).toHaveText('Courier is here', { timeout: 15_000 });
    await courierStep(courier.token, deliveryId, 'picked-up');
    await expect(
      page.getByTestId('column-WITH_COURIER').getByTestId(`order-${orderId}`),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('column-READY').getByTestId(`order-${orderId}`)).toHaveCount(0);
    await courierStep(courier.token, deliveryId, 'departed');
    await expect(deliveryStatus).toHaveText('On the way to the customer', { timeout: 15_000 });
  });

  await test.step('a refused delivery asks the branch to confirm the goods are back', async () => {
    await courierStep(courier.token, deliveryId, 'failed', { cause: 'CUSTOMER_REFUSED' });
    await expect(deliveryStatus).toHaveText('Delivery problem', { timeout: 15_000 });
    await card.getByRole('button', { name: 'Confirm when the goods are back' }).click();
    const box = page.getByTestId('order-panel').getByTestId('return-box');
    await expect(box).toContainText('The delivery failed: the customer refused the order.');
    page.once('dialog', (d) => void d.accept());
    await box.getByRole('button', { name: 'Goods returned' }).click();
    await expect(box.getByTestId('return-confirmed')).toHaveText(
      'You confirmed the goods are back. Support will close the order.',
    );
    await expect(card.getByRole('button', { name: 'Confirm when the goods are back' })).toHaveCount(
      0,
    );
  });
});

test('an applicant waiting for review sees what is needed and nothing that is refused', async ({
  browser,
}) => {
  const applicant = await pendingApplicant(seeded.merchantId);
  const page = await browser.newPage({ storageState: ENGLISH });
  try {
    await test.step('the sign-in page says where a store is added', async () => {
      await page.goto('/login');
      await expect(page.getByTestId('add-your-store')).toBeVisible();
    });

    await test.step('home: the waiting panel with the needed documents', async () => {
      await signIn(page, applicant.email, applicant.password);
      const panel = page.getByTestId(`application-${applicant.name}`);
      await expect(panel).toContainText('Waiting for review');
      await expect(panel).toContainText('Upload these documents:');
      await expect(panel.getByRole('listitem')).toHaveText(['Commercial registration']);
      await expect(page.getByText('Awaiting platform approval')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Documents' }).first()).toBeVisible();
      await expect(page.getByRole('link', { name: 'Team' })).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Couriers' })).toHaveCount(0);
    });

    await test.step('the branch cannot be opened or given pictures yet', async () => {
      await page
        .getByTestId(`branches-${applicant.name}`)
        .getByRole('link', { name: applicant.name })
        .click();
      await expect(page.getByTestId('store-status')).toHaveAttribute('data-status', 'PAUSED');
      await expect(
        page.getByText('The branch can be opened after the store is approved.'),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: 'Open branch' })).toHaveCount(0);
      await expect(
        page.getByText('Pictures can be added after the store is approved.'),
      ).toBeVisible();
      await expect(page.getByLabel(/^Upload picture:/)).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Save details' })).toBeVisible();
    });
  } finally {
    await applicant.retireKind();
    await page.close();
  }
});

test('the portal is Arabic and right to left by default; English is one click away', async ({
  browser,
}) => {
  // A browser without the language cookie: what a new member sees (T-WEB-012). The config's
  // English cookie would otherwise apply to this page too.
  const page = await browser.newPage({ storageState: { cookies: [], origins: [] } });

  await test.step('the login page is Arabic, right to left', async () => {
    await page.goto('/login');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { name: 'بوابة التاجر' })).toBeVisible();
    // The portal's name comes from the platform branding (T-BRAND-002).
    await expect(page).toHaveTitle('وصّل للتجار');
    await expect(page.getByTestId('brand-mark')).toContainText('وصّل للتجار');
  });

  await test.step('a wrong password is explained in Arabic', async () => {
    await expect(page.getByRole('button', { name: 'تسجيل الدخول' })).toBeEnabled();
    await page.getByLabel('البريد الإلكتروني').fill(seeded.ownerEmail);
    await page.getByLabel('كلمة المرور').fill('not the password');
    await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
    await expect(page.getByRole('alert')).toHaveText('البريد الإلكتروني أو كلمة المرور غير صحيحة.');
  });

  await test.step('signed in, the branches and the board are Arabic too', async () => {
    await page.getByLabel('كلمة المرور').fill(OWNER_PASSWORD);
    await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
    // The owner enrolled earlier in this file: the second factor is asked, in Arabic too.
    await page.getByRole('button', { name: 'استخدم رمز استرداد' }).click();
    await page.getByLabel('رمز الاسترداد').fill(takeRecoveryCode(seeded.ownerEmail));
    await page.getByRole('button', { name: 'تحقق' }).click();
    await expect(page.getByRole('heading', { name: 'فروعي' })).toBeVisible();
    await page
      .getByTestId(`branches-${seeded.merchantName}`)
      .getByRole('link', { name: seeded.storeName })
      .click();
    await expect(sectionLink(page, 'الطلبات')).toBeVisible();
    await sectionLink(page, 'الطلبات').click();
    await expect(page.getByTestId('column-PLACED')).toContainText('جديد');
    await expect(page.getByTestId('live-status')).toHaveText('مباشر', { timeout: 15_000 });
    // The Arabic layout mirrors: the first board column sits on the right.
    const first = await page.getByTestId('column-PLACED').boundingBox();
    const last = await page.getByTestId('column-WITH_COURIER').boundingBox();
    expect(first && last && first.x > last.x).toBe(true);
  });

  await test.step('switching to English keeps the member where they were', async () => {
    const here = page.url();
    await page.getByTestId('language-switch').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await expect(sectionLink(page, 'Orders')).toBeVisible();
    expect(page.url()).toBe(here);
    await page.getByTestId('language-switch').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  });

  await page.close();
});
