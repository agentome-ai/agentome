import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  accounts,
  and,
  createDb,
  type Db,
  eq,
  inArray,
  invitations,
  migrate,
  users,
} from '@agentome/db';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { licenseEnterprise, secondStepForAdmins, setupCodeIn } from './app.js';

// Sign-in with Keycloak against a stand-in realm: its discovery, its keys and a token
// endpoint whose id_token, signed as Keycloak signs it, names whoever `person` is at the time.

const publicUrl = 'http://agentome.test';
let container: StartedPostgreSqlContainer;
let realm: Server;
let app: Awaited<ReturnType<typeof buildApp>>;
let db: Db;
let dataDir: string;
let env: Record<string, string>;
// The admin's session from the setup: a password sign-in would ask them for a code.
let adminCookie: string;
let person: {
  sub: string;
  email: string;
  name: string;
  email_verified?: boolean;
  groups?: unknown;
} = {
  sub: 'k-1',
  email: 'kim@acme.com',
  name: 'Kim Keycloak',
};
/** The nonce of the sign-in under way, which the id_token has to carry back. */
let nonce: string | null = null;
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };

function idToken(issuer: string) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${part({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${part({
    iss: issuer,
    aud: 'agentome',
    iat: now,
    exp: now + 300,
    ...(nonce && { nonce }),
    email_verified: true,
    ...person,
  })}`;
  return `${body}.${sign('sha256', Buffer.from(body), keys.privateKey).toString('base64url')}`;
}

beforeAll(async () => {
  realm = createServer((request, response) => {
    const base = `http://127.0.0.1:${(realm.address() as AddressInfo).port}/realms/acme`;
    const answer = (body: object) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(body));
    };
    if (request.url === '/realms/acme/.well-known/openid-configuration') {
      return answer({
        issuer: base,
        authorization_endpoint: `${base}/protocol/openid-connect/auth`,
        token_endpoint: `${base}/protocol/openid-connect/token`,
        userinfo_endpoint: `${base}/protocol/openid-connect/userinfo`,
        jwks_uri: `${base}/protocol/openid-connect/certs`,
        id_token_signing_alg_values_supported: ['RS256'],
      });
    }
    if (request.url === '/realms/acme/protocol/openid-connect/certs')
      return answer({ keys: [jwk] });
    if (request.url === '/realms/acme/protocol/openid-connect/token') {
      return answer({
        access_token: 'access',
        token_type: 'Bearer',
        expires_in: 300,
        id_token: idToken(base),
      });
    }
    if (request.url === '/realms/acme/protocol/openid-connect/userinfo') {
      return answer({ ...person, email_verified: true });
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise<void>((done) => realm.listen(0, '127.0.0.1', done));
  const port = (realm.address() as AddressInfo).port;

  container = await new PostgreSqlContainer('postgres:16').start();
  dataDir = mkdtempSync(join(tmpdir(), 'agentome-keycloak-'));
  await migrate(container.getConnectionUri());
  env = {
    AGENTOME_DATABASE_URL: container.getConnectionUri(),
    AGENTOME_DATA_DIR: dataDir,
    AGENTOME_LOG_LEVEL: 'silent',
    AGENTOME_PUBLIC_URL: publicUrl,
    AGENTOME_KEYCLOAK_ISSUER: `http://127.0.0.1:${port}/realms/acme/`,
    AGENTOME_KEYCLOAK_CLIENT_ID: 'agentome',
    AGENTOME_KEYCLOAK_CLIENT_SECRET: 'the client secret',
  };
  app = await buildApp(loadConfig(env), { workerBundle: join(dataDir, 'no-bundle.mjs') });
  db = createDb(container.getConnectionUri(), () => {});
  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup',
    headers: { origin: publicUrl },
    payload: {
      code: setupCodeIn(dataDir),
      orgName: 'Acme',
      admin: { name: 'Ann Admin', email: 'ann@acme.com', password: 'the admin password' },
    },
  });
  await licenseEnterprise(db);
  expect(setup.statusCode).toBe(201);
  await secondStepForAdmins(container.getConnectionUri());
  adminCookie = cookieOf(setup);
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.$client.end();
  await container?.stop();
  realm?.close();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

// Sign-in allows 3 attempts in 10 s per address: each sign-in here comes from its own.
let lastAddress = 0;
const nextAddress = () => `10.0.0.${++lastAddress}`;

function cookieOf(response: LightMyRequestResponse): string {
  const setCookie = response.headers['set-cookie'] ?? [];
  return (Array.isArray(setCookie) ? setCookie : [setCookie])
    .map((cookie) => cookie.split(';', 1)[0])
    .join('; ');
}

/** The whole round: Agentome to Keycloak and back; answers the redirect and the cookie. */
async function signInWithKeycloak(server = app) {
  const start = await server.inject({
    method: 'POST',
    url: '/api/auth/sign-in/social',
    remoteAddress: nextAddress(),
    headers: { origin: publicUrl },
    payload: { provider: 'keycloak', callbackURL: '/tasks', errorCallbackURL: '/login' },
  });
  expect(start.statusCode).toBe(200);
  const to = new URL(start.json<{ url: string }>().url);
  expect(to.pathname).toBe('/realms/acme/protocol/openid-connect/auth');
  expect(to.searchParams.get('redirect_uri')).toBe(`${publicUrl}/api/auth/callback/keycloak`);
  expect(to.searchParams.get('code_challenge_method')).toBe('S256');
  nonce = to.searchParams.get('nonce');
  const back = await server.inject({
    method: 'GET',
    url: `/api/auth/callback/keycloak?code=the-code&state=${to.searchParams.get('state')}`,
    headers: { cookie: cookieOf(start) },
  });
  return { location: back.headers.location, cookie: cookieOf(back) };
}

describe('sign-in with Keycloak', () => {
  it('says the server has Keycloak', async () => {
    const setup = await app.inject({ method: 'GET', url: '/api/setup' });
    expect(setup.json()).toEqual({ completed: true, keycloak: true, password: true });
  });

  it('takes no password when the company turns password sign-in off, and no invitation', async () => {
    const keycloakOnly = await buildApp(
      loadConfig({
        AGENTOME_DATABASE_URL: container.getConnectionUri(),
        AGENTOME_DATA_DIR: dataDir,
        AGENTOME_LOG_LEVEL: 'silent',
        AGENTOME_PUBLIC_URL: publicUrl,
        AGENTOME_KEYCLOAK_ISSUER: 'http://127.0.0.1:1/realms/acme/',
        AGENTOME_KEYCLOAK_CLIENT_ID: 'agentome',
        AGENTOME_KEYCLOAK_CLIENT_SECRET: 'the client secret',
        AGENTOME_PASSWORD_SIGN_IN: 'false',
      }),
      { workerBundle: join(dataDir, 'no-bundle.mjs') },
    );
    try {
      const setup = await keycloakOnly.inject({ method: 'GET', url: '/api/setup' });
      expect(setup.json()).toEqual({ completed: true, keycloak: true, password: false });
      // The admin's own password, right as it is, opens nothing: Keycloak and its second factor do.
      const signIn = await keycloakOnly.inject({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        remoteAddress: nextAddress(),
        headers: { origin: publicUrl },
        payload: { email: 'ann@acme.com', password: 'the admin password' },
      });
      expect(signIn.statusCode).toBeGreaterThanOrEqual(400);
      expect(signIn.headers['set-cookie']).toBeUndefined();
      const accept = await keycloakOnly.inject({
        method: 'POST',
        url: '/api/invitations/any-token/accept',
        headers: { origin: publicUrl },
        payload: { name: 'Bob', email: 'bob@acme.com', password: 'a long password!' },
      });
      expect(accept.statusCode).toBe(403);
      expect(accept.json<{ error: { message: string } }>().error.message).toMatch(/Keycloak/);
    } finally {
      await keycloakOnly.close();
    }
  });

  it('makes a member of a new person and signs them in', async () => {
    const { location, cookie } = await signInWithKeycloak();
    expect(location).toBe('/tasks');
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    expect(me.json()).toMatchObject({
      email: 'kim@acme.com',
      name: 'Kim Keycloak',
      role: 'member',
    });
    // The tokens Keycloak gave are kept only encrypted.
    const [account] = await db.select().from(accounts).where(eq(accounts.providerId, 'keycloak'));
    expect(account?.accessToken).not.toBe('access');
  });

  it('signs a person who has a password in to the same account', async () => {
    person = { sub: 'k-2', email: 'ann@acme.com', name: 'Ann from Keycloak' };
    const { location, cookie } = await signInWithKeycloak();
    expect(location).toBe('/tasks');
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    expect(me.json()).toMatchObject({ email: 'ann@acme.com', role: 'admin' });
    expect(await db.select().from(users).where(eq(users.email, 'ann@acme.com'))).toHaveLength(1);
  });

  it('never joins an account to a sign-in whose address Keycloak has not verified', async () => {
    person = { sub: 'k-9', email: 'ann@acme.com', name: 'Not Ann', email_verified: false };
    const { location } = await signInWithKeycloak();
    expect(location).toBe('/login?error=account_not_linked');
  });

  it('takes no id_token posted to the sign-in, only the code flow', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/social',
      remoteAddress: nextAddress(),
      headers: { origin: publicUrl },
      payload: { provider: 'keycloak', idToken: { token: 'a.b.c' } },
    });
    expect(response.statusCode).toBe(400);
  });

  it('never joins an account whose address came from an open invitation', async () => {
    const invited = await app.inject({
      method: 'POST',
      url: '/api/invitations',
      headers: { origin: publicUrl, cookie: adminCookie },
      payload: {},
    });
    const token = invited.json<{ url: string }>().url.split('/invite/')[1];
    const accepted = await app.inject({
      method: 'POST',
      url: `/api/invitations/${token}/accept`,
      headers: { origin: publicUrl },
      payload: { name: 'Lee', email: 'lee@acme.com', password: 'whoever had the link' },
    });
    expect(accepted.statusCode).toBe(201);
    person = { sub: 'k-3', email: 'lee@acme.com', name: 'Lee Keycloak' };
    const { location } = await signInWithKeycloak();
    expect(location).toBe('/login?error=account_not_linked');
  });

  it('keeps a disabled person out', async () => {
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.email, 'kim@acme.com'));
    person = { sub: 'k-1', email: 'kim@acme.com', name: 'Kim Keycloak' };
    const { location, cookie } = await signInWithKeycloak();
    expect(location).toMatch(/^\/login\?error=/);
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it('stops joining a sign-in to an account whose address its owner changed', async () => {
    const changed = await app.inject({
      method: 'PATCH',
      url: '/api/me',
      headers: { origin: publicUrl, cookie: adminCookie },
      payload: { email: 'boss@acme.com', currentPassword: 'the admin password' },
    });
    expect(changed.statusCode).toBe(200);
    const [row] = await db.select().from(users).where(eq(users.email, 'boss@acme.com'));
    expect(row?.emailVerified).toBe(false);
  });
});

describe('the Keycloak group of admins', () => {
  let grouped: Awaited<ReturnType<typeof buildApp>>;
  const roleOf = async (email: string) =>
    (await db.select({ role: users.role }).from(users).where(eq(users.email, email)))[0]?.role;
  const as = async (sub: string, groups?: unknown, server = grouped) => {
    person = { sub, email: `${sub}@acme.com`, name: sub, ...(groups !== undefined && { groups }) };
    return signInWithKeycloak(server);
  };

  beforeAll(async () => {
    grouped = await buildApp(
      loadConfig({ ...env, AGENTOME_KEYCLOAK_ADMIN_GROUP: '/agentome/admins' }),
      { workerBundle: join(dataDir, 'no-bundle.mjs') },
    );
  });
  afterAll(() => grouped?.close());

  it('makes whoever is in it an admin from the first sign-in, and nobody else', async () => {
    const { cookie } = await as('gina', ['/everyone', '/agentome/admins']);
    const list = await grouped.inject({ method: 'GET', url: '/api/users', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    await as('hal', ['/agentome/admins']);
    expect(await roleOf('hal@acme.com')).toBe('admin');
    for (const [sub, groups] of [
      ['ivy', undefined],
      ['jon', []],
      ['kay', ['/other/agentome/admins', '/agentome/admins/deputies', '/Agentome/Admins']],
      // A bare name is what another group, or a role of the realm, could bring too.
      ['pia', ['admins', 'agentome/admins']],
      ['lou', '/agentome/admins'],
      ['mia', { '/agentome/admins': true }],
      ['ned', ['//agentome/admins', 7]],
    ] as const) {
      await as(sub, groups);
      expect(await roleOf(`${sub}@acme.com`)).toBe('member');
    }
  });

  it('follows the group at each sign-in, and a former admin keeps no invitation', async () => {
    const { cookie } = await as('gina', ['/agentome/admins']);
    const invited = await grouped.inject({
      method: 'POST',
      url: '/api/invitations',
      headers: { origin: publicUrl, cookie },
      payload: { role: 'admin' },
    });
    const token = invited.json<{ url: string }>().url.split('/invite/')[1];
    // Out of every group: Keycloak leaves the claim away.
    await as('gina');
    expect(await roleOf('gina@acme.com')).toBe('member');
    // A session from before has the role no longer either.
    const list = await grouped.inject({ method: 'GET', url: '/api/users', headers: { cookie } });
    expect(list.statusCode).toBe(403);
    const link = await grouped.inject({ method: 'GET', url: `/api/invitations/${token}` });
    expect(link.json()).toEqual({ valid: false, reason: 'revoked' });
    await as('gina', ['/agentome/admins']);
    expect(await roleOf('gina@acme.com')).toBe('admin');
  });

  it('leaves the only admin an admin, and a disabled one out', async () => {
    await db.update(users).set({ role: 'member' });
    await db.update(users).set({ role: 'admin' }).where(eq(users.email, 'hal@acme.com'));
    await as('hal', ['/everyone']);
    expect(await roleOf('hal@acme.com')).toBe('admin');
    // A disabled admin is none: whoever is left stays one.
    await as('gina', ['/agentome/admins']);
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.email, 'gina@acme.com'));
    await as('hal');
    expect(await roleOf('hal@acme.com')).toBe('admin');
    const { location } = await as('gina', ['/agentome/admins']);
    expect(location).toMatch(/^\/login\?error=/);
  });

  it('counts only the admins who can sign in, where there are no passwords', async () => {
    await db.update(users).set({ role: 'member', disabledAt: null });
    const keycloakOnly = await buildApp(
      loadConfig({
        ...env,
        AGENTOME_KEYCLOAK_ADMIN_GROUP: '/agentome/admins',
        AGENTOME_PASSWORD_SIGN_IN: 'false',
      }),
      { workerBundle: join(dataDir, 'no-bundle.mjs') },
    );
    try {
      // Lee joined with a password and never through Keycloak: an admin by name alone here.
      await db.update(users).set({ role: 'admin' }).where(eq(users.email, 'lee@acme.com'));
      await as('hal', ['/agentome/admins'], keycloakOnly);
      await as('hal', [], keycloakOnly);
      expect(await roleOf('hal@acme.com')).toBe('admin');
      // Where passwords open the door, Lee is one to leave the installation to.
      await as('hal', []);
      expect(await roleOf('hal@acme.com')).toBe('member');
    } finally {
      await keycloakOnly.close();
    }
  });

  it('changes nothing without the setting', async () => {
    await as('olga', ['/agentome/admins'], app);
    expect(await roleOf('olga@acme.com')).toBe('member');
    await db.update(users).set({ role: 'admin' }).where(eq(users.email, 'olga@acme.com'));
    await as('olga', [], app);
    expect(await roleOf('olga@acme.com')).toBe('admin');
  });
});

describe('the Keycloak group of users', () => {
  const userOf = (email: string) => db.select().from(users).where(eq(users.email, email));
  const keycloakAccountsOf = (userId: string) =>
    db
      .select()
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, 'keycloak')));
  const as = async (
    server: Awaited<ReturnType<typeof buildApp>>,
    sub: string,
    groups?: unknown,
  ) => {
    person = { sub, email: `${sub}@acme.com`, name: sub, ...(groups !== undefined && { groups }) };
    return signInWithKeycloak(server);
  };
  const withGroups = async (
    groups: Record<string, string>,
    run: (server: Awaited<ReturnType<typeof buildApp>>) => Promise<void>,
  ) => {
    const server = await buildApp(loadConfig({ ...env, ...groups }), {
      workerBundle: join(dataDir, 'no-bundle.mjs'),
    });
    try {
      await run(server);
    } finally {
      await server.close();
    }
  };
  const both = {
    AGENTOME_KEYCLOAK_ADMIN_GROUP: '/agentome/admins',
    AGENTOME_KEYCLOAK_USER_GROUP: '/agentome/users',
  };
  const refused = '/login?error=not_in_group';

  beforeAll(async () => {
    // Two who sign in with passwords, so that nobody below is the only admin by accident.
    await db.update(users).set({ role: 'admin', disabledAt: null });
  });

  it('lets in its people and the admins’, and makes nobody else an account', async () => {
    await withGroups(both, async (server) => {
      await as(server, 'una', ['/agentome/users']);
      expect((await userOf('una@acme.com'))[0]?.role).toBe('member');
      await as(server, 'vic', ['/agentome/admins']);
      expect((await userOf('vic@acme.com'))[0]?.role).toBe('admin');
      for (const [sub, groups] of [
        ['wes', undefined],
        ['xan', []],
        ['yul', ['/everyone', 'users', 'agentome/users', '/agentome/users/guests']],
        ['zoe', '/agentome/users'],
      ] as const) {
        const { location, cookie } = await as(server, sub, groups);
        expect(location).toContain(refused);
        expect(await userOf(`${sub}@acme.com`)).toEqual([]);
        const me = await server.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
        expect(me.statusCode).toBe(401);
      }
    });
  });

  it('refuses whoever left the groups, and gives back the sign-in with the group', async () => {
    await withGroups(both, async (server) => {
      const { cookie } = await as(server, 'una', ['/agentome/users']);
      expect((await as(server, 'una')).location).toContain(refused);
      // The session from before is not this sign-in's to end: an admin disables the person.
      const me = await server.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
      expect(me.statusCode).toBe(200);
      expect((await as(server, 'una', ['/agentome/users'])).location).toBe('/tasks');
    });
  });

  it('joins no account with a password to a sign-in it refuses', async () => {
    const [tess] = await db
      .insert(users)
      .values({ name: 'Tess', email: 'tess@acme.com', emailVerified: true })
      .returning();
    await withGroups(both, async (server) => {
      expect((await as(server, 'tess')).location).toContain(refused);
      expect(await keycloakAccountsOf(tess?.id ?? '')).toEqual([]);
      expect((await as(server, 'tess', ['/agentome/users'])).location).toBe('/tasks');
      expect(await keycloakAccountsOf(tess?.id ?? '')).toHaveLength(1);
    });
  });

  it('works without a group of admins, whose roles stay as People has them', async () => {
    await withGroups({ AGENTOME_KEYCLOAK_USER_GROUP: '/agentome/users' }, async (server) => {
      expect((await as(server, 'vic', ['/agentome/users'])).location).toBe('/tasks');
      expect((await userOf('vic@acme.com'))[0]?.role).toBe('admin');
      expect((await as(server, 'vic', ['/agentome/admins'])).location).toContain(refused);
    });
  });

  it('leaves one of two admins in when the path is mistyped, with passwords and without', async () => {
    for (const AGENTOME_PASSWORD_SIGN_IN of ['true', 'false']) {
      await db.update(users).set({ role: 'member', disabledAt: null });
      const two = inArray(users.email, ['vic@acme.com', 'una@acme.com']);
      await db.update(users).set({ role: 'admin' }).where(two);
      await withGroups({ ...both, AGENTOME_PASSWORD_SIGN_IN }, async (server) => {
        expect((await as(server, 'vic', ['/agentome/adminz'])).location).toContain(refused);
        expect((await as(server, 'una', ['/agentome/adminz'])).location).toBe('/tasks');
      });
      const left = await db
        .select({ email: users.email })
        .from(users)
        .where(eq(users.role, 'admin'));
      expect(left).toEqual([{ email: 'una@acme.com' }]);
    }
  });

  it('takes the role from an admin it refuses, with the invitations they made', async () => {
    const [vic] = await userOf('vic@acme.com');
    await db.update(users).set({ role: 'admin' });
    await db.insert(invitations).values({
      tokenHash: 'vics',
      role: 'admin',
      createdBy: vic?.id ?? '',
      expiresAt: new Date(Date.now() + 60_000),
    });
    await withGroups(both, async (server) => {
      expect((await as(server, 'vic')).location).toContain(refused);
    });
    expect((await userOf('vic@acme.com'))[0]?.role).toBe('member');
    const [link] = await db.select().from(invitations).where(eq(invitations.tokenHash, 'vics'));
    expect(link?.revokedAt).not.toBeNull();
    // Without a group of admins the realm says nothing of roles: they stay.
    await db.update(users).set({ role: 'admin' });
    await withGroups({ AGENTOME_KEYCLOAK_USER_GROUP: '/agentome/users' }, async (server) => {
      expect((await as(server, 'vic')).location).toContain(refused);
    });
    expect((await userOf('vic@acme.com'))[0]?.role).toBe('admin');
  });

  it('lets nobody into the only admin’s account by its address alone, while there are passwords', async () => {
    await db.update(users).set({ role: 'member' });
    const [nia] = await db
      .insert(users)
      .values({ name: 'Nia', email: 'nia@acme.com', emailVerified: true, role: 'admin' })
      .returning();
    await db.insert(accounts).values({
      userId: nia?.id ?? '',
      accountId: nia?.id ?? '',
      providerId: 'credential',
      password: 'a hash',
    });
    await withGroups(both, async (server) => {
      expect((await as(server, 'nia')).location).toContain(refused);
      expect(await keycloakAccountsOf(nia?.id ?? '')).toEqual([]);
      expect((await userOf('nia@acme.com'))[0]?.role).toBe('admin');
    });
    // Without passwords it is their only way in.
    await withGroups({ ...both, AGENTOME_PASSWORD_SIGN_IN: 'false' }, async (server) => {
      expect((await as(server, 'nia')).location).toBe('/tasks');
      expect((await userOf('nia@acme.com'))[0]?.role).toBe('admin');
    });
  });

  it('always lets in the only admin who can sign in, and no disabled one', async () => {
    await db.update(users).set({ role: 'member' });
    await db.update(users).set({ role: 'admin' }).where(eq(users.email, 'vic@acme.com'));
    await withGroups(both, async (server) => {
      expect((await as(server, 'vic')).location).toBe('/tasks');
      expect((await userOf('vic@acme.com'))[0]?.role).toBe('admin');
      expect((await as(server, 'una')).location).toContain(refused);
      await db.update(users).set({ disabledAt: new Date() }).where(eq(users.email, 'vic@acme.com'));
      expect((await as(server, 'vic')).location).toMatch(/^\/login\?error=/);
    });
  });
});
