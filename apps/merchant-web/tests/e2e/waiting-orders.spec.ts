import { expect, type Page, test } from '@playwright/test';
import { orderRefOf, passReminderTime, placeOrder, seedOrderingBranch, signIn } from './helpers';

/**
 * The reminder to the store (T-ORDER-016): the alert on every page of the portal, its sound, the
 * browser that blocks sound until a click, and the live connection being down.
 */

/**
 * Stands in for the browser's audio: silent until the first click or key press of the page (the
 * autoplay rule), and counts the tones started.
 */
async function fakeAudio(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let gesture = false;
    for (const type of ['pointerdown', 'keydown']) {
      window.addEventListener(type, () => (gesture = true), true);
    }
    const counters = window as unknown as { tones: number };
    counters.tones = 0;
    const param = { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} };
    class FakeAudioContext extends EventTarget {
      state = 'suspended';
      currentTime = 0;
      destination = {};
      resume() {
        if (!gesture) return new Promise<void>(() => {});
        this.state = 'running';
        this.dispatchEvent(new Event('statechange'));
        return Promise.resolve();
      }
      createOscillator() {
        return {
          type: '',
          frequency: { value: 0 },
          connect: (next: unknown) => next,
          start: () => (counters.tones += 1),
          stop: () => {},
        };
      }
      createGain() {
        return { gain: param, connect: () => {} };
      }
    }
    window.AudioContext = FakeAudioContext as unknown as typeof AudioContext;
  });
}

const tones = (page: Page) => page.evaluate(() => (window as unknown as { tones: number }).tones);

test('an unanswered order alerts the store on any page until it is answered', async ({ page }) => {
  const password = 'cedar e2e passphrase 1';
  const branch = await seedOrderingBranch(password);
  await fakeAudio(page);
  // The live connection never opens: the alert must come from polling alone.
  await page.routeWebSocket(/socket\.io/, (socket) => void socket.close());

  await signIn(page, branch.ownerEmail, password);
  // Loaded anew, on a page that is not the order board: nothing has been clicked yet.
  await page.goto('/account');
  const alert = page.getByTestId('waiting-alert');
  const order = await placeOrder(branch);
  const ref = await orderRefOf(order);
  const line = page.getByTestId(`waiting-alert-${order}`);

  await test.step('nothing before the reminder time; then the order and the time left', async () => {
    await page.waitForTimeout(6000);
    await expect(alert).toHaveCount(0);
    await passReminderTime(order);
    await expect(line).toBeVisible({ timeout: 15_000 });
    await expect(line).toContainText(`Order ${ref}`);
    await expect(line).toContainText(branch.storeName);
    await expect(line).toContainText(/[0-7]:\d\d left to accept/);
    await expect(alert).toContainText('An order is waiting for your answer');
    await expect(page.getByRole('region', { name: /waiting for your answer/ })).toBeVisible();
    await expect(page.getByTestId('waiting-announcement')).toContainText(ref);
  });

  await test.step('the blocked sound is explained; one click turns it on', async () => {
    await expect(alert).toContainText('blocking the alert sound until you click');
    expect(await tones(page)).toBe(0);
    await alert.getByRole('button', { name: 'Turn on sound' }).click();
    await expect.poll(() => tones(page)).toBeGreaterThanOrEqual(3);
    await expect(alert).not.toContainText('blocking the alert sound');
  });

  await test.step('it sounds again while the order waits', async () => {
    const before = await tones(page);
    await expect.poll(() => tones(page), { timeout: 20_000 }).toBeGreaterThan(before);
  });

  await test.step('in Arabic it reads right to left', async () => {
    await page.getByTestId('language-switch').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(line).toBeVisible({ timeout: 15_000 });
    await expect(alert).toContainText('طلب بانتظار ردّك');
    await expect(line).toContainText(ref);
    await page.getByTestId('language-switch').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  });

  await test.step('answering on the board takes the alert away', async () => {
    await line.getByRole('link', { name: 'Open orders' }).click();
    const card = page.getByTestId(`order-${order}`);
    await expect(alert).toBeVisible();
    await card.getByRole('button', { name: 'Accept' }).click();
    await expect(page.getByTestId('column-ACCEPTED').getByTestId(`order-${order}`)).toBeVisible();
    await expect(alert).toHaveCount(0);
  });
});
