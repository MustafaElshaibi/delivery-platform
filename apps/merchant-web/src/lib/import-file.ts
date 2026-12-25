/** The largest file the API takes (T-CATALOG-007). */
export const MAX_IMPORT_BYTES = 512 * 1024;

/** The bytes as they are on disk, so the API sees the real encoding and refuses a wrong one. */
export function toBase64(bytes: Uint8Array): string {
  let text = '';
  // In pieces: one call with every byte as an argument overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

export function saveTextFile(name: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
