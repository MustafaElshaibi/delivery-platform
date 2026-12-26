// Fails when a route of openapi.json is missing from docs/api-contracts.md, a table of
// schema.prisma from docs/database-erd.md, a personal or secret field of openapi.json from
// docs/field-access.md, or two API DTO, query or controller classes share a name. Run by
// `pnpm openapi:lint`.
//
// api-contracts.md lists a route in one of two ways, always with the full path after /api/v1:
//   - a table row whose first cell holds the methods (`GET / POST`) and whose second cell holds
//     the paths, each in backticks. Every method of the row applies to every path of the row;
//   - a code span anywhere: `POST /auth/step-up`.
// A path may hold an optional part (`/roles[/:role]`) and alternatives (`approve|reject`).
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const METHOD_LIST = `(?:${METHODS.join('|')})(?:\\s*[/,]\\s*(?:${METHODS.join('|')}))*`;
const METHOD_CELL = new RegExp(`^(${METHOD_LIST})(?:\\s*\\*\\*\\(I\\)\\*\\*)?$`);
const SPAN_WITH_METHOD = new RegExp(`^(${METHOD_LIST})\\s+(/\\S*)`);

const methodsOf = (text) => text.split(/[/,]/).map((m) => m.trim());
// A pipe inside a table cell is written `\|`.
const cellsOf = (row) => row.split(/(?<!\\)\|/).slice(1, -1);
const spansOf = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1].replaceAll('\\|', '|'));

/** Every spelled-out form of a documented path, with parameter names removed. */
export function expandPath(path) {
  const optional = /\[([^[\]]*)\]/.exec(path);
  if (optional) {
    return [optional[1], ''].flatMap((part) => expandPath(path.replace(optional[0], () => part)));
  }
  const clean = path.split('?')[0].replace(/^\/api\/v1(?=\/)/, '');
  return clean.split('/').reduce(
    (paths, segment, index) => {
      const forms = /^[:{]/.test(segment) ? ['{}'] : segment.split('|');
      return paths.flatMap((p) => forms.map((f) => (index === 0 ? f : `${p}/${f}`)));
    },
    [''],
  );
}

export function documentedRoutes(markdown) {
  const routes = new Set();
  const add = (methods, path) => {
    for (const p of expandPath(path)) for (const m of methods) routes.add(`${m} ${p}`);
  };
  for (const line of markdown.split('\n')) {
    for (const span of spansOf(line)) {
      const inline = SPAN_WITH_METHOD.exec(span);
      if (inline) add(methodsOf(inline[1]), inline[2]);
    }
    if (!line.startsWith('|')) continue;
    const [first = '', second = ''] = cellsOf(line);
    const cell = METHOD_CELL.exec(first.trim());
    if (!cell) continue;
    for (const span of spansOf(second)) {
      if (span.startsWith('/')) add(methodsOf(cell[1]), span);
    }
  }
  return routes;
}

export function missingRoutes(openapi, markdown) {
  const documented = documentedRoutes(markdown);
  return Object.entries(openapi.paths).flatMap(([path, item]) =>
    Object.keys(item)
      .map((method) => method.toUpperCase())
      .filter((method) => METHODS.includes(method))
      .filter((method) => expandPath(path).some((p) => !documented.has(`${method} ${p}`)))
      .map((method) => `${method} ${path}`),
  );
}

export function tableNames(schema) {
  return [...schema.matchAll(/^model (\w+) \{$([\s\S]*?)^\}/gm)].map(
    ([, model, body]) => /@@map\("([^"]+)"\)/.exec(body)?.[1] ?? model,
  );
}

/** A table is listed when database-erd.md names it in backticks. */
export function missingTables(schema, markdown) {
  const named = new Set(markdown.split('\n').flatMap(spansOf));
  return tableNames(schema).filter((table) => !named.has(table));
}

/** Field names that hold personal data or a secret (levels L3 and L4 of data-protection.md). */
const PERSONAL_FIELD =
  /^(phone|phoneMasked|email|emailMasked|signInEmail|contact(Name|Phone|Email)|applicantPhone|storePhone|customer(Id|Name|Phone)|courierNotes|address(Label|Details)|location|lat|pin|secret|recoveryCodes|credentials|maskedD\w+|accountNumber|iban|accessToken|refreshToken|(currentP|newP|p)assword)$/;

/** Each personal field needs a line of field-access.md that names its schema and the field. */
export function missingFieldRules(openapi, markdown) {
  const lines = markdown.split('\n').map((line) => new Set(spansOf(line)));
  return Object.entries(openapi.components?.schemas ?? {}).flatMap(([schema, body]) =>
    Object.keys(body.properties ?? {})
      .filter((field) => PERSONAL_FIELD.test(field))
      .filter((field) => !lines.some((names) => names.has(schema) && names.has(field)))
      .map((field) => `${schema}.${field}`),
  );
}

/**
 * openapi.json names a schema after its class, so of two DTO classes with one name only one is
 * written and every route of the other is documented wrongly. Two controllers of one name share
 * operation ids, and two query classes of one name are read for each other, so those are refused
 * too. A DTO class is one whose name ends in `Dto` or that has `@ApiProperty` fields.
 * `sources` is a list of `[path, text]`; the result has one line per repeated name.
 */
export function duplicateApiClassNames(sources) {
  const declared = new Map();
  for (const [path, text] of sources) {
    const classes = [...text.matchAll(/^(?:export )?(?:abstract )?class (\w+)/gm)];
    classes.forEach((match, i) => {
      const [, name] = match;
      const body = text.slice(match.index, classes[i + 1]?.index);
      const isApi = /(?:Dto|Query|Controller)$/.test(name) || /@ApiProperty/.test(body);
      if (isApi) declared.set(name, [...(declared.get(name) ?? []), path]);
    });
  }
  return [...declared]
    .filter(([, paths]) => paths.length > 1)
    .map(([name, paths]) => `${name}: ${paths.join(', ')}`);
}

function sourcesUnder(dir) {
  const root = fileURLToPath(new URL(`../${dir}`, import.meta.url));
  return readdirSync(root, { recursive: true })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
    .filter((file) => !file.startsWith('generated'))
    .sort()
    .map((file) => [`${dir}/${file}`, readFileSync(`${root}/${file}`, 'utf8')]);
}

function main() {
  const read = (path) =>
    readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');
  const openapi = JSON.parse(read('packages/api-spec/openapi.json'));
  const schema = read('apps/api/prisma/schema.prisma');
  const failures = [
    ['docs/api-contracts.md', missingRoutes(openapi, read('docs/api-contracts.md'))],
    ['docs/database-erd.md', missingTables(schema, read('docs/database-erd.md'))],
    ['docs/field-access.md', missingFieldRules(openapi, read('docs/field-access.md'))],
  ].filter(([, missing]) => missing.length > 0);
  for (const [doc, missing] of failures) {
    console.error(`${doc} does not list ${missing.length}:\n  ${missing.join('\n  ')}`);
  }
  const duplicates = duplicateApiClassNames(sourcesUnder('apps/api/src'));
  if (duplicates.length > 0) {
    console.error(`API class names must be unique:\n  ${duplicates.join('\n  ')}`);
  }
  if (failures.length > 0 || duplicates.length > 0) process.exit(1);
  process.stdout.write(
    'Docs list every API route, database table and personal field; API class names are unique.\n',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
