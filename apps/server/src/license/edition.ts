import type { Db } from '@agentome/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { AppError } from '../errors.js';
import { IdParams } from '../protocol.js';

// The edition: what the server is built with. The core, everything outside an `ee/` folder,
// is under the Apache License 2.0 and runs alone as the Community edition: Free's limits, no
// license key, no monthly budgets to hold runs back, no agent quality. The Enterprise edition is
// src/ee/, under its own commercial license (src/ee/LICENSE): it reads license keys and adds the
// features a key unlocks. The core never imports src/ee/ by name, so it builds, type-checks and
// runs with the folder deleted; the server looks for it once at start (loadEdition).

/** What Free allows. */
export const FREE = { agents: 5, teams: 1 } as const;

/** What Enterprise adds, as a refusal names it. */
export type EnterpriseFeature =
  'agents' | 'teams' | 'server_agents' | 'budgets' | 'analytics' | 'keycloak';

const featureWords: Record<EnterpriseFeature, string> = {
  agents: `More than ${FREE.agents} active agents need a license key.`,
  teams: 'More than one team needs a license key.',
  server_agents: 'Agents on the server need a license key.',
  budgets: 'Monthly budgets need a license key.',
  analytics: "An agent's quality needs a license key.",
  keycloak: 'Sign-in with Keycloak needs a license key.',
};

export const licenseRequired = (feature: EnterpriseFeature) =>
  new AppError(
    'license_required',
    `${featureWords[feature]} Without one Agentome is Free; an admin adds a key in Admin → License.`,
  );

/** What a license key carries, as its owner signed it. */
export type LicenseTerms = {
  id: string;
  company: string;
  issuedAt: string;
  expiresAt: string;
  agents: number | null;
  /** The installation it is made out to; without one the key works anywhere. */
  installation?: string;
  /** A trial key, signed by agentome.ai's trial pair rather than the owner's. */
  trial?: boolean;
};

/** The database, or a transaction in it. */
export type Reader = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

/** What a budget check needs of an agent: its limit, and whether its owner let it go on. */
export type BudgetedAgent = {
  id: string;
  name: string;
  budget: unknown;
  budgetResumedAt: Date | null;
};

export type Edition = {
  readonly name: 'community' | 'enterprise';
  /** What a license key licenses, or invalid_license saying what is wrong with it. */
  readLicense(key: string): LicenseTerms;
  /**
   * Refuses a new run, or a model call of one, whose agent's or project's month is spent.
   * Thrown before anything is written, so a caller in a transaction keeps the rest of its work.
   */
  requireBudget(db: Reader, taskId: string): Promise<void>;
  /** The same for one agent's own month: a run of a team's lead for its chat. */
  requireAgentBudget(db: Reader, agent: BudgetedAgent): Promise<void>;
  /** After a run's costs are in: notifications for owners near their limit, by id, to push. */
  notifyBudget(db: Db, runId: string): Promise<string[]>;
  /** Routes of the edition's own features, registered with the rest of the API. */
  routes?: FastifyPluginAsyncZod<{ db: Db }>;
};

/**
 * The Enterprise routes as the Community edition answers them: license_required, as a Free
 * installation of the Enterprise edition does, so clients and the management MCP see one API.
 */
const enterpriseOnly: FastifyPluginAsyncZod<{ db: Db }> = async (app) => {
  app.addHook('onRequest', app.requireSession);
  const refuse = async () => {
    throw licenseRequired('analytics');
  };
  app.get(
    '/api/agents/:id/quality',
    {
      schema: {
        summary: "The agent's last 30 days, with a license key: Enterprise",
        params: IdParams,
      },
    },
    refuse,
  );
  app.post(
    '/api/agents/:id/review',
    {
      schema: {
        summary: 'Starts the agent reviewing its last 30 days, with a license key: Enterprise',
        params: IdParams,
      },
    },
    refuse,
  );
};

/** The core alone: no key is ever good, and budgets are never set, so nothing holds a run back. */
export const communityEdition: Edition = {
  name: 'community',
  routes: enterpriseOnly,
  readLicense() {
    throw new AppError(
      'invalid_license',
      'This build of Agentome is the Community edition, which takes no license key. License keys work in the Enterprise edition, the official image and packages.',
    );
  },
  requireBudget: async () => {},
  requireAgentBudget: async () => {},
  notifyBudget: async () => [],
};

let current: Edition = communityEdition;
const listeners = new Set<() => void>();

/** The edition the server runs as. */
export const edition = (): Edition => current;

/** Runs `listener` whenever the edition changes: caches of what it decided are dropped. */
export function onEditionChange(listener: () => void): void {
  listeners.add(listener);
}

export function useEdition(next: Edition): void {
  current = next;
  for (const listener of listeners) listener();
}

// A path in a variable rather than a literal, so that TypeScript does not look for the module
// and the core compiles without it. Relative to this file, here and in dist/.
const ENTERPRISE = '../ee/index.js';

const isEdition = (value: unknown): value is Edition =>
  typeof value === 'object' &&
  value !== null &&
  (value as Edition).name === 'enterprise' &&
  typeof (value as Edition).readLicense === 'function';

/** The Enterprise edition when src/ee/ is there, the Community edition when it is not. */
export async function loadEdition(): Promise<Edition> {
  let loaded: { edition?: unknown };
  try {
    loaded = (await import(ENTERPRISE)) as { edition?: unknown };
  } catch (error) {
    // Only the folder's absence means Community; a fault inside it is a fault.
    const code = (error as { code?: unknown } | null)?.code;
    const missing =
      (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') &&
      String((error as Error).message).includes('ee/index');
    if (missing || isViteMissing(error)) return communityEdition;
    throw error;
  }
  if (!isEdition(loaded.edition)) throw new Error(`${ENTERPRISE} exports no edition`);
  return loaded.edition;
}

// Vitest loads modules itself and words a missing one in its own way.
const isViteMissing = (error: unknown) =>
  error instanceof Error &&
  /Failed to load url|Cannot find module/.test(error.message) &&
  error.message.includes('ee/index');
