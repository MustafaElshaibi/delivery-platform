import { MAX_DATA_ROWS, MAX_FILE_BYTES, parseAmount, readImportFile } from './import-file.js';

const read = (text: string) => readImportFile(Buffer.from(text, 'utf8'));
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as { code: string }).code;
  }
  return 'no error';
};

describe('catalogue file amounts (T-CATALOG-007)', () => {
  it.each([
    ['1500', 2, 150000n],
    ['1500.5', 2, 150050n],
    ['0.01', 2, 1n],
    ['0', 2, 0n],
    ['١٥٠٠٫٥٠', 2, 150050n],
    ['۱۵۰۰', 2, 150000n],
    ['١٬٥٠٠', 2, 150000n],
    ['1,500.00', 2, 150000n],
    ['1,234,567', 2, 123456700n],
    ['\u200f١٥٠٠\u200f', 2, 150000n],
    ['1500', 0, 1500n],
    ['1.500', 3, 1500n],
    // The largest accepted amount, exactly: a float would lose the last digits.
    ['10000000000000.00', 2, 1_000_000_000_000_000n],
    ['9007199254740.93', 2, 900719925474093n],
  ])('reads %s with %i decimals exactly', (text, exponent, minor) => {
    expect(parseAmount(text, exponent)).toBe(minor);
  });

  it.each([
    ['1,500', 2, 'AMBIGUOUS_AMOUNT'],
    ['12,50', 2, 'INVALID_AMOUNT'],
    ['1.500,00', 2, 'INVALID_AMOUNT'],
    ['1500.005', 2, 'TOO_PRECISE'],
    ['1500.500', 2, 'TOO_PRECISE'],
    ['1.5', 0, 'TOO_PRECISE'],
    ['-5', 2, 'INVALID_AMOUNT'],
    ['+5', 2, 'INVALID_AMOUNT'],
    ['1.5E+3', 2, 'INVALID_AMOUNT'],
    ['1 500', 2, 'INVALID_AMOUNT'],
    ['1500 YER', 2, 'INVALID_AMOUNT'],
    ['.5', 2, 'INVALID_AMOUNT'],
    ['5.', 2, 'INVALID_AMOUNT'],
    ['=1+1', 2, 'INVALID_AMOUNT'],
    ['1,500٬000', 2, 'INVALID_AMOUNT'],
    ['10000000000000.01', 2, 'AMOUNT_TOO_LARGE'],
    ['99999999999999999999', 2, 'AMOUNT_TOO_LARGE'],
  ])('refuses %s with %i decimals: %s', (text, exponent, problem) => {
    expect(parseAmount(text, exponent)).toBe(problem);
  });
});

describe('catalogue file reading (T-CATALOG-007)', () => {
  it.each([
    ['commas', 'name,price\r\nشاورما,1500\r\n'],
    ['semicolons', 'name;price\nشاورما;1500\n'],
    ['tabs', 'name\tprice\nشاورما\t1500\n'],
    ["Excel's separator line", 'sep=;\nname;price\nشاورما;1500'],
    ['a byte-order mark', '\ufeffname,price\nشاورما,1500\n'],
    ['old Mac line ends', 'name,price\rشاورما,1500\r'],
    ['Arabic titles', 'اسم المنتج,السعر\nشاورما,1500\n'],
  ])('reads %s', (_, text) => {
    const file = read(text);
    expect(file.rows).toHaveLength(1);
    expect(file.rows[0]).toMatchObject({ row: 2, cells: { name: 'شاورما', price: '1500' } });
  });

  it('keeps separators, quotes and line breaks inside a quoted cell, and skips empty rows', () => {
    const file = read('name,description,price\n"A, ""B""","one\ntwo",5\n,,\nC,,6\n');
    expect(file.rows.map((r) => [r.row, r.cells.name, r.cells.description])).toEqual([
      [2, 'A, "B"', 'one\ntwo'],
      [4, 'C', ''],
    ]);
  });

  it('undoes the apostrophe put before a formula, and no other', () => {
    const file = read('name,name_ar\n"\'=SUM(A1)",\'ordinary\n');
    expect(file.rows[0]!.cells).toMatchObject({ name: '=SUM(A1)', name_ar: "'ordinary" });
  });

  it.each([
    ['IMPORT_EMPTY', ''],
    ['IMPORT_EMPTY', 'name,price\n\n'],
    ['IMPORT_UNKNOWN_COLUMN', 'name,prise\nx,1\n'],
    ['IMPORT_UNKNOWN_COLUMN', 'shawarma,1500\n'],
    ['IMPORT_UNKNOWN_COLUMN', 'name,,price\nx,y,1\n'],
    ['IMPORT_DUPLICATE_COLUMN', 'name,price,السعر\nx,1,2\n'],
    ['IMPORT_EXTRA_CELLS', 'name,price\nx,1,500\n'],
    ['IMPORT_BROKEN_QUOTES', 'name,price\n"x,1\n'],
    ['IMPORT_NOT_CSV', 'PK\u0003\u0004rest'],
    ['IMPORT_NOT_CSV', 'name,price\nx\u0000,1\n'],
  ])('refuses the file with %s: %j', (expected, text) => {
    expect(code(() => read(text))).toBe(expected);
  });

  it('refuses another encoding instead of guessing at it', () => {
    // "شاورما" in Windows-1256, and a UTF-16 byte-order mark.
    const arabic1256 = Buffer.from([0x6e, 0x61, 0x6d, 0x65, 0x0a, 0xd4, 0xc7, 0xe6, 0x0a]);
    expect(code(() => readImportFile(arabic1256))).toBe('IMPORT_NOT_UTF8');
    expect(code(() => readImportFile(Buffer.from('\ufeffname\n', 'utf16le')))).toBe(
      'IMPORT_NOT_UTF8',
    );
  });

  it('limits the size and the number of rows', () => {
    expect(code(() => readImportFile(Buffer.alloc(MAX_FILE_BYTES + 1, 'a')))).toBe(
      'IMPORT_TOO_LARGE',
    );
    const rows = (n: number) => `name,price\n${'x,1\n'.repeat(n)}`;
    expect(read(rows(MAX_DATA_ROWS)).rows).toHaveLength(MAX_DATA_ROWS);
    expect(code(() => read(rows(MAX_DATA_ROWS + 1)))).toBe('IMPORT_TOO_MANY_ROWS');
  });
});
