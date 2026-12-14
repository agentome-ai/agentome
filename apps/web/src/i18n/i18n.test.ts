import { afterEach, describe, expect, it } from 'vitest';
import { locale, type Message, sections, setLocale, t, tn } from '.';

const placeholders = (message: Message) =>
  (typeof message === 'string' ? [message] : Object.values(message))
    .flatMap((text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]))
    .filter((name, index, all) => all.indexOf(name) === index)
    .sort();

describe('the dictionaries', () => {
  const entries = Object.entries(sections).flatMap(([section, messages]) =>
    Object.entries(messages).map(([key, pair]) => ({ section, key, pair })),
  );

  it('give no key twice: a later section would quietly win', () => {
    const keys = entries.map(({ key }) => key);
    expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
  });

  it('fill the same {names} in both languages', () => {
    const differing = entries
      .filter(({ pair: [en, ru] }) => placeholders(en).join() !== placeholders(ru).join())
      .map(({ key }) => key);
    expect(differing).toEqual([]);
  });

  it('give a Russian plural its one, few and many', () => {
    const short = entries
      .filter(({ pair: [, ru] }) => typeof ru !== 'string' && !(ru.one && ru.few && ru.many))
      .map(({ key }) => key);
    expect(short).toEqual([]);
  });

  // Words that read the same in both: a Russian string equal to its English is otherwise left out.
  const same = new Set(['auth.field.email', 'admin.license.free', 'admin.trial.activate']);

  it('leave no Russian string untranslated', () => {
    const untranslated = entries
      .filter(({ key, pair: [en, ru] }) => ru === '' || (ru === en && !same.has(key)))
      .map(({ key }) => key);
    expect(untranslated).toEqual([]);
  });
});

describe('t', () => {
  afterEach(() => setLocale(null));

  it('speaks the picked language and fills its names', () => {
    setLocale('ru');
    expect(locale()).toBe('ru');
    expect(t('section.agents')).toBe('Агенты');
    expect(t('settings.tokens.ready', { name: 'CI' })).toBe('CI готов');
    setLocale('en');
    expect(t('settings.tokens.ready', { name: 'CI' })).toBe('CI is ready');
  });

  it('picks the plural for {count}, as Russian counts', () => {
    setLocale('ru');
    expect(t('settings.push.sentMany', { count: 2 })).toBe('Отправлено на 2 устройства.');
    expect(t('settings.push.sentMany', { count: 5 })).toBe('Отправлено на 5 устройств.');
    expect(t('settings.push.sentMany', { count: 21 })).toBe('Отправлено на 21 устройство.');
    setLocale('en');
    expect(t('shell.count.waiting', { count: 3 })).toBe('3 waiting');
  });

  it('keeps the pick for the pages before sign-in, and follows the browser without one', () => {
    setLocale('ru');
    expect(localStorage.getItem('agentome.locale')).toBe('ru');
    expect(document.documentElement.lang).toBe('ru');
    setLocale(null);
    expect(localStorage.getItem('agentome.locale')).toBeNull();
    expect(locale()).toBe(/^ru\b/i.test(navigator.language) ? 'ru' : 'en');
  });

  it('puts elements in a string with tn', () => {
    setLocale('en');
    const parts = tn('shell.license.grace', { ended: 'X', on: 'Y' }) as unknown[];
    expect(parts).toHaveLength(5);
  });
});
