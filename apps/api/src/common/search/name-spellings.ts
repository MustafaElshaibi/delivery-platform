/** Letters people write in place of each other in names; the first form is as good as any. */
const ALEF = ['ا', 'أ', 'إ', 'آ'];
const WORD_END = [
  ['ة', 'ه'],
  ['ى', 'ي'],
];
const MOST = 32;

/** What may stand for this letter where it stands: an alef that opens a word, or its last letter. */
function formsAt(word: string, i: number): string[] {
  const letter = word[i]!;
  const opens = i === 0 || (i === 2 && word.startsWith('ال'));
  if (opens && ALEF.includes(letter) && word[i + 1] !== 'ل') return ALEF;
  if (i === word.length - 1) return WORD_END.find((pair) => pair.includes(letter)) ?? [letter];
  return [letter];
}

/**
 * The spellings of a typed name worth looking for: "احمد" also finds "أحمد", and "حمزه" finds
 * "حمزة". What was typed always comes first; at most 32 in all.
 */
export function nameSpellings(typed: string): string[] {
  let found = [''];
  for (const part of typed.split(/(\s+)/)) {
    for (let i = 0; i < part.length; i += 1) {
      const forms = formsAt(part, i);
      const own = part[i]!;
      const all = [own, ...forms.filter((f) => f !== own)];
      const use = found.length * all.length <= MOST ? all : [own];
      found = found.flatMap((start) => use.map((letter) => start + letter));
    }
  }
  return found;
}
