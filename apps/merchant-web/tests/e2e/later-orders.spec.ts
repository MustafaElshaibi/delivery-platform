import { expect, test } from '@playwright/test';
import {
  addMember,
  adenLocal,
  allowLaterOrders,
  cancellationAlert,
  customerCancels,
  orderRefOf,
  passCancellationDeadline,
  placeLaterOrder,
  seedOrderingBranch,
  signIn,
} from './helpers';

/**
 * Orders for a later time in the portal (T-ORDER-011, D-100 to D-116, D-134): the branch switches
 * them on, an order waits until it can be started, the alerts to start and about a cancellation,
 * and the warning before a closure or a pause.
 */

const password = 'juniper e2e passphrase';
test('a branch takes orders for later, from the switch to a cancellation', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const branch = await seedOrderingBranch(password);
  await signIn(page, branch.ownerEmail, password);
  const branchPage = `/stores/${branch.storeId}`;
  const boardPage = `${branchPage}/orders`;
  const card = page.getByTestId('later-orders');
  const state = page.getByTestId('later-orders-state');

  await test.step('off: the reason in words, and nothing new on the board', async () => {
    await page.goto(branchPage);
    await expect(state).toContainText('not offered in your market yet');
    await expect(card.getByRole('button')).toHaveCount(0);
    await page.goto(boardPage);
    await expect(page.getByTestId('column-PLACED')).toBeVisible();
    await expect(page.getByTestId('upcoming-orders')).toHaveCount(0);
  });

  await test.step('allowed by the platform: the owner switches it on', async () => {
    await allowLaterOrders(branch);
    await page.goto(branchPage);
    await expect(state).toContainText('Switched off');
    await expect(card).toContainText('delivery window of 60 minutes');
    const save = card.getByRole('button', { name: 'Save later-order settings' });
    await expect(save).toBeEnabled();
    await card.getByLabel('Shortest notice (minutes)').fill('2000');
    await expect(card).toContainText('A whole number from 1 to 1440');
    await expect(save).toBeDisabled();
    await card.getByLabel('Shortest notice (minutes)').fill('١٨٠');
    await card.getByLabel('Accept orders for later').check();
    await save.click();
    await expect(card).toContainText('Later-order settings saved.');
    await expect(state).toContainText('can choose a later time');
    await page.reload();
    await expect(card.getByLabel('Shortest notice (minutes)')).toHaveValue('180');
  });

  await test.step('staff see the state but cannot change it', async () => {
    const email = await addMember(branch, 'STAFF', password);
    const context = await browser.newContext();
    const staff = await context.newPage();
    await signIn(staff, email, password);
    await staff.goto(branchPage);
    const theirs = staff.getByTestId('later-orders');
    await expect(theirs).toContainText('180 minutes');
    await expect(theirs.getByRole('button')).toHaveCount(0);
    await expect(theirs.getByRole('textbox')).toHaveCount(0);
    await context.close();
  });

  const order = await placeLaterOrder(branch);
  const ref = await orderRefOf(order);
  const boardCard = page.getByTestId(`order-${order}`);
  const upcoming = page.getByTestId(`upcoming-${order}`);

  await test.step('it arrives marked with its window, and is accepted into Upcoming', async () => {
    await page.goto(boardPage);
    await expect(boardCard.getByTestId('delivery-window')).toContainText('For later');
    await expect(boardCard.getByTestId('delivery-window')).toContainText(/\d\d:\d\d–\d\d:\d\d/);
    await expect(boardCard.getByTestId('start-by')).toContainText('Start by');
    await boardCard.getByRole('button', { name: 'Accept' }).click();
    await expect(upcoming).toBeVisible();
    await expect(boardCard).toHaveCount(0);
  });

  await test.step('before the deadline it cannot be started, and says why', async () => {
    await upcoming.getByRole('button', { name: ref }).click();
    const panel = page.getByTestId('order-panel');
    await expect(panel.getByTestId('start-not-yet')).toContainText('can still cancel');
    await expect(panel.getByTestId('start-by')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Start preparing' })).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  await test.step('when it is time, every page says so and the board has it again', async () => {
    await page.goto('/account');
    await expect(page.getByTestId('start-alert')).toHaveCount(0);
    await passCancellationDeadline(order, 0);
    const line = page.getByTestId(`start-alert-${order}`);
    await expect(line).toBeVisible({ timeout: 25_000 });
    await expect(line).toContainText(`Order ${ref}`);
    await expect(line).toContainText('Start by');
    await expect(page.getByTestId('start-announcement')).toContainText(ref);
    await line.getByRole('link', { name: 'Open orders' }).click();
    await expect(page.getByTestId('column-ACCEPTED').getByTestId(`order-${order}`)).toBeVisible();
    await boardCard.getByRole('button', { name: 'Start preparing' }).click();
    await expect(page.getByTestId('column-PREPARING').getByTestId(`order-${order}`)).toBeVisible();
    await expect(page.getByTestId('start-alert')).toHaveCount(0);
  });

  const second = await placeLaterOrder(branch);
  const secondRef = await orderRefOf(second);

  await test.step('a customer cancels an accepted one: the alert stays until dismissed', async () => {
    await page.goto(boardPage);
    await page.getByTestId(`order-${second}`).getByRole('button', { name: 'Accept' }).click();
    await expect(page.getByTestId(`upcoming-${second}`)).toBeVisible();
    await page.goto('/account');
    await customerCancels(second, branch.storeId, branch.ownerEmail);
    const line = page.getByTestId(`cancelled-alert-${second}`);
    await expect(line).toBeVisible({ timeout: 20_000 });
    await expect(line).toContainText(`Order ${secondRef}`);
    await expect(line).toContainText('The customer cancelled it. Do not prepare it.');
    await expect(page.getByTestId('cancelled-announcement')).toContainText(secondRef);
    await page.reload();
    await expect(line).toBeVisible({ timeout: 20_000 });
    await line.getByRole('button', { name: /Dismiss the alert/ }).click();
    await expect(page.getByTestId('cancelled-alert')).toHaveCount(0);
    await page.reload();
    await page.waitForTimeout(6000);
    await expect(page.getByTestId('cancelled-alert')).toHaveCount(0);
    // D-140: the same alert says when support cancelled.
    await cancellationAlert(
      second,
      branch.storeId,
      branch.ownerEmail,
      'ORDER_CANCELLED_BY_SUPPORT',
    );
    await expect(line).toContainText('Support cancelled it.', { timeout: 20_000 });
    await line.getByRole('button', { name: /Dismiss the alert/ }).click();
    await expect(page.getByTestId('cancelled-alert')).toHaveCount(0);
  });

  const third = await placeLaterOrder(branch);

  await test.step('a closure or a pause shows the later orders first; nothing is cancelled', async () => {
    await page.goto(boardPage);
    await page.getByTestId(`order-${third}`).getByRole('button', { name: 'Accept' }).click();
    await expect(page.getByTestId(`upcoming-${third}`)).toBeVisible();
    await page.goto(branchPage);
    const dialog = page.getByTestId('affected-orders');
    await page.getByRole('button', { name: 'Pause branch' }).click();
    await expect(dialog).toContainText('Nothing is cancelled by itself');
    await expect(dialog.getByTestId(`affected-${third}`)).toBeVisible();
    await dialog.getByRole('button', { name: 'Go back' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Pause branch' })).toBeVisible();

    await page.getByLabel('Closed from (Asia/Aden time)').fill(adenLocal(5));
    await page.getByLabel('Until (Asia/Aden time)').fill(adenLocal(4 * 24 * 60));
    await page.getByLabel('Reason').first().fill('Kitchen repairs');
    await page.getByRole('button', { name: 'Add closure' }).click();
    await expect(dialog).toContainText('contact support');
    await expect(dialog.getByTestId(`affected-${third}`)).toBeVisible();
    await dialog.getByRole('button', { name: 'Add the closure anyway' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('Kitchen repairs')).toBeVisible();
    await page.goto(boardPage);
    await expect(page.getByTestId(`upcoming-${third}`)).toBeVisible();
  });
});
