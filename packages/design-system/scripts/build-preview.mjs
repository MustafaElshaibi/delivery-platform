/** preview/preview.html + the package's own files -> dist/index.html, one page that opens offline. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

function face(family, weight, file, range) {
  const data = readFileSync(require.resolve(file)).toString('base64');
  return `@font-face{font-family:'${family}';font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${data}) format('woff2');unicode-range:${range}}`;
}
const ARABIC = 'U+0600-06FF,U+0750-077F,U+200C-200F,U+FB50-FDFF,U+FE70-FEFC';
const LATIN = 'U+0000-00FF,U+2013-2014,U+2018-201E,U+2022,U+2026,U+20AC,U+2212';
const display = '@fontsource-variable/alexandria/files/alexandria';
const text = '@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic';
const fonts = [
  face('Alexandria Variable', '100 900', `${display}-arabic-wght-normal.woff2`, ARABIC),
  face('Alexandria Variable', '100 900', `${display}-latin-wght-normal.woff2`, LATIN),
  ...[400, 500, 600].flatMap((w) => [
    face('IBM Plex Sans Arabic', w, `${text}-arabic-${w}-normal.woff2`, ARABIC),
    face('IBM Plex Sans Arabic', w, `${text}-latin-${w}-normal.woff2`, LATIN),
  ]),
];

const parts = {
  '/* @styles */': [...fonts, read('../css/tokens.css'), read('../css/components.css')].join('\n'),
  '<!-- @sprite -->': read('../assets/sprite.svg'),
  '"@tokens"': JSON.stringify(JSON.parse(read('../tokens/tokens.json'))),
};
let page = read('../preview/preview.html');
for (const [mark, content] of Object.entries(parts)) {
  if (page.split(mark).length !== 2) throw new Error(`Expected one ${mark} in preview.html`);
  page = page.replace(mark, () => content);
}
mkdirSync(new URL('../dist/', import.meta.url), { recursive: true });
writeFileSync(new URL('../dist/index.html', import.meta.url), page);
