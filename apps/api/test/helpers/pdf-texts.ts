import { inflateSync } from 'node:zlib';

/** The pieces of text a PDF of ours draws, one for each line or cell, in drawing order. */
export function pdfTexts(file: Buffer): string[] {
  const text = file.toString('latin1');
  const objects = new Map(
    [...text.matchAll(/(?<=\n)(\d+) 0 obj\n([^]*?)\nendobj(?=\n)/g)].map((m) => [m[1]!, m[2]!]),
  );
  const unpacked = (id: string) => {
    const body = objects.get(id)!;
    const from = body.indexOf('stream\n') + 'stream\n'.length;
    const to = body.lastIndexOf('\nendstream');
    return inflateSync(Buffer.from(body.slice(from, to), 'latin1')).toString('latin1');
  };
  // Each font's own names: glyph number to the characters it stands for.
  const fonts = new Map<string, Map<string, string>>();
  for (const [, name, id] of /\/Font <<([^>]*)>>/.exec(text)![1]!.matchAll(/\/(\w+) (\d+) 0 R/g)) {
    const unicode = unpacked(/\/ToUnicode (\d+) 0 R/.exec(objects.get(id!)!)![1]!);
    fonts.set(
      name!,
      new Map(
        [...unicode.matchAll(/^<([0-9a-f]{4})> <([0-9a-f]+)>$/gm)].map((m) => [
          m[1]!,
          Buffer.from(m[2]!, 'hex').swap16().toString('utf16le'),
        ]),
      ),
    );
  }
  return [...text.matchAll(/\/Contents (\d+) 0 R/g)].flatMap((page) =>
    [...unpacked(page[1]!).matchAll(/\/(\w+) [\d.]+ Tf [^<]*<([0-9a-f]*)> Tj/g)].map(([, f, hex]) =>
      (hex!.match(/.{4}/g) ?? []).map((glyph) => fonts.get(f!)!.get(glyph) ?? '').join(''),
    ),
  );
}
