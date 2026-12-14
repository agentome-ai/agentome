import { describe, expect, it } from 'vitest';
import { clipboardKey, unbracketed } from './place-terminal';

describe('unbracketed', () => {
  it('drops the marks of a one-line paste, which Claude Code’s sign-in does not take', () => {
    expect(unbracketed('\x1b[200~abc#def\x1b[201~')).toBe('abc#def');
  });

  it('keeps the marks of a paste of several lines, so a shell does not run them one by one', () => {
    const paste = '\x1b[200~echo one\necho two\x1b[201~';
    expect(unbracketed(paste)).toBe(paste);
  });

  it('leaves typing as it is', () => {
    expect(unbracketed('a')).toBe('a');
    expect(unbracketed('\r')).toBe('\r');
  });
});

describe('clipboardKey', () => {
  const key = (key: string, more: Partial<KeyboardEvent> = {}) => ({
    type: 'keydown',
    key,
    ctrlKey: true,
    altKey: false,
    metaKey: false,
    ...more,
  });

  it('gives Ctrl+V and Ctrl+Shift+V to the browser, to paste', () => {
    expect(clipboardKey(key('v'), false)).toBe(true);
    expect(clipboardKey(key('V'), false)).toBe(true);
  });

  it('gives Ctrl+C to the browser only while text is selected', () => {
    expect(clipboardKey(key('c'), true)).toBe(true);
    expect(clipboardKey(key('c'), false)).toBe(false);
  });

  it('leaves other keys and key-ups to the terminal', () => {
    expect(clipboardKey(key('d'), false)).toBe(false);
    expect(clipboardKey(key('v', { type: 'keyup' }), false)).toBe(false);
    expect(clipboardKey(key('v', { ctrlKey: false }), false)).toBe(false);
  });
});
