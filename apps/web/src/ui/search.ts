// Search across the app's lists: a query matches an item when every word of it is found in one of
// the item's fields, ignoring case and accents, so "rev ann" finds Ann's review task.

/** Lower case, accents dropped: "Résumé" and "resume" are the same word to a search. */
export const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** The words of a query, normalized; none for an empty one. */
export const queryWords = (query: string) => normalize(query).split(/\s+/).filter(Boolean);

/** Whether the item, read as its fields, matches every word of the query. An empty one matches. */
export function matches(query: string, ...fields: (string | null | undefined)[]): boolean {
  const words = queryWords(query);
  if (words.length === 0) return true;
  const text = normalize(fields.filter(Boolean).join('\n'));
  return words.every((word) => text.includes(word));
}

/**
 * The parts of a text for showing it with the query's words marked: `hit` on each run that
 * matches one of them, as the list's highlight.
 */
export function highlightParts(text: string, query: string): { text: string; hit: boolean }[] {
  const words = queryWords(query);
  if (words.length === 0 || text.length === 0) return [{ text, hit: false }];
  const lower = normalize(text);
  // A normalized character can stand for more than one of the original (an accent dropped):
  // mark the original only where the two line up, which they do for nearly every text.
  if (lower.length !== text.length) return [{ text, hit: false }];
  const marked = new Array<boolean>(text.length).fill(false);
  for (const word of words) {
    let at = lower.indexOf(word);
    while (at !== -1) {
      marked.fill(true, at, at + word.length);
      at = lower.indexOf(word, at + word.length);
    }
  }
  const parts: { text: string; hit: boolean }[] = [];
  for (let index = 0; index < text.length; index++) {
    const last = parts.at(-1);
    if (last && last.hit === marked[index]) last.text += text[index];
    else parts.push({ text: text[index] ?? '', hit: marked[index] ?? false });
  }
  return parts;
}
