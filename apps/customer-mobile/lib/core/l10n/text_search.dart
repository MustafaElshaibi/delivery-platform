/// Finding names the way people type them. Arabic is often written without hamza or dots
/// ("بقاله" for "بقالة"), so both sides are folded to one spelling before they are compared.
library;

const _folded = {
  'أ': 'ا',
  'إ': 'ا',
  'آ': 'ا',
  'ٱ': 'ا',
  'ى': 'ي',
  'ی': 'ي',
  'ئ': 'ي',
  'ؤ': 'و',
  'ة': 'ه',
  'ک': 'ك',
};

/// Vowel marks and the stretching line, which carry no letter.
final _marks = RegExp('[\u0640\u064B-\u065F\u0670]');
final _foldable = RegExp('[${_folded.keys.join()}\u0660-\u0669]');
final _space = RegExp(r'\s+');

String foldForSearch(String text) => text
    .toLowerCase()
    .replaceAll(_marks, '')
    .replaceAllMapped(
      _foldable,
      (m) => _folded[m[0]!] ?? '${m[0]!.codeUnitAt(0) - 0x0660}',
    );

/// Whether every word of [query] is somewhere in [texts], in any order. "ال" at the start of a
/// word does not have to be there. An empty query matches everything.
bool matchesSearch(String query, Iterable<String?> texts) {
  final text = foldForSearch(texts.nonNulls.join('\n'));
  return foldForSearch(query)
      .split(_space)
      .map((w) => w.length > 3 && w.startsWith('ال') ? w.substring(2) : w)
      .every(text.contains);
}
