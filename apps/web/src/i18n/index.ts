import type { Locale } from '@agentome/shared';
import { Fragment, createElement, type ReactNode, useSyncExternalStore } from 'react';
import { admin } from './admin';
import { auth } from './auth';
import { chat } from './chat';
import { common } from './common';
import { settings } from './settings';
import { shell } from './shell';

// The web app's two languages, without a library: each section's file holds every string as
// [English, Russian], so a string without its translation does not compile. A person's pick is
// on their account (users.locale) and cached here for the pages before sign-in; without one, the
// browser's language decides.

export type { Locale };
/** A plural takes Intl.PluralRules' categories: English needs one and other, Russian few and many. */
export type Message = string | ({ other: string } & Partial<Record<Intl.LDMLPluralRule, string>>);
export type Messages = Record<string, readonly [en: Message, ru: Message]>;

export const dictionary = { ...common, ...shell, ...auth, ...settings, ...admin, ...chat };
export type Key = keyof typeof dictionary;
export const sections: Record<string, Messages> = { common, shell, auth, settings, admin, chat };

const STORED = 'agentome.locale';
const index: Record<Locale, 0 | 1> = { en: 0, ru: 1 };

const fromBrowser = (): Locale =>
  typeof navigator !== 'undefined' && /^ru\b/i.test(navigator.language) ? 'ru' : 'en';

function stored(): Locale | undefined {
  try {
    const value = localStorage.getItem(STORED);
    return value === 'en' || value === 'ru' ? value : undefined;
  } catch {
    // Storage is off in some private windows: the browser's language does.
    return undefined;
  }
}

let current: Locale = stored() ?? fromBrowser();
const listeners = new Set<() => void>();

/** The language the app speaks now. */
export const locale = (): Locale => current;

/** Speaks the person's language: theirs from the account, or null for the browser's. */
export function setLocale(next: Locale | null) {
  try {
    if (next) localStorage.setItem(STORED, next);
    else localStorage.removeItem(STORED);
  } catch {
    // As above: the account still keeps the pick.
  }
  const resolved = next ?? fromBrowser();
  if (typeof document !== 'undefined') document.documentElement.lang = resolved;
  if (resolved === current) return;
  current = resolved;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The current language, re-rendering the component when it changes. */
export const useLocale = () => useSyncExternalStore(subscribe, locale);

function pick(key: Key, count: unknown): string {
  const message: Message = dictionary[key][index[current]];
  if (typeof message === 'string') return message;
  const rule = typeof count === 'number' ? new Intl.PluralRules(current).select(count) : 'other';
  return message[rule] ?? message.other;
}

const formatted = (value: string | number) =>
  typeof value === 'number' ? new Intl.NumberFormat(current).format(value) : value;

/** The string in the current language, its {name}s filled in; {count} picks the plural. */
export function t(key: Key, params?: Record<string, string | number>): string {
  const text = pick(key, params?.count);
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? formatted(params[name] as string | number) : whole,
  );
}

/** As t, for a string that holds elements: a link, a key, a strong name. */
export function tn(key: Key, params: Record<string, ReactNode>): ReactNode {
  const parts = pick(key, params.count).split(/\{(\w+)\}/);
  return parts.map((part, i) =>
    // Odd parts are the names between the braces.
    createElement(Fragment, { key: i }, i % 2 === 1 ? (params[part] ?? `{${part}}`) : part),
  );
}
