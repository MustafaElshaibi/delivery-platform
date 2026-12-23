/** preview/*.html + the package's own files -> dist/, each one page that opens offline. */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

function face(family, weight, file, range) {
  const data = readFileSync(require.resolve(file)).toString('base64');
  return `@font-face{font-family:'${family}';font-weight:${weight};font-display:swap;src:url(data:font/woff2;base64,${data}) format('woff2');unicode-range:${range}}`;
}
const ARABIC = 'U+0600-06FF,U+0750-077F,U+200C-200F,U+FB50-FDFF,U+FE70-FEFC';
const LATIN = 'U+0000-00FF,U+2013-2014,U+2018-201E,U+2022,U+2026,U+20AC,U+2212';
const readex = '@fontsource-variable/readex-pro/files/readex-pro';
const fonts = [
  face('Readex Pro Variable', '160 700', `${readex}-arabic-wght-normal.woff2`, ARABIC),
  face('Readex Pro Variable', '160 700', `${readex}-latin-wght-normal.woff2`, LATIN),
];
const folder = new URL('../preview/images/', import.meta.url);
const images = Object.fromEntries(
  readdirSync(folder).map((file) => [
    file.replace('.webp', ''),
    `data:image/webp;base64,${readFileSync(new URL(file, folder)).toString('base64')}`,
  ]),
);

const parts = {
  '/* @styles */': [...fonts, read('../css/tokens.css'), read('../css/components.css')].join('\n'),
  '<!-- @sprite -->': read('../assets/sprite.svg'),
  '<!-- @logos -->': read('../assets/logos.svg'),
  '"@images"': JSON.stringify(images),
  '"@tokens"': JSON.stringify(JSON.parse(read('../tokens/tokens.json'))),
};
mkdirSync(new URL('../dist/', import.meta.url), { recursive: true });
for (const [source, target] of [
  ['preview.html', 'index.html'],
  ['logos.html', 'logos.html'],
]) {
  let page = read(`../preview/${source}`);
  for (const [mark, content] of Object.entries(parts)) {
    if (page.split(mark).length > 2) throw new Error(`${mark} appears twice in ${source}`);
    page = page.replace(mark, () => content);
  }
  writeFileSync(new URL(`../dist/${target}`, import.meta.url), page);
}
