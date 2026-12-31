import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BRAND_DIR, brandFiles, REPORT_LOGO, reportLogoSource } from '../scripts/brand-files.mjs';

const file = (name) => readFileSync(new URL(name, BRAND_DIR));

test('the logo and icon files match the drawings (pnpm brand)', () => {
  for (const [name, [drawing, height]] of Object.entries(brandFiles())) {
    assert.equal(file(`${name}.svg`).toString(), drawing, name);
    assert.doesNotMatch(drawing, /currentColor/, `${name} has its own colours`);
    // The height in the header of the PNG.
    assert.equal(file(`${name}.png`).readUInt32BE(20), height, name);
  }
});

test('reports carry the same logo', async () => {
  const expected = await reportLogoSource((name) => file(`${name}.png`));
  assert.equal(readFileSync(REPORT_LOGO, 'utf8'), expected);
});
