import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDb, type Db, eq, jiraAuthorizations, migrate, tasks } from '@agentome/db';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { connectionsKey } from '../src/connections/crypto.js';
import { pollConnection } from '../src/jira/poll.js';
import { licenseEnterprise, secondStepForAdmins, setupCodeIn } from './app.js';

// Jira Data Center with OAuth 2.0, against the real server and database and a fake
// Jira: the owner of the connection's agent signs in, the connection acts with their token, a
// token about to end is refreshed once however many ask, and a refused refresh says who signs in.

let container: StartedPostgreSqlContainer;
let app: Awaited<ReturnType<typeof buildApp>>;
let db: Db;
let dataDir: string;
let config: ReturnType<typeof loadConfig>;
let admin: Person;
let maria: Person;

type Person = { id: string; name: string; cookie: string };
type Account = { connectionId: string; signedIn: boolean; accountLogin: string | null };

const SECRET = 'link-client-secret-0123456789';
const CALLBACK = 'https://agentome.example.com/api/connections/jira/oauth/callback';
const jira = {
  kind: 'jira',
  baseUrl: 'https://jira.example.com/jira',
  projectKey: 'PAY',
  jql: '',
  inProgress: 'In Progress',
  inReview: 'In Review',
  done: 'Done',
  auth: 'oauth',
  clientId: 'agentome-link',
};

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16').start();
  dataDir = mkdtempSync(join(tmpdir(), 'agentome-jira-oauth-'));
  await migrate(container.getConnectionUri());
  config = loadConfig({
    AGENTOME_DATABASE_URL: container.getConnectionUri(),
    AGENTOME_DATA_DIR: dataDir,
    AGENTOME_LOG_LEVEL: 'silent',
    AGENTOME_PUBLIC_URL: 'https://agentome.example.com',
  });
  app = await buildApp(config);
  db = createDb(container.getConnectionUri(), () => {});
  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: {
      code: setupCodeIn(dataDir),
      orgName: 'Acme',
      admin: { name: 'Ann Admin', email: 'admin@example.com', password: 'the admin password' },
    },
  });
  await secondStepForAdmins(container.getConnectionUri());
  await licenseEnterprise(db);
  admin = { ...setup.json<Omit<Person, 'cookie'>>(), cookie: cookieOf(setup) };
  maria = await person('maria');
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.$client.end();
  await container?.stop();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

afterEach(() => vi.unstubAllGlobals());

function cookieOf(response: LightMyRequestResponse): string {
  const setCookie = response.headers['set-cookie'] ?? [];
  return (Array.isArray(setCookie) ? setCookie : [setCookie])
    .map((cookie) => cookie.split(';', 1)[0])
    .join('; ');
}

const call = (
  who: Person,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
) => app.inject({ method, url, payload, headers: { cookie: who.cookie } });

async function person(name: string): Promise<Person> {
  const invitation = await call(admin, 'POST', '/api/invitations', {});
  const token = invitation.json<{ url: string }>().url.split('/invite/')[1];
  const accepted = await app.inject({
    method: 'POST',
    url: `/api/invitations/${token}/accept`,
    payload: { name, email: `${name}@example.com`, password: 'a long enough password' },
  });
  expect(accepted.statusCode).toBe(201);
  return { ...accepted.json<Omit<Person, 'cookie'>>(), cookie: cookieOf(accepted) };
}

/** A project with Maria's agent on it and an OAuth Jira connection for that agent. */
async function connected(name: string) {
  const made = await call(admin, 'POST', '/api/projects', { name });
  const projectId = made.json<{ id: string }>().id;
  const agent = await call(maria, 'POST', '/api/agents', {
    name: `${name} agent`,
    roleTitle: 'Developer',
  });
  const agentId = agent.json<{ id: string }>().id;
  expect(
    (await call(admin, 'PUT', `/api/projects/${projectId}/agents/${agentId}`)).statusCode,
  ).toBe(204);
  const connection = await call(admin, 'POST', '/api/connections', {
    projectId,
    agentId,
    config: jira,
    token: SECRET,
  });
  expect(connection.statusCode).toBe(201);
  expect(connection.body).not.toContain(SECRET);
  return { projectId, agentId, connectionId: connection.json<{ id: string }>().id };
}

/**
 * A Jira that hands out tokens as Data Center does: a refresh gives a new pair and revokes the
 * refresh token it took. `refuse` answers every refresh with invalid_grant.
 */
function fakeJira(options: { refuse?: boolean } = {}) {
  const grants: Record<string, string>[] = [];
  const bearers: string[] = [];
  let issued = 0;
  let live = new Set<string>();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: Request) => {
      const path = new URL(input.url).pathname;
      if (path === '/jira/rest/oauth2/latest/token') {
        const form = Object.fromEntries(new URLSearchParams(await input.text()));
        grants.push(form);
        if (form.client_id !== jira.clientId || form.client_secret !== SECRET) {
          return Response.json({ error: 'invalid_client' }, { status: 401 });
        }
        if (
          form.grant_type === 'refresh_token' &&
          (options.refuse || !live.has(form.refresh_token ?? ''))
        ) {
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        issued++;
        live = new Set([`refresh-${issued}`]);
        return Response.json({
          access_token: `access-${issued}`,
          refresh_token: `refresh-${issued}`,
          token_type: 'bearer',
          expires_in: 7200,
        });
      }
      bearers.push(input.headers.get('authorization') ?? '');
      if (path.endsWith('/serverInfo'))
        return Response.json({ version: '10.3.1', versionNumbers: [10, 3, 1] });
      if (path.endsWith('/myself')) return Response.json({ name: 'maria.jira', timeZone: 'UTC' });
      if (path.endsWith('/search')) return Response.json({ startAt: 0, total: 0, issues: [] });
      return Response.json({}, { status: 404 });
    }),
  );
  return { grants, bearers };
}

/** The person's accounts, of the connections named. */
const accounts = async (who: Person, ...ids: string[]) =>
  (await call(who, 'GET', '/api/connections/jira/accounts'))
    .json<{ accounts: Account[] }>()
    .accounts.filter((account) => ids.includes(account.connectionId));

/** Maria's sign-in, start to callback: the state and challenge as the browser would carry them. */
async function signIn(connectionId: string) {
  const started = await call(maria, 'POST', `/api/connections/${connectionId}/sign-in`);
  expect(started.statusCode).toBe(200);
  const url = new URL(started.json<{ url: string }>().url);
  const state = url.searchParams.get('state') ?? '';
  const back = await call(
    maria,
    'GET',
    `/api/connections/jira/oauth/callback?code=the-code&state=${state}`,
  );
  return { url, state, back };
}

const expire = (connectionId: string) =>
  db
    .update(jiraAuthorizations)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(jiraAuthorizations.connectionId, connectionId));

describe('Jira with OAuth 2.0', () => {
  it('asks for the client id of the link', async () => {
    const { projectId, agentId } = await connected('Client id');
    const response = await call(admin, 'POST', '/api/connections', {
      projectId,
      agentId,
      config: { ...jira, projectKey: 'REF', clientId: undefined },
      token: SECRET,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: { message: string } }>().error.message).toContain('client ID');
  });

  it("is signed in to by the owner of the connection's agent alone, with PKCE", async () => {
    const { connectionId } = await connected('Signed in');
    const jiraSide = fakeJira();
    expect(await accounts(maria, connectionId)).toMatchObject([{ connectionId, signedIn: false }]);
    // The admin's list says whom the connection waits for.
    const waiting = await call(admin, 'GET', `/api/connections/${connectionId}`);
    expect(waiting.json()).toMatchObject({
      signIn: { user: { id: maria.id, name: 'maria' }, signedIn: false },
    });
    // The admin made the connection, but it does not act as them.
    expect(await accounts(admin, connectionId)).toEqual([]);
    expect((await call(admin, 'POST', `/api/connections/${connectionId}/sign-in`)).statusCode).toBe(
      404,
    );

    const started = await call(maria, 'POST', `/api/connections/${connectionId}/sign-in`);
    const url = new URL(started.json<{ url: string }>().url);
    expect(url.origin + url.pathname).toBe(
      'https://jira.example.com/jira/rest/oauth2/latest/authorize',
    );
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'agentome-link',
      redirect_uri: CALLBACK,
      response_type: 'code',
      scope: 'WRITE',
      code_challenge_method: 'S256',
    });
    const state = url.searchParams.get('state') ?? '';
    // Someone else's browser coming back with Maria's state takes nothing.
    const stolen = await call(
      admin,
      'GET',
      `/api/connections/jira/oauth/callback?code=x&state=${state}`,
    );
    expect(stolen.headers.location).toContain('jiraError=');
    expect(jiraSide.grants).toEqual([]);

    const back = await call(
      maria,
      'GET',
      `/api/connections/jira/oauth/callback?code=the-code&state=${state}`,
    );
    expect(back.statusCode).toBe(302);
    expect(back.headers.location).toMatch(/^\/settings\/jira\?jiraSignedIn=/);
    const [grant] = jiraSide.grants;
    expect(grant).toMatchObject({
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: CALLBACK,
    });
    const challenge = createHash('sha256')
      .update(grant?.code_verifier ?? '')
      .digest('base64url');
    expect(url.searchParams.get('code_challenge')).toBe(challenge);
    expect(await accounts(maria, connectionId)).toMatchObject([
      { signedIn: true, accountLogin: 'maria.jira' },
    ]);
    const view = await call(admin, 'GET', `/api/connections/${connectionId}`);
    expect(view.json()).toMatchObject({ accountLogin: 'maria.jira' });
    expect(view.body).not.toContain('access-1');
    // A new secret of the same link keeps the sign-in.
    const secret = await call(admin, 'PATCH', `/api/connections/${connectionId}`, {
      token: 'the-new-secret-0123456789',
    });
    expect(secret.json()).toMatchObject({ accountLogin: 'maria.jira' });
    expect(await accounts(maria, connectionId)).toMatchObject([{ signedIn: true }]);
    // The admin's address for the link; not a member's business.
    const link = await call(admin, 'GET', '/api/connections/jira/redirect-url');
    expect(link.json()).toEqual({ url: CALLBACK });
    expect((await call(maria, 'GET', '/api/connections/jira/redirect-url')).statusCode).toBe(403);

    // The state is spent.
    const again = await call(
      maria,
      'GET',
      `/api/connections/jira/oauth/callback?code=y&state=${state}`,
    );
    expect(again.headers.location).toContain('jiraError=');
  });

  it("polls with the owner's token, and says who must sign in without one", async () => {
    const { connectionId } = await connected('Polled');
    const key = connectionsKey(config.secretKey);
    fakeJira();
    await expect(pollConnection(db, key, connectionId)).rejects.toThrow(
      'maria has not signed in to Jira for this connection',
    );
    const before = await call(admin, 'GET', `/api/connections/${connectionId}`);
    expect(before.json<{ syncError: string }>().syncError).toContain(
      'from their menu, Jira accounts',
    );

    const jiraSide = fakeJira();
    await signIn(connectionId);
    await pollConnection(db, key, connectionId);
    expect(new Set(jiraSide.bearers)).toEqual(new Set(['Bearer access-1']));
  });

  it('refreshes a token about to end once, however many ask at once', async () => {
    const { connectionId } = await connected('Refreshed');
    const jiraSide = fakeJira();
    await signIn(connectionId);
    await expire(connectionId);
    const checks = await Promise.all([
      call(admin, 'POST', `/api/connections/${connectionId}/test`),
      call(admin, 'POST', `/api/connections/${connectionId}/test`),
      call(admin, 'POST', `/api/connections/${connectionId}/test`),
    ]);
    expect(checks.map((check) => check.statusCode)).toEqual([200, 200, 200]);
    expect(jiraSide.grants.map((grant) => grant.grant_type)).toEqual([
      'authorization_code',
      'refresh_token',
    ]);
    expect(jiraSide.grants[1]).toMatchObject({
      refresh_token: 'refresh-1',
      redirect_uri: CALLBACK,
    });
    expect(
      jiraSide.bearers.filter((bearer) => bearer === 'Bearer access-2').length,
    ).toBeGreaterThan(0);
  });

  it('forgets a sign-in Jira will not renew, and one made for another link', async () => {
    const { connectionId } = await connected('Refused');
    fakeJira();
    await signIn(connectionId);
    await expire(connectionId);
    fakeJira({ refuse: true });
    const check = await call(admin, 'POST', `/api/connections/${connectionId}/test`);
    expect(check.statusCode).toBe(400);
    expect(check.json<{ error: { message: string } }>().error.message).toContain(
      "Jira did not renew maria's sign-in",
    );
    expect(await accounts(maria, connectionId)).toMatchObject([{ signedIn: false }]);

    fakeJira();
    await signIn(connectionId);
    expect(await accounts(maria, connectionId)).toMatchObject([{ signedIn: true }]);
    const link = { ...jira, clientId: 'another-link' };
    // Its secret is the old link's.
    const secretless = await call(admin, 'PATCH', `/api/connections/${connectionId}`, {
      config: link,
    });
    expect(secretless.statusCode).toBe(400);
    const moved = await call(admin, 'PATCH', `/api/connections/${connectionId}`, {
      config: link,
      token: 'another-secret-0123456789',
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({ accountLogin: null });
    expect(await accounts(maria, connectionId)).toMatchObject([{ signedIn: false }]);
  });

  it('forgets what Jira refused under the old status names', async () => {
    const { projectId, agentId, connectionId } = await connected('Renamed');
    const [task] = await db
      .insert(tasks)
      .values({
        agentId,
        projectId,
        title: 'PAY-1: Old names',
        source: 'jira',
        externalRef: 'PAY-1',
        externalError: 'Jira: Jira can move PAY-1 to "Backlog", not to "In Progress"',
        createdBy: admin.id,
      })
      .returning({ id: tasks.id });
    const renamed = await call(admin, 'PATCH', `/api/connections/${connectionId}`, {
      config: { ...jira, inProgress: 'Разработка' },
    });
    expect(renamed.statusCode).toBe(200);
    const [after] = await db
      .select({ error: tasks.externalError })
      .from(tasks)
      .where(eq(tasks.id, task?.id ?? ''));
    expect(after?.error).toBeNull();
  });

  it('signs out', async () => {
    const { connectionId } = await connected('Signed out');
    fakeJira();
    await signIn(connectionId);
    expect(
      (await call(maria, 'DELETE', `/api/connections/${connectionId}/sign-in`)).statusCode,
    ).toBe(204);
    expect(await accounts(maria, connectionId)).toMatchObject([
      { signedIn: false, accountLogin: null },
    ]);
    const view = await call(admin, 'GET', `/api/connections/${connectionId}`);
    expect(view.json()).toMatchObject({ accountLogin: null });
  });
});
