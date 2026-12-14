import { useCallback, useEffect, useState } from 'react';
import { type Key, t } from '../i18n';
import { api, monthName } from '../api';

// The license as the API answers it.

export type OverFree = 'agents' | 'teams' | 'server_agents' | 'budgets';

export type License = {
  /** free: no key, within Free; valid, grace: a key; read_only: over Free without one. */
  status: 'free' | 'valid' | 'grace' | 'read_only';
  enterprise: boolean;
  /** The key is a 30-day trial from agentome.ai, which ends without grace. */
  trial: boolean;
  installationId: string;
  id: string | null;
  company: string | null;
  expiresAt: string | null;
  /** The end of the key's grace; null without a key. */
  graceEndsAt: string | null;
  agents: { limit: number | null; active: number; peak: number };
  /** Where the installation is over Free, whatever the key. */
  over: OverFree[];
};

/** What Free allows, as the server counts it. */
export const FREE_AGENTS = 5;

/** Where an installation is over Free, in words for a list. */
const overKeys: Record<OverFree, Key> = {
  agents: 'admin.over.agents',
  teams: 'admin.over.teams',
  server_agents: 'admin.over.server',
  budgets: 'admin.over.budgets',
};
export const overWords = (item: OverFree) => t(overKeys[item], { count: FREE_AGENTS });

/**
 * A day of the license, as formatDate writes one but in UTC: a key "until 2 Nov" ends at its
 * last moment in UTC, which is already 3 Nov east of Greenwich.
 */
export function licenseDay(iso: string): string {
  const date = new Date(iso);
  return `${date.getUTCDate()} ${monthName(date.getUTCMonth())} ${date.getUTCFullYear()}`;
}

/** The license, read once and again every ten minutes: the banner follows a key that ends. */
export function useLicense() {
  const [license, setLicense] = useState<License>();
  const load = useCallback(() => {
    api<License>('/api/license').then(setLicense, () => undefined);
  }, []);
  useEffect(() => {
    load();
    const timer = window.setInterval(load, 10 * 60_000);
    return () => window.clearInterval(timer);
  }, [load]);
  return { license, setLicense, reload: load };
}

/**
 * Whether Enterprise works here: undefined until the license is read, so that nothing
 * is marked on a guess.
 */
export function useEnterprise(): boolean | undefined {
  return useLicense().license?.enterprise;
}
