import { describe, expect, it } from 'vitest';
import { highlightParts, matches, queryWords } from './search';

describe('search', () => {
  it('matches when every word is in some field, in any case and with or without accents', () => {
    expect(matches('rev ann', 'Review the branch', 'Ann')).toBe(true);
    expect(matches('REVIEW', 'review the branch')).toBe(true);
    expect(matches('resume', 'Write the Résumé')).toBe(true);
    expect(matches('rev bob', 'Review the branch', 'Ann')).toBe(false);
  });

  it('matches everything with an empty query, and skips missing fields', () => {
    expect(matches('  ', 'anything')).toBe(true);
    expect(matches('ann', null, undefined, 'Ann')).toBe(true);
    expect(queryWords('  Two   words ')).toEqual(['two', 'words']);
  });

  it('marks the runs of a text that the words match', () => {
    expect(highlightParts('Review the review', 'rev')).toEqual([
      { text: 'Rev', hit: true },
      { text: 'iew the ', hit: false },
      { text: 'rev', hit: true },
      { text: 'iew', hit: false },
    ]);
    expect(highlightParts('Plain', '')).toEqual([{ text: 'Plain', hit: false }]);
  });
});
