import {
  agents,
  and,
  type Db,
  eq,
  installation,
  isNotNull,
  projects,
  sql,
  teams,
} from '@agentome/db';
import type { FastifyRequest } from 'fastify';
import { deriveKey } from '../auth.js';
import { AppError } from '../errors.js';
import {
  edition,
  type EnterpriseFeature,
  FREE,
  type LicenseTerms,
  licenseRequired,
  onEditionChange,
} from './edition.js';

// The license. Without a key Agentome is Free, with no end: up to five
// active agents and one team, on computers, without monthly budgets. A key the owner signs makes
// it Enterprise until the key's end and 14 days of grace after. Reading a key is the
// Enterprise edition's (edition.ts); the Community edition reads none, so it is always Free. An
// installation over Free without a key that holds is read-only: viewing and history work,
// nothing new runs and nothing changes, until a new key or until it is cut back to Free. The
// key's agent limit is soft: the peak is kept and shown, never enforced. A trial key comes from
// agentome.ai, signed by a pair of its own: a month for one installation, without grace.

const DAY_MS = 86_400_000;
const GRACE_DAYS = 14;
/** How long the state is read from memory: the guard runs on every write. */
const CACHE_MS = 60_000;
/** How far the clock may go before the latest time seen is written down again. */
const SEEN_STEP_MS = 3_600_000;

export { FREE, type EnterpriseFeature, licenseRequired } from './edition.js';

let installationId = '';

/**
 * This installation's id, which a key may be bound to: drawn from the secret key, so it stays
 * the same across restarts and updates and differs between installations. A rotation of the
 * key keeps the old one in the database (rotate-key.ts), so that its licenses go on working.
 */
export const installationIdOf = (secretKey: string) =>
  (deriveKey(secretKey, 'installation-id').slice(0, 16).match(/.{4}/g) ?? []).join('-');

export function useInstallation(id: string): void {
  installationId = id;
  forgetLicense();
}

/** The id keys are made out to here, which a trial key is asked for with. */
export const currentInstallation = () => installationId;

const invalid = (message: string) => new AppError('invalid_license', message);

/** What a key licenses, by the edition, or invalid_license saying what is wrong with it. */
export const readLicense = (key: string): LicenseTerms => edition().readLicense(key);

export type LicenseStatus = 'free' | 'valid' | 'grace' | 'read_only';

/** What takes an installation over Free. */
export type OverFree = 'agents' | 'teams' | 'server_agents' | 'budgets';

export type LicenseState = {
  /** free: no key and within Free; valid, grace: a key; read_only: over Free without one. */
  status: LicenseStatus;
  /** The key is a trial from agentome.ai, which ends without grace. */
  trial: boolean;
  /** Enterprise works: a key in its term or its grace. */
  enterprise: boolean;
  installationId: string;
  id: string | null;
  company: string | null;
  /** The key's end, and the end of its grace; null without a key. */
  expiresAt: string | null;
  graceEndsAt: string | null;
  agents: { limit: number | null; active: number; peak: number };
  /** Where the installation is over Free, whatever the key. */
  over: OverFree[];
};

let cache: { at: number; state: LicenseState } | undefined;

/** Read again on the next call: after a new key, or in a test that moved the clock. */
export function forgetLicense(): void {
  cache = undefined;
}

onEditionChange(forgetLicense);

/** What the license reads and writes: the installation row and the agents, in or out of a transaction. */
type Store = Pick<Db, 'select' | 'update'>;

export async function licenseState(db: Store, now = Date.now()): Promise<LicenseState> {
  if (cache && now - cache.at < CACHE_MS) return cache.state;
  const state = await readState(db, now);
  cache = { at: now, state };
  return state;
}

/** The key's terms, or null when there is none or it is not good for this installation. */
function keyOf(stored: string | null): LicenseTerms | null {
  if (!stored) return null;
  try {
    const license = readLicense(stored);
    return license.installation && license.installation !== installationId ? null : license;
  } catch {
    return null;
  }
}

async function overFree(db: Store, active: number): Promise<OverFree[]> {
  const count = async (query: Promise<{ n: number }[]>) => (await query)[0]?.n ?? 0;
  const n = sql<number>`count(*)::int`;
  const live = eq(agents.status, 'active');
  const [teamCount, serverAgents, agentBudgets, projectBudgets] = await Promise.all([
    count(db.select({ n }).from(teams)),
    count(
      db
        .select({ n })
        .from(agents)
        .where(and(live, eq(agents.runsOn, 'server'))),
    ),
    count(
      db
        .select({ n })
        .from(agents)
        .where(and(live, sql`${agents.budget}->>'usdPerMonth' is not null`)),
    ),
    count(db.select({ n }).from(projects).where(isNotNull(projects.usdPerMonth))),
  ]);
  const over: OverFree[] = [];
  if (active > FREE.agents) over.push('agents');
  if (teamCount > FREE.teams) over.push('teams');
  if (serverAgents > 0) over.push('server_agents');
  if (agentBudgets + projectBudgets > 0) over.push('budgets');
  return over;
}

async function readState(db: Store, clock: number): Promise<LicenseState> {
  const [row] = await db
    .select({
      license: installation.license,
      peak: installation.licensePeakAgents,
      seenAt: installation.licenseSeenAt,
    })
    .from(installation);
  // A clock put back does not bring a key back: the term runs from the latest time seen.
  const seen = row?.seenAt?.getTime() ?? 0;
  const now = Math.max(clock, seen);
  if (row && clock - seen > SEEN_STEP_MS) {
    await db.update(installation).set({ licenseSeenAt: new Date(clock) });
  }
  const [counted] = await db
    .select({ active: sql<number>`count(*)::int` })
    .from(agents)
    .where(eq(agents.status, 'active'));
  const active = counted?.active ?? 0;
  // A stored key that does not check out, edited in the database or made for another
  // installation, licenses nothing: the installation is Free.
  const license = keyOf(row?.license ?? null);
  const ends = license ? Date.parse(license.expiresAt) : null;
  const graceEnds = ends === null ? null : ends + (license?.trial ? 0 : GRACE_DAYS) * DAY_MS;
  let peak = row?.peak ?? 0;
  if (row && active > peak) {
    peak = active;
    await db.update(installation).set({ licensePeakAgents: active });
  }
  const over = await overFree(db, active);
  const status: LicenseStatus =
    ends !== null && graceEnds !== null && now < graceEnds
      ? now < ends
        ? 'valid'
        : 'grace'
      : over.length > 0
        ? 'read_only'
        : 'free';
  return {
    status,
    enterprise: status === 'valid' || status === 'grace',
    trial: license?.trial === true,
    installationId,
    id: license?.id ?? null,
    company: license?.company ?? null,
    expiresAt: ends === null ? null : new Date(ends).toISOString(),
    graceEndsAt: graceEnds === null || license?.trial ? null : new Date(graceEnds).toISOString(),
    agents: { limit: license?.agents ?? null, active, peak },
    over,
  };
}

/** Puts a new key in place of the old one; the peak of agents starts again under it. */
export async function applyLicense(db: Db, key: string): Promise<LicenseState> {
  const license = readLicense(key);
  if (license.installation && license.installation !== installationId) {
    throw invalid(
      `This license key is for another installation. This one is ${installationId}: ask for a key made out to it.`,
    );
  }
  await db.update(installation).set({ license: key.trim(), licensePeakAgents: 0 });
  forgetLicense();
  return licenseState(db);
}

/**
 * Whether people may sign in with Keycloak: while a key holds and in its grace. After
 * that only passwords sign in, the first admin's among them, so an admin can always put a key in.
 */
export async function keycloakAllowed(db: Store): Promise<boolean> {
  return (await licenseState(db)).enterprise;
}

/** Throws license_required unless a key holds: before an Enterprise feature is used. */
export async function requireEnterprise(db: Store, feature: EnterpriseFeature): Promise<void> {
  if (!(await licenseState(db)).enterprise) throw licenseRequired(feature);
}

/**
 * Throws license_required when `more` active agents, or teams, would take a Free installation
 * past Free. The count is read now, not from the cached state, so quick creations add up.
 */
export async function requireRoomFor(db: Store, what: 'agents' | 'teams', more = 1): Promise<void> {
  if ((await licenseState(db)).enterprise) return;
  const [row] =
    what === 'agents'
      ? await db
          .select({ n: sql<number>`count(*)::int` })
          .from(agents)
          .where(eq(agents.status, 'active'))
      : await db.select({ n: sql<number>`count(*)::int` }).from(teams);
  if ((row?.n ?? 0) + more > FREE[what]) throw licenseRequired(what);
}

export const readOnlyError = () =>
  new AppError(
    'read_only',
    'Agentome is read-only: it is over Free without a license key that holds. You can look at everything, but nothing runs or changes until an admin adds a license key in Admin → License or cuts it back to Free.',
  );

/** Throws read_only while the installation is over Free without a key: before anything runs. */
export async function requireWritable(db: Store): Promise<void> {
  if ((await licenseState(db)).status === 'read_only') throw readOnlyError();
}

/** Whether a refusal to queue a run is one a job should pass over rather than fail on. */
export const refusesRun = (error: unknown) =>
  error instanceof AppError && (error.code === 'budget_reached' || error.code === 'read_only');

// Writes that go on in read-only: signing in and out, a license key, a seat's work on runs
// already going and its log lines, and a person's own push subscriptions. A code host's news of
// change requests comes to /webhooks, outside the API.
const WRITABLE = [
  /^\/api\/auth\//,
  /^\/api\/setup$/,
  /^\/api\/admin\/license$/,
  /^\/api\/runs\/:id\/(events|finish|heartbeat)$/,
  /^\/api\/seats\/logs$/,
  /^\/api\/me\/push\//,
];

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/**
 * Whether a write only takes the installation back towards Free: archiving an agent,
 * removing a team, moving an agent back to computers, taking a monthly budget off. Read-only lets
 * these through, so a company can cut back instead of waiting for a key.
 */
function cutsBack(method: string, path: string, body: unknown): boolean {
  if (method === 'POST' && path === '/api/agents/:id/archive') return true;
  if (method === 'DELETE' && path === '/api/teams/:id') return true;
  const changes = record(body);
  const keys = Object.keys(changes);
  if (keys.length === 0) return false;
  if (method === 'PATCH' && path === '/api/agents/:id') {
    return keys.every(
      (key) =>
        (key === 'runsOn' && changes.runsOn === 'laptop') ||
        (key === 'budget' &&
          (changes.budget === null || record(changes.budget).usdPerMonth == null)),
    );
  }
  if (method === 'PATCH' && path === '/api/projects/:id') {
    return keys.every((key) => key === 'usdPerMonth' && changes.usdPerMonth === null);
  }
  return false;
}

/** A preHandler: read_only for every other write to the API while the installation is over Free without a key. */
export function readOnlyGate(db: Db) {
  return async (request: FastifyRequest) => {
    if (READS.has(request.method)) return;
    // The route the router matched, as the setup gate goes by.
    const path = request.routeOptions.url ?? request.url.split('?', 1)[0] ?? '';
    if (!path.startsWith('/api/') || WRITABLE.some((pattern) => pattern.test(path))) return;
    if (cutsBack(request.method, path, request.body)) {
      // The state is read again after it: cut back to Free, the installation works at once.
      forgetLicense();
      return;
    }
    await requireWritable(db);
  };
}
