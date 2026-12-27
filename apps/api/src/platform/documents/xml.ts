/** Text safe inside XML: escaped, and without the control characters XML 1.0 cannot carry. */
export function xmlText(value: string): string {
  return value
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export const RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
export const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';

/** Title and creation time of an Office file (docProps/core.xml). */
export function coreProperties(title: string, language: string, at: Date): string {
  const time = `${at.toISOString().slice(0, 19)}Z`;
  return (
    `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ` +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `<dc:title>${xmlText(title)}</dc:title><dc:language>${language}</dc:language>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${time}</dcterms:created></cp:coreProperties>`
  );
}

export function relationships(items: readonly { id: string; type: string; target: string }[]) {
  const rows = items.map(
    (r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"/>`,
  );
  return `${XML_HEAD}<Relationships xmlns="${RELATIONSHIPS}">${rows.join('')}</Relationships>`;
}

export function contentTypes(
  overrides: readonly [part: string, type: string][],
  image: { type: string } | null,
): string {
  const picture = image
    ? `<Default Extension="${imageExtension(image.type)}" ContentType="${image.type}"/>`
    : '';
  const parts = overrides.map(
    ([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`,
  );
  return (
    `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    `<Default Extension="xml" ContentType="application/xml"/>${picture}${parts.join('')}</Types>`
  );
}

export const imageExtension = (type: string) => (type === 'image/png' ? 'png' : 'jpeg');
