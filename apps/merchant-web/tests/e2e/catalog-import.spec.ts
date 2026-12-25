import { readFile } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import { seedOrderingBranch, signIn } from './helpers';

const csv = (name: string, text: string) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(text, 'utf8'),
});

async function downloadMenu(page: Page, button: string): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: button }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('catalog.csv');
  return readFile(await download.path(), 'utf8');
}

/** T-CATALOG-007: download, edit, see every change and error, then save all of it. */
test('the owner imports the menu from a file, in English and in Arabic', async ({ page }) => {
  test.setTimeout(120_000);
  const password = 'saffron e2e passphrase 1';
  const branch = await seedOrderingBranch(password);
  await signIn(page, branch.ownerEmail, password);
  await page.getByRole('link', { name: branch.storeName }).click();
  await page.getByRole('link', { name: 'Menu & products' }).click();
  await page.getByRole('link', { name: 'Import from a file' }).click();
  await expect(page.getByRole('heading', { name: 'Import the menu from a file' })).toBeVisible();

  const menu = await downloadMenu(page, 'Download the menu file');
  expect(menu.startsWith('\ufeff"product_id"')).toBe(true);
  expect(menu).toContain('"Falafel wrap"');

  const chooser = page.getByLabel('CSV file');
  const check = page.getByRole('button', { name: 'Check the file' });
  const preview = page.getByTestId('import-preview');
  const save = page.getByRole('button', { name: 'Save these changes' });
  const newRow = (price: string) =>
    `"","","Drinks","","Mango juice","عصير مانجو","","","","${price}",""\r\n`;
  const edited = menu.replace('"1500.00"', '"1750.00"');

  await test.step('an error is shown with its row and column, and nothing can be saved', async () => {
    await chooser.setInputFiles(csv('menu.csv', edited + newRow('1,500')));
    await check.click();
    const errors = page.getByTestId('import-errors');
    await expect(errors.getByRole('row').nth(1)).toContainText('price');
    await expect(errors.getByRole('row').nth(1)).toContainText('thousands or decimals');
    await expect(errors.getByRole('row').nth(1).getByRole('cell').first()).toHaveText('3');
    await expect(save).toHaveCount(0);
  });

  const good = csv('menu.csv', edited + newRow('٩٠٠'));
  await test.step('the corrected file lists what is new and what changes, old and new', async () => {
    await chooser.setInputFiles(good);
    await check.click();
    await expect(preview.getByTestId('import-summary')).toHaveText(
      'New products: 1. Changed: 1. Unchanged: 0.',
    );
    await expect(preview.getByTestId('import-creates')).toContainText('Mango juice');
    await expect(preview.getByTestId('import-creates')).toContainText('900.00 YER');
    const change = preview.getByTestId('import-changes').getByRole('row').nth(1);
    await expect(change).toContainText('1,500.00 YER');
    await expect(change).toContainText('1,750.00 YER');
    await page.screenshot({ path: 'test-results/catalog-import-en.png', fullPage: true });
  });

  await test.step('a menu changed since the check is refused until it is checked again', async () => {
    const other = await page.context().newPage();
    await other.goto(`/stores/${branch.storeId}/catalog`);
    const card = other.getByTestId('category-Wraps');
    await card.getByRole('button', { name: 'Edit price' }).click();
    await card.getByLabel('New price (YER)').fill('1600');
    await card.getByRole('button', { name: 'Save price' }).click();
    await expect(card).toContainText('1,600.00 YER');
    await other.close();

    await save.click();
    await expect(preview.getByRole('alert')).toContainText('menu changed since this check');
    await page.getByRole('button', { name: 'Check the file again' }).click();
    await expect(preview.getByTestId('import-changes').getByRole('row').nth(1)).toContainText(
      '1,600.00 YER',
    );
  });

  await test.step('saved once, and the menu shows it', async () => {
    await save.click();
    await expect(page.getByRole('status')).toContainText(
      'Saved. New products: 1. Changed products: 1. New categories: 1.',
    );
    await expect(preview).toHaveCount(0);
    // The same file again adds nothing twice.
    await chooser.setInputFiles(good);
    await check.click();
    await expect(page.getByTestId('import-errors')).toContainText('already has this product');
    await page.getByRole('link', { name: 'Menu & products' }).click();
    await expect(page.getByTestId('category-Drinks')).toContainText('900.00 YER');
    await expect(page.getByTestId('category-Wraps')).toContainText('1,750.00 YER');
  });

  await test.step('in Arabic the page runs right to left and takes Arabic titles', async () => {
    await page.getByRole('link', { name: 'Import from a file' }).click();
    await page.getByTestId('language-switch').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { name: 'استيراد القائمة من ملف' })).toBeVisible();
    const arabic = await downloadMenu(page, 'تنزيل ملف القائمة');
    expect(arabic).toContain('"السعر"');
    await page
      .getByLabel('ملف CSV')
      .setInputFiles(csv('menu.csv', arabic.replace('"900.00"', '"950.00"')));
    await page.getByRole('button', { name: 'افحص الملف' }).click();
    await expect(page.getByTestId('import-changes')).toContainText('950.00');
    await page.screenshot({ path: 'test-results/catalog-import-ar.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: 'test-results/catalog-import-ar-phone.png', fullPage: true });
    await page.getByRole('button', { name: 'احفظ هذه التغييرات' }).click();
    await expect(page.getByRole('status')).toContainText('تم الحفظ');
  });
});
