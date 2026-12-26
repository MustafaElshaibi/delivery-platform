/**
 * tokens/tokens.json -> css/tokens.css, css/tailwind.css and the Dart constants in mobile-core.
 * assets/map-icons.json -> the same drawings for the maps of the phone apps.
 * The outputs are committed; test/tokens.test.mjs fails when they are stale.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';
import { loadTokens, resolve } from './tokens.mjs';

const NOTE =
  'Generated from packages/design-system/tokens/tokens.json (pnpm generate). Do not edit.';

export const outputs = {
  css: new URL('../css/tokens.css', import.meta.url),
  tailwind: new URL('../css/tailwind.css', import.meta.url),
  dart: new URL('../../mobile-core/lib/src/design/wassel_tokens.dart', import.meta.url),
  mapIcons: new URL('../../mobile-core/lib/src/map/map_icon_paths.dart', import.meta.url),
};

const kebabRef = (value) => {
  const ref = /^\{(\w+)\.(\w+)\}$/.exec(value);
  return ref ? `var(--ws-${ref[1]}-${ref[2]})` : value;
};

function themeLines(t, mode) {
  const lines = [`color-scheme: ${mode};`];
  for (const [name, def] of Object.entries(t.semantic)) {
    let value = def.derived?.[mode] ?? kebabRef(def[mode]);
    // The dashboard's colours (T-BRAND-002) are set on <html> as --brand-*.
    if (def.brand) {
      value = `var(--brand-${name}${mode === 'dark' ? '-dark' : ''}, ${value})`;
    }
    lines.push(`--ws-${name}: ${value};`);
  }
  for (const [name, def] of Object.entries(t.tile)) {
    lines.push(`--ws-tile-${name}: ${kebabRef(def[mode])};`);
  }
  for (const [name, def] of Object.entries(t.shadow)) {
    lines.push(`--ws-shadow-${name}: ${def[mode]};`);
  }
  return lines.join('\n');
}

function tokensCss(t) {
  const base = [];
  for (const [ramp, steps] of Object.entries(t.color)) {
    for (const [step, hex] of Object.entries(steps)) base.push(`--ws-${ramp}-${step}: ${hex};`);
  }
  for (const [name, def] of Object.entries(t.font)) base.push(`--ws-font-${name}: ${def.css};`);
  for (const [name, d] of Object.entries(t.type)) {
    base.push(
      `--ws-type-${name}: ${d.weight} ${d.size / 16}rem / ${d.line / d.size} var(--ws-font-${d.font});`,
    );
  }
  for (const [name, px] of Object.entries(t.space)) base.push(`--ws-space-${name}: ${px}px;`);
  for (const [name, px] of Object.entries(t.radius)) base.push(`--ws-radius-${name}: ${px}px;`);
  for (const [name, px] of Object.entries(t.size)) base.push(`--ws-size-${name}: ${px}px;`);
  for (const [name, ms] of Object.entries(t.motion)) base.push(`--ws-motion-${name}: ${ms}ms;`);
  base.push('--ws-ease: cubic-bezier(0.2, 0.8, 0.2, 1);');
  return `/* ${NOTE} */
:root { ${base.join('\n')} }
:root, [data-theme='light'] { ${themeLines(t, 'light')} }
[data-theme='dark'] { ${themeLines(t, 'dark')} }
@media (prefers-color-scheme: dark) { [data-theme='system'] { ${themeLines(t, 'dark')} } }`;
}

function tailwindCss(t) {
  const lines = [];
  for (const name of Object.keys(t.semantic)) lines.push(`--color-${name}: var(--ws-${name});`);
  for (const name of Object.keys(t.tile))
    lines.push(`--color-tile-${name}: var(--ws-tile-${name});`);
  for (const name of Object.keys(t.font)) lines.push(`--font-${name}: var(--ws-font-${name});`);
  for (const name of Object.keys(t.radius))
    lines.push(`--radius-${name}: var(--ws-radius-${name});`);
  for (const name of Object.keys(t.shadow))
    lines.push(`--shadow-${name}: var(--ws-shadow-${name});`);
  return `/* ${NOTE}
   Import after tailwindcss and tokens.css: gives bg-surface, text-text-muted, rounded-card… */
@theme inline { ${lines.join('\n')} }`;
}

const camel = (s) => s.replace(/-(\w)/g, (_, c) => c.toUpperCase());
const argb = (hex) => `0xFF${hex.slice(1).toUpperCase()}`;

function dart(t) {
  const colours = (mode) =>
    [
      ...Object.entries(t.semantic).map(([n, d]) => [camel(n), d[mode]]),
      ...Object.entries(t.tile).map(([n, d]) => [camel(`tile-${n}`), d[mode]]),
    ]
      .map(([n, v]) => `    ${n}: ${argb(resolve(t, v))},`)
      .join('\n');
  const names = [
    ...Object.keys(t.semantic).map(camel),
    ...Object.keys(t.tile).map((n) => camel(`tile-${n}`)),
  ];
  const doubles = (cls, doc, entries, prefix = '') => `
/// ${doc}
abstract final class ${cls} {
${Object.entries(entries)
  .map(([n, px]) => `  static const double ${prefix}${camel(n)} = ${px};`)
  .join('\n')}
}
`;
  return `// ${NOTE}

/// Colours of one theme as ARGB values (\`Color(colors.primary)\`), like \`Branding\`.
class WasselColors {
  const WasselColors({
${names.map((n) => `    required this.${n},`).join('\n')}
  });

  static const light = WasselColors(
${colours('light')}
  );

  static const dark = WasselColors(
${colours('dark')}
  );

${names.map((n) => `  final int ${n};`).join('\n')}
}

/// One text style: family, size and line height in logical pixels, weight 100 to 900.
class WasselType {
  const WasselType(this.family, this.size, this.line, this.weight);

  final String family;
  final double size;
  final double line;
  final int weight;

${Object.entries(t.type)
  .map(
    ([n, d]) =>
      `  static const ${camel(n)} = WasselType('${t.font[d.font].family}', ${d.size}, ${d.line}, ${d.weight});`,
  )
  .join('\n')}
}
${doubles('WasselSpace', 'Spacing steps.', t.space, 's')}${doubles('WasselRadius', 'Corner radii.', t.radius)}${doubles('WasselSize', 'Control heights and the smallest touch target.', t.size)}
/// Animation lengths. Use zero when the platform asks for reduced motion.
abstract final class WasselMotion {
${Object.entries(t.motion)
  .map(([n, ms]) => `  static const ${n} = Duration(milliseconds: ${ms});`)
  .join('\n')}
}
`;
}

function mapIconsDart() {
  const icons = JSON.parse(
    readFileSync(new URL('../assets/map-icons.json', import.meta.url), 'utf8'),
  );
  return `// Generated from packages/design-system/assets/map-icons.json (pnpm generate). Do not edit.

/// Line drawings on a 24 by 24 grid, as SVG path data (M, L, H, V, C, A and Z only).
enum MapIcon {
${Object.entries(icons)
  // As dart format writes it: on one line when that fits into 80 characters.
  .map(([n, d]) => (n.length + d.length <= 73 ? `  ${n}('${d}')` : `  ${n}(\n    '${d}',\n  )`))
  .join(',\n')};

  const MapIcon(this.path);

  final String path;
}
`;
}

export async function render() {
  const t = loadTokens();
  const css = (source) =>
    prettier.format(source, { parser: 'css', singleQuote: true, printWidth: 100 });
  return {
    css: await css(tokensCss(t)),
    tailwind: await css(tailwindCss(t)),
    dart: dart(t),
    mapIcons: mapIconsDart(),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = await render();
  for (const [name, url] of Object.entries(outputs)) writeFileSync(url, files[name]);
}
