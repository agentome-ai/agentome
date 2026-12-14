import { afterEach, describe, expect, it, vi } from 'vitest';

// The search's hint names the keys of the person's own keyboard: ⌘K on a Mac, an iPhone or an
// iPad, Ctrl K everywhere else. Read once, when the module loads.
async function keyOn(userAgent: string) {
  vi.resetModules();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  return (await import('./sections')).paletteKey;
}

describe('the search hint', () => {
  afterEach(() => vi.restoreAllMocks());

  it('says ⌘K on a Mac', async () => {
    expect(
      await keyOn(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
      ),
    ).toBe('⌘K');
  });

  it('says Ctrl K on Windows and Linux', async () => {
    expect(
      await keyOn(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
      ),
    ).toBe('Ctrl K');
    expect(
      await keyOn(
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
      ),
    ).toBe('Ctrl K');
  });
});
