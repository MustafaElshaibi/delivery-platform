# Report fonts

`ReadexPro-Regular.ttf` and `ReadexPro-Bold.ttf` draw the PDF reports (T-SETTLEMENT-010, `src/platform/documents`). They are Readex Pro, the font of the consoles, under the SIL Open Font License 1.1 ([OFL.txt](OFL.txt)), and hold Arabic, Latin and extended Latin.

They differ from the original in three ways, so the PDF writer needs no shaping library: one weight each instead of a variable font; no OpenType layout tables; and the character map also names the joined Arabic forms (U+FB50 to U+FEFC), which `arabic.ts` picks by the letters beside each one. Inside the file the family is named "Readex Pro Report".

Excel and Word files name a font of the reader's own computer and embed none.

To make them again after a font update:

```sh
pip install fonttools brotli
python3 build.py ../../../../packages/design-system/node_modules/@fontsource-variable/readex-pro/files
```
