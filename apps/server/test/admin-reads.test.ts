import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agents, createDb, type Db, eq, migrate, tasks, toolCalls, runs } from '@agentome/db';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { enqueueRun } from '../src/runs/service.js';
import { licenseEnterprise, secondStepForAdmins, setupCodeIn } from './app.js';

// What an admin sees of other people's work: everything of their agents, teams, chats, tasks and
// runs, and none of it to change. A member sees nothing of it.

type Person = { id: string; name: string; cookie: string };
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

let container: StartedPostgreSqlContainer;
let app: Awaited<ReturnType<typeof buildApp>>;
let db: Db;
let dataDir: string;
let admin: Person;
let owner: Person;
let other: Person;
let lead: string;
let team: string;
let task: string;
let run: string;

const call = (who: Person, method: Method, url: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { cookie: who.cookie } });

function cookieOf(response: LightMyRequestResponse): string {
  const setCookie = response.headers['set-cookie'] ?? [];
  return (Array.isArray(setCookie) ? setCookie : [setCookie])
    .map((cookie) => cookie.split(';', 1)[0])
    .join('; ');
}

async function invited(name: string): Promise<Person> {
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

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16').start();
  dataDir = mkdtempSync(join(tmpdir(), 'agentome-admin-reads-'));
  await migrate(container.getConnectionUri());
  const config = loadConfig({
    AGENTOME_DATABASE_URL: container.getConnectionUri(),
    AGENTOME_DATA_DIR: dataDir,
    AGENTOME_LOG_LEVEL: 'silent',
  });
  app = await buildApp(config);
  db = createDb(container.getConnectionUri(), () => {});
  const setup = await app.inject({
    method: 'POST',
    url: '/api/setup',
    payload: {
      code: setupCodeIn(dataDir),
      orgName: 'Acme',
      admin: { name: 'Ann', email: 'admin@example.com', password: 'the admin password' },
    },
  });
  await secondStepForAdmins(container.getConnectionUri());
  await licenseEnterprise(db);
  admin = { ...setup.json<Omit<Person, 'cookie'>>(), cookie: cookieOf(setup) };
  owner = await invited('olga');
  other = await invited('oscar');

  const agent = async (name: string) =>
    (await call(owner, 'POST', '/api/agents', { name })).json<{ id: string }>().id;
  lead = await agent('Payments lead');
  const made = await call(owner, 'POST', '/api/teams', {
    name: 'Payments',
    leadId: lead,
    members: [await agent('Payments backend')],
  });
  team = made.json<{ id: string }>().id;
  await call(owner, 'PATCH', `/api/teams/${team}`, { chatEnabled: true });
  await call(owner, 'POST', `/api/teams/${team}/chat`, { body: 'How are the refunds?' });
  const [row] = await db
    .insert(tasks)
    .values({ agentId: lead, title: 'Refunds', source: 'manual', createdBy: owner.id })
    .returning();
  if (!row) throw new Error('no task');
  task = row.id;
  run = (await enqueueRun(db, task, owner.id)).id;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.$client.end();
  await container?.stop();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

const lists = ['agents', 'teams', 'tasks', 'runs'] as const;
const pages = () => [
  `/api/agents/${lead}`,
  `/api/teams/${team}`,
  `/api/teams/${team}/chat`,
  `/api/tasks/${task}`,
  `/api/tasks/${task}/changes`,
  `/api/runs/${run}`,
  `/api/runs/${run}/events`,
];

describe("an admin and other people's work", () => {
  it('lists it only when asked for all, each with whose it is', async () => {
    for (const list of lists) {
      const own = (await call(admin, 'GET', `/api/${list}`)).json<Record<string, unknown[]>>();
      expect(own[list], list).toEqual([]);
      const all = (await call(admin, 'GET', `/api/${list}?all=true`)).json<
        Record<string, { owner: { name: string } }[]>
      >();
      expect(all[list]?.length, list).toBeGreaterThan(0);
      expect(all[list]?.every((item) => item.owner.name === 'olga')).toBe(true);
    }
  });

  it('opens each page of it, marked as not theirs to change', async () => {
    for (const url of pages()) {
      const response = await call(admin, 'GET', url);
      expect(response.statusCode, url).toBe(200);
    }
    const read = async (who: Person, url: string) =>
      (await call(who, 'GET', url)).json<{ canEdit: boolean }>().canEdit;
    for (const url of [
      `/api/agents/${lead}`,
      `/api/teams/${team}`,
      `/api/tasks/${task}`,
      `/api/runs/${run}`,
    ]) {
      expect(await read(admin, url), url).toBe(false);
      expect(await read(owner, url), url).toBe(true);
    }
    const chat = (await call(admin, 'GET', `/api/teams/${team}/chat`)).json();
    expect(chat.team).toMatchObject({ canEdit: false, owner: { name: 'olga' } });
    expect(chat.messages[0]).toMatchObject({ body: 'How are the refunds?' });
    // An answer that failed links its run, which an admin opens, and going ones are not theirs to stop.
    const [answer] = await db.select().from(runs).where(eq(runs.chatTeamId, team));
    expect(answer?.status).toBe('queued');
    expect(chat.stoppable).toEqual([]);
    const answerIs = (status: 'failed' | 'queued') =>
      db
        .update(runs)
        .set({ status })
        .where(eq(runs.id, answer?.id ?? ''));
    await answerIs('failed');
    const after = (await call(admin, 'GET', `/api/teams/${team}/chat`)).json();
    expect(after.failed).toMatchObject([{ agentId: lead, runId: answer?.id }]);
    await answerIs('queued');
  });

  it('changes none of it, and reads neither the memory nor the approvals', async () => {
    const refused: [Method, string, object?][] = [
      ['PATCH', `/api/agents/${lead}`, { name: 'Mine' }],
      ['POST', `/api/agents/${lead}/archive`],
      ['POST', `/api/agents/${lead}/duplicate`],
      ['GET', `/api/agents/${lead}/export`],
      ['GET', `/api/agents/${lead}/memory`],
      ['GET', `/api/agents/${lead}/workspace-preview`],
      ['PATCH', `/api/teams/${team}`, { name: 'Mine' }],
      ['POST', `/api/teams/${team}/duplicate`],
      ['GET', `/api/teams/${team}/export`],
      ['DELETE', `/api/teams/${team}`],
      ['POST', `/api/teams/${team}/chat`, { body: 'Hello' }],
      ['PATCH', `/api/tasks/${task}`, { title: 'Mine' }],
      ['PATCH', `/api/tasks/${task}`, {}],
      ['POST', `/api/tasks/${task}/run`],
      ['POST', `/api/tasks/${task}/comments`, { body: 'Hello' }],
      ['DELETE', `/api/tasks/${task}`],
      ['POST', `/api/runs/${run}/cancel`],
    ];
    for (const [method, url, body] of refused) {
      expect((await call(admin, method, url, body)).statusCode, `${method} ${url}`).toBe(404);
    }
    expect((await call(admin, 'GET', '/api/approvals')).json()).toEqual({ approvals: [] });
    const [kept] = await db.select().from(agents).where(eq(agents.id, lead));
    expect(kept).toMatchObject({ name: 'Payments lead', status: 'active' });
  });

  it('shows an answered question of a task, and leaves a waiting one to its owner', async () => {
    const asked = (question: string, decision: 'pending' | 'approved') => ({
      runId: run,
      agentId: lead,
      tool: 'ask_owner',
      input: { question },
      decision,
    });
    await db
      .insert(toolCalls)
      .values([asked('Which bank?', 'approved'), asked('When?', 'pending')]);
    const questions = async (who: Person) =>
      (await call(who, 'GET', `/api/tasks/${task}`))
        .json<{ questions: { question: string }[] }>()
        .questions.map((one) => one.question)
        .sort();
    expect(await questions(admin)).toEqual(['Which bank?']);
    expect(await questions(owner)).toEqual(['When?', 'Which bank?']);
  });

  it('is still nothing to another member', async () => {
    for (const url of pages()) {
      expect((await call(other, 'GET', url)).statusCode, url).toBe(404);
    }
    for (const list of lists) {
      expect((await call(other, 'GET', `/api/${list}?all=true`)).statusCode, list).toBe(403);
    }
  });
});
