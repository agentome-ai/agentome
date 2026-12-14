import { createHash, randomBytes } from 'node:crypto';
import {
  agents,
  and,
  type Db,
  eq,
  gt,
  jiraAuthorizations,
  projectConnections,
  projects,
  sql,
  teams,
  users,
} from '@agentome/db';
import { z } from 'zod';
import { CodeHostError } from '../code-host/errors.js';
import { hostMessage, request } from '../code-host/http.js';
import { kindOfStatus } from '../code-host/errors.js';
import { decryptSecret, encryptSecret } from '../connections/crypto.js';
import type { ConnectionConfig } from '../connections/service.js';
import { AppError } from '../errors.js';
import { accountOf, type JiraConnection } from './client.js';

// Signing in to Jira Data Center with OAuth 2.0: the connection holds the client of
// an incoming application link, and the owner of its agent signs in with the authorization code
// flow and PKCE. Jira publishes no metadata and registers no clients, so its two endpoints are
// fixed. A refresh gives a new pair and revokes the old refresh token: it runs under a lock.

/** Where Jira sends the browser back. */
export const JIRA_CALLBACK_PATH = '/api/connections/jira/oauth/callback';

/** Comments, transitions and links write; WRITE takes READ with it. */
const SCOPE = 'WRITE';
/** How long a sign-in may take in the browser. */
const PENDING_MS = 10 * 60_000;
/** A token this close to its end is refreshed before the call. */
const MARGIN_MS = 60_000;
/** Jira's own lifetime of an access token, for an answer that does not say. */
const LIFETIME_S = 7200;

/**
 * The connection's person has no sign-in: Jira was not asked. A step back to Jira tries again
 * later, so one made before they sign in is not lost.
 */
export class NotSignedIn extends CodeHostError {
  constructor(name: string) {
    super(
      'unauthorized',
      `${name} has not signed in to Jira for this connection. They sign in from their menu, Jira accounts.`,
    );
  }
}

type JiraConfig = Extract<ConnectionConfig, { kind: 'jira' }>;
type Row = Pick<typeof projectConnections.$inferSelect, 'id' | 'tokenCiphertext'>;

/** The link's client and the Jira it belongs to. */
type Client = { id: string; baseUrl: string; clientId: string; clientSecret: string };

/** What Agentome keeps of a sign-in, sealed: the redirect goes with a refresh, as Jira asks. */
const Sealed = z.object({
  access_token: z.string(),
  refresh_token: z.string().optional(),
  redirect_uri: z.string(),
});
type Sealed = z.infer<typeof Sealed>;

const TokenAnswer = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive().optional(),
});

const hashState = (state: string) => createHash('sha256').update(state).digest('base64url');

export function clientOf(key: Buffer, row: Row, config: JiraConfig): Client {
  if (config.auth !== 'oauth' || !config.clientId) {
    throw new AppError('validation_failed', 'This Jira connection signs in with a token');
  }
  return {
    id: row.id,
    baseUrl: config.baseUrl,
    clientId: config.clientId,
    clientSecret: decryptSecret(key, row.tokenCiphertext),
  };
}

/** One request to Jira's token endpoint, as a form, through the same transport as its REST. */
async function tokenRequest(
  client: Client,
  params: Record<string, string>,
  fetchImpl: typeof fetch | undefined,
) {
  const input = new Request(`${client.baseUrl}/rest/oauth2/latest/token`, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: client.clientId,
      client_secret: client.clientSecret,
      ...params,
    }),
  });
  const { response, body } = await request(input, { fetchImpl });
  const text = new TextDecoder().decode(body);
  if (!response.ok) {
    // 400 and 401 are Jira's no (invalid_grant, invalid_client): `unauthorized`, which forgets
    // a sign-in. A proxy's redirect or Jira away is anything else, and keeps it.
    const said = `Jira answered ${String(response.status)}${hostMessage(text)}`;
    const refused = response.status === 400 || response.status === 401;
    throw new CodeHostError(refused ? 'unauthorized' : kindOfStatus(response.status), said);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new CodeHostError('invalid_response', 'Jira answered the sign-in with what is not JSON', {
      cause: error,
    });
  }
  const answer = TokenAnswer.safeParse(parsed);
  if (!answer.success) {
    throw new CodeHostError(
      'invalid_response',
      'Jira answered the sign-in in a shape we do not read',
    );
  }
  return answer.data;
}

function seal(
  key: Buffer,
  answer: z.infer<typeof TokenAnswer>,
  redirectUri: string,
  kept?: string,
) {
  const sealed: Sealed = {
    access_token: answer.access_token,
    // Jira sends a new one with every refresh; one that kept it would not.
    refresh_token: answer.refresh_token ?? kept,
    redirect_uri: redirectUri,
  };
  return {
    tokens: encryptSecret(key, JSON.stringify(sealed)),
    expiresAt: new Date(Date.now() + (answer.expires_in ?? LIFETIME_S) * 1000),
  };
}

/**
 * The person a connection acts as: the owner of its agent, or, for the project's team, of the
 * team's lead. Null when there is neither.
 */
export async function askedOf(db: Db, connectionId: string) {
  const [found] = await db
    .select({ userId: agents.ownerUserId, name: users.name })
    .from(projectConnections)
    .innerJoin(projects, eq(projects.id, projectConnections.projectId))
    .leftJoin(teams, eq(teams.id, projects.teamId))
    .innerJoin(
      agents,
      eq(agents.id, sql`coalesce(${projectConnections.agentId}, ${teams.leadAgentId})`),
    )
    .innerJoin(users, eq(users.id, agents.ownerUserId))
    .where(eq(projectConnections.id, connectionId));
  return found ?? null;
}

/**
 * Starts a person's sign-in: keeps the state's hash and the PKCE verifier, and answers the
 * address the browser opens.
 */
export async function beginSignIn(
  db: Db,
  key: Buffer,
  client: Client,
  userId: string,
  redirectUri: string,
): Promise<string> {
  const state = randomBytes(32).toString('base64url');
  // 43 characters, the least Jira takes.
  const verifier = randomBytes(32).toString('base64url');
  const pending = {
    pendingState: hashState(state),
    pendingVerifier: encryptSecret(key, verifier),
    pendingUntil: new Date(Date.now() + PENDING_MS),
  };
  await db
    .insert(jiraAuthorizations)
    .values({ connectionId: client.id, userId, ...pending })
    .onConflictDoUpdate({
      target: [jiraAuthorizations.connectionId, jiraAuthorizations.userId],
      set: pending,
    });
  const url = new URL(`${client.baseUrl}/rest/oauth2/latest/authorize`);
  url.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return url.toString();
}

/**
 * The connection a sign-in under way belongs to, if the state is still fresh and, when `userId`
 * is given, the person's. Without it the state alone names the person: the callback on a
 * loopback address, which only a browser on this machine reaches, comes with no session.
 */
export async function pendingSignIn(db: Db, state: string, userId: string | null) {
  const [row] = await db
    .select({
      id: jiraAuthorizations.id,
      connectionId: jiraAuthorizations.connectionId,
      userId: jiraAuthorizations.userId,
      verifier: jiraAuthorizations.pendingVerifier,
    })
    .from(jiraAuthorizations)
    .where(
      and(
        eq(jiraAuthorizations.pendingState, hashState(state)),
        userId ? eq(jiraAuthorizations.userId, userId) : undefined,
        gt(jiraAuthorizations.pendingUntil, new Date()),
      ),
    );
  if (!row?.verifier) {
    throw new AppError(
      'validation_failed',
      'This sign-in has expired or was started by someone else. Start it again from Jira accounts.',
    );
  }
  return { ...row, verifier: row.verifier };
}

/**
 * Trades the code the browser brought back for the person's tokens, keeps them, and asks Jira
 * whose they are. The connection shows that account as the one it acts as.
 */
export async function finishSignIn(
  db: Db,
  key: Buffer,
  client: Client,
  pending: { id: string; verifier: string },
  code: string,
  redirectUri: string,
  fetchImpl?: typeof fetch,
): Promise<string> {
  const answer = await tokenRequest(
    client,
    {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: decryptSecret(key, pending.verifier),
    },
    fetchImpl,
  );
  const login = await accountOf({
    baseUrl: client.baseUrl,
    token: answer.access_token,
    request: { fetchImpl },
  });
  await db.transaction(async (tx) => {
    await tx
      .update(jiraAuthorizations)
      .set({
        ...seal(key, answer, redirectUri),
        accountLogin: login,
        pendingState: null,
        pendingVerifier: null,
        pendingUntil: null,
      })
      .where(eq(jiraAuthorizations.id, pending.id));
    await tx
      .update(projectConnections)
      .set({ accountLogin: login, lastTestedAt: new Date() })
      .where(eq(projectConnections.id, client.id));
  });
  return login;
}

const ending = (expiresAt: Date | null) =>
  expiresAt !== null && expiresAt.getTime() - Date.now() < MARGIN_MS;

/**
 * The person's access token for a connection, refreshed when it is about to run out. Two
 * refreshes at once would leave one with a revoked refresh token, so the second waits on the
 * row and takes the token the first got. A refresh Jira refuses forgets the sign-in.
 */
async function tokenFor(
  db: Db,
  key: Buffer,
  client: Client,
  asked: { userId: string; name: string },
  fetchImpl: typeof fetch | undefined,
): Promise<string> {
  const mine = and(
    eq(jiraAuthorizations.connectionId, client.id),
    eq(jiraAuthorizations.userId, asked.userId),
  );
  const columns = {
    id: jiraAuthorizations.id,
    tokens: jiraAuthorizations.tokens,
    expiresAt: jiraAuthorizations.expiresAt,
  };
  const [row] = await db.select(columns).from(jiraAuthorizations).where(mine);
  if (!row?.tokens) throw new NotSignedIn(asked.name);
  const tokens = Sealed.parse(JSON.parse(decryptSecret(key, row.tokens)));
  if (!ending(row.expiresAt)) return tokens.access_token;

  // Refused is answered, not thrown: a throw would roll back the sign-in's removal.
  const outcome = await db.transaction(async (tx) => {
    const [locked] = await tx.select(columns).from(jiraAuthorizations).where(mine).for('update');
    if (!locked?.tokens) return { refused: new NotSignedIn(asked.name) };
    const current = Sealed.parse(JSON.parse(decryptSecret(key, locked.tokens)));
    if (!ending(locked.expiresAt)) return { token: current.access_token };
    if (!current.refresh_token) {
      await tx.update(jiraAuthorizations).set({ tokens: null, expiresAt: null }).where(mine);
      return { refused: new NotSignedIn(asked.name) };
    }
    try {
      const answer = await tokenRequest(
        client,
        {
          grant_type: 'refresh_token',
          refresh_token: current.refresh_token,
          redirect_uri: current.redirect_uri,
        },
        fetchImpl,
      );
      await tx
        .update(jiraAuthorizations)
        .set(seal(key, answer, current.redirect_uri, current.refresh_token))
        .where(mine);
      return { token: answer.access_token };
    } catch (error) {
      // Jira said no (an expired or revoked refresh token, a deleted link): sign in again.
      // Anything else, Jira away say, keeps the sign-in for the next try.
      if (error instanceof CodeHostError && error.kind === 'unauthorized') {
        await tx.update(jiraAuthorizations).set({ tokens: null, expiresAt: null }).where(mine);
        return {
          refused: new CodeHostError(
            'unauthorized',
            `Jira did not renew ${asked.name}'s sign-in (${error.message}). They sign in again from their menu, Jira accounts.`,
            { cause: error },
          ),
        };
      }
      throw error;
    }
  });
  if ('refused' in outcome) throw outcome.refused;
  return outcome.token;
}

/**
 * How Agentome reaches the Jira of a connection: with its token, or with the token of the person
 * it acts as. Fails as Jira would, `unauthorized`, when that person has not signed in.
 */
export async function jiraConnectionOf(
  db: Db,
  key: Buffer,
  row: Row,
  config: JiraConfig,
  fetchImpl?: typeof fetch,
): Promise<JiraConnection> {
  const request = { fetchImpl };
  if (config.auth !== 'oauth') {
    return { baseUrl: config.baseUrl, token: decryptSecret(key, row.tokenCiphertext), request };
  }
  const asked = await askedOf(db, row.id);
  if (!asked) {
    throw new CodeHostError(
      'unauthorized',
      'This Jira connection has no agent whose owner could sign in. Give the project a team, or pick the agent.',
    );
  }
  const token = await tokenFor(db, key, clientOf(key, row, config), asked, fetchImpl);
  return { baseUrl: config.baseUrl, token, request };
}

/** The OAuth connections a person signs in to, and whether they have. */
export async function accountsOf(db: Db, userId: string) {
  return db
    .select({
      connectionId: projectConnections.id,
      project: { id: projects.id, name: projects.name },
      agent: { id: agents.id, name: agents.name },
      config: projectConnections.config,
      signedIn: sql<boolean>`${jiraAuthorizations.tokens} is not null`,
      accountLogin: jiraAuthorizations.accountLogin,
    })
    .from(projectConnections)
    .innerJoin(projects, eq(projects.id, projectConnections.projectId))
    .leftJoin(teams, eq(teams.id, projects.teamId))
    .innerJoin(
      agents,
      eq(agents.id, sql`coalesce(${projectConnections.agentId}, ${teams.leadAgentId})`),
    )
    .leftJoin(
      jiraAuthorizations,
      and(
        eq(jiraAuthorizations.connectionId, projectConnections.id),
        eq(jiraAuthorizations.userId, userId),
      ),
    )
    .where(
      and(
        eq(projectConnections.kind, 'jira'),
        sql`${projectConnections.config}->>'auth' = 'oauth'`,
        eq(agents.ownerUserId, userId),
      ),
    )
    .orderBy(projects.name);
}

/** For the admin's list: who signs in to an OAuth connection, and whether they have. */
export async function signInOf(
  db: Db,
  row: Pick<typeof projectConnections.$inferSelect, 'id' | 'kind' | 'config'>,
) {
  if (row.kind !== 'jira' || row.config.auth !== 'oauth') return null;
  const asked = await askedOf(db, row.id);
  if (!asked) return null;
  const [found] = await db
    .select({ tokens: jiraAuthorizations.tokens })
    .from(jiraAuthorizations)
    .where(
      and(eq(jiraAuthorizations.connectionId, row.id), eq(jiraAuthorizations.userId, asked.userId)),
    );
  return { user: { id: asked.userId, name: asked.name }, signedIn: Boolean(found?.tokens) };
}

/** Signs a person out of a connection; one that acted as them shows no account. */
export async function signOut(db: Db, connectionId: string, userId: string): Promise<void> {
  await db
    .delete(jiraAuthorizations)
    .where(
      and(eq(jiraAuthorizations.connectionId, connectionId), eq(jiraAuthorizations.userId, userId)),
    );
  await db
    .update(projectConnections)
    .set({ accountLogin: null, lastTestedAt: null })
    .where(eq(projectConnections.id, connectionId));
}

/** Everyone's sign-ins to a connection go: they were made for another link or address. */
export async function forgetSignIns(db: Db, connectionId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(jiraAuthorizations).where(eq(jiraAuthorizations.connectionId, connectionId));
    await tx
      .update(projectConnections)
      .set({ accountLogin: null, lastTestedAt: null })
      .where(eq(projectConnections.id, connectionId));
  });
}
