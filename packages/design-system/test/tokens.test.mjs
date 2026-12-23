import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { outputs, render } from '../scripts/generate.mjs';
import { contrast, loadTokens, resolve } from '../scripts/tokens.mjs';

const t = loadTokens();
const colour = (name, mode) => resolve(t, t.semantic[name][mode]);

const TEXT = [
  ...['bg', 'surface', 'surface-sunken'].flatMap((bg) => [
    ['text', bg],
    ['text-muted', bg],
  ]),
  ['primary', 'surface'],
  ['primary', 'bg'],
  ['primary-strong', 'primary-soft'],
  ['on-primary', 'primary'],
  ['on-primary', 'primary-strong'],
  ['on-deep', 'deep'],
  ['on-accent', 'accent'],
  ['on-danger', 'danger'],
  ...['success', 'warning', 'danger', 'info'].flatMap((tone) => [
    [tone, `${tone}-soft`],
    [tone, 'surface'],
  ]),
];

for (const mode of ['light', 'dark']) {
  test(`${mode}: text pairs reach 4.5:1`, () => {
    for (const [fg, bg] of TEXT) {
      const ratio = contrast(colour(fg, mode), colour(bg, mode));
      assert.ok(ratio >= 4.5, `${fg} on ${bg}: ${ratio.toFixed(2)}`);
    }
  });
  test(`${mode}: control edges and large text on the header reach 3:1`, () => {
    assert.ok(contrast(colour('on-header', mode), colour('header', mode)) >= 3);
    for (const bg of ['bg', 'surface']) {
      const ratio = contrast(colour('border-strong', mode), colour(bg, mode));
      assert.ok(ratio >= 3, `border-strong on ${bg}: ${ratio.toFixed(2)}`);
    }
  });
}

test('generated files match tokens.json (run pnpm generate)', async () => {
  const files = await render();
  for (const [name, url] of Object.entries(outputs)) {
    assert.equal(readFileSync(url, 'utf8').replaceAll('\r\n', '\n'), files[name], name);
  }
});

test('component styles use tokens only', () => {
  const css = readFileSync(new URL('../css/components.css', import.meta.url), 'utf8');
  assert.deepEqual(css.match(/#[0-9a-f]{3,8}\b|rgba?\(/gi) ?? [], []);
  const defined = new Set(
    [
      ...readFileSync(outputs.css, 'utf8').matchAll(/(--ws-[\w-]+):/g),
      ...css.matchAll(/(--ws-[\w-]+):/g),
    ].map((m) => m[1]),
  );
  const unknown = [...css.matchAll(/var\((--ws-[\w-]+)/g)]
    .map((m) => m[1])
    .filter((n) => !defined.has(n));
  assert.deepEqual(unknown, []);
});

test('component styles use logical properties, so Arabic and English share them', () => {
  const css = readFileSync(new URL('../css/components.css', import.meta.url), 'utf8');
  const physical = css.match(
    /(margin|padding|border)-(left|right)|[\s;{](left|right):|text-align: (left|right)/g,
  );
  assert.deepEqual(physical ?? [], []);
});
