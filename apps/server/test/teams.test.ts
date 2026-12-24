import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from '@agentome/db';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { prepareInstallation } from '../src/setup.js';
import { licenseEnterpriseAt, secondStepForAdmins, setupCodeIn } from './app.js';

// Teams as their own thing, against the real server and database.

let container: StartedPostgreSqlContainer;
let app: Awaited<ReturnType<typeof buildApp>>;
let dataDir: string;
let cookie: string;

type Ref = { id: string; name: string };
type Team = { id: string; name: string; mode: string; lead: Ref; members: Ref[]; steps: unknown[] };

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16').start();
  dataDir = mkdtempSync(join(tmpdir(), 'agentome-teams-'));
  await migrate(container.getConnectionUri());
  const config = loadConfig({
    AGENTOME_DATABASE_URL: container.getConnectionUri(),
    AGENTOME_DATA_DIR: dataDir,
    AGENTOME_LOG_LEVEL: 'silent',
  });
  app = await buildApp(config);
  // Seeds the role templates, as a server's start does.
  await prepareInstallation(config, app.log);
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
  await licenseEnterpriseAt(container.getConnectionUri());
  cookie = cookieOf(setup);
}, 120_000);

afterAll(async () => {
  await app?.close();
  await container?.stop();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

function cookieOf(response: LightMyRequestResponse): string {
  const setCookie = response.headers['set-cookie'] ?? [];
  return (Array.isArray(setCookie) ? setCookie : [setCookie])
    .map((value) => value.split(';', 1)[0])
    .join('; ');
}

const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { cookie } });

const agent = async (name: string) =>
  (await call('POST', '/api/agents', { name })).json<{ id: string }>().id;

describe('a team', () => {
  it('is made of a lead and members added to it, and its lead leads no other', async () => {
    const [lead, backend, qa] = [await agent('Lead'), await agent('Backend'), await agent('QA')];
    const created = await call('POST', '/api/teams', { name: 'Payments', leadId: lead });
    expect(created.statusCode, created.body).toBe(201);
    const team = created.json<Team>();
    expect(team).toMatchObject({ name: 'Payments', mode: 'auto', lead: { id: lead }, members: [] });

    const grown = await call('PATCH', `/api/teams/${team.id}`, { members: [backend, qa] });
    expect(grown.json<Team>().members.map((member) => member.name)).toEqual(['Backend', 'QA']);
    // The lead's runs now ask about team steps, as its policies show.
    const view = (await call('GET', `/api/agents/${lead}`)).json<{ tools: { name: string }[] }>();
    expect(view.tools.map((tool) => tool.name)).toContain('team_step');

    const second = await call('POST', '/api/teams', { name: 'Again', leadId: lead });
    expect(second.statusCode).toBe(409);
    expect(second.json<{ error: { message: string } }>().error.message).toBe(
      'Lead already leads Payments',
    );
    const own = await call('PATCH', `/api/teams/${team.id}`, { members: [lead] });
    expect(own.statusCode).toBe(400);

    const listed = (await call('GET', '/api/teams')).json<{ teams: Team[] }>().teams;
    expect(listed.map((each) => each.name)).toContain('Payments');
  });

  it('in manual keeps its steps to members, and drops a member who leaves from them', async () => {
    const [lead, a, b] = [await agent('Lead 2'), await agent('A'), await agent('B')];
    const team = (
      await call('POST', '/api/teams', {
        name: 'Steps',
        leadId: lead,
        mode: 'manual',
        members: [a, b],
        steps: [
          { agents: [a], note: 'First' },
          { agents: [b], note: 'Then' },
        ],
      })
    ).json<Team>();
    const left = await call('PATCH', `/api/teams/${team.id}`, { members: [a] });
    expect(left.json<Team>().steps).toEqual([{ agents: [a], note: 'First' }]);
  });

  it('is copied whole: new agents, the steps on them, and the originals untouched', async () => {
    const [lead, a] = [await agent('Lead 3'), await agent('Writer')];
    const team = (
      await call('POST', '/api/teams', {
        name: 'Docs',
        leadId: lead,
        mode: 'manual',
        members: [a],
        steps: [{ agents: [a], note: 'Write' }],
      })
    ).json<Team>();
    const copied = await call('POST', `/api/teams/${team.id}/duplicate`);
    expect(copied.statusCode, copied.body).toBe(201);
    const copy = copied.json<Team>();
    expect(copy.name).toBe('Docs (copy)');
    expect(copy.lead).toMatchObject({ name: 'Lead 3 (copy)' });
    expect(copy.lead.id).not.toBe(lead);
    const writer = copy.members[0];
    expect(writer).toMatchObject({ name: 'Writer (copy)' });
    expect(writer?.id).not.toBe(a);
    expect(copy.steps).toEqual([{ agents: [writer?.id], note: 'Write' }]);

    expect((await call('DELETE', `/api/teams/${team.id}`)).statusCode).toBe(204);
    expect((await call('GET', `/api/teams/${team.id}`)).statusCode).toBe(404);
    expect((await call('GET', `/api/agents/${lead}`)).statusCode).toBe(200);
  });

  it('is made from a template: its agents from role templates, in manual with its steps', async () => {
    const listed = await call('GET', '/api/teams/templates');
    expect(listed.statusCode, listed.body).toBe(200);
    const [template] = listed.json<{ templates: { name: string; members: string[] }[] }>()
      .templates;
    expect(template).toMatchObject({ name: 'Development team', lead: 'Development lead' });

    const created = await call('POST', '/api/teams/from-template', {
      template: 'Development team',
      name: 'Checkout',
    });
    expect(created.statusCode, created.body).toBe(201);
    const team = created.json<
      Omit<Team, 'steps'> & { steps: { agents: string[]; note: string }[] }
    >();
    expect(team).toMatchObject({
      name: 'Checkout',
      mode: 'manual',
      lead: { name: 'Development lead' },
    });
    expect(team.members.map((member) => member.name)).toEqual(template!.members);
    const nameOf = (id: string) => team.members.find((member) => member.id === id)?.name;
    expect(team.steps.map((step) => step.agents.map(nameOf))).toEqual([
      ['Backend developer', 'Frontend developer'],
      ['Code reviewer'],
      ['QA engineer'],
    ]);
    // Each agent is its role template's prefill, owned by the person.
    const lead = (await call('GET', `/api/agents/${team.lead.id}`)).json<{
      roleTitle: string;
      instructions: string;
      template: { name: string } | null;
    }>();
    expect(lead).toMatchObject({
      roleTitle: 'Development lead',
      template: { name: 'Development lead' },
    });
    expect(lead.instructions).toContain('change request');

    expect((await call('POST', '/api/teams/from-template', { template: 'Nope' })).statusCode).toBe(
      404,
    );
  });
});

type TeamFile = {
  format: string;
  team: { name: string; mode: string; chatEnabled: boolean; steps: { agents: number[] }[] };
  agents: {
    name: string;
    skills: { content: string }[];
    tools: { name: string; policy: string }[];
  }[];
};

describe('a team file', () => {
  it('carries the team and its agents, and imports as a new team with their policies', async () => {
    const [lead, writer, gone] = [
      await agent('File lead'),
      await agent('File writer'),
      await agent('File gone'),
    ];
    const skill = await call('POST', '/api/library/skills', {
      content: '---\nname: team-notes\ndescription: Writes the notes.\n---\n',
    });
    await call('PUT', `/api/agents/${writer}/skills`, {
      skills: [skill.json<{ id: string }>().id],
    });
    const team = (
      await call('POST', '/api/teams', {
        name: 'Release',
        leadId: lead,
        mode: 'manual',
        members: [writer, gone],
        steps: [
          { agents: [writer], note: 'Write' },
          { agents: [gone], note: 'Gone' },
        ],
      })
    ).json<Team>();
    await call('PATCH', `/api/teams/${team.id}`, { chatEnabled: true });
    await call('PUT', `/api/agents/${lead}/tools/team_step`, { policy: 'allow' });
    // An archived member stays behind, and its step with it.
    await call('POST', `/api/agents/${gone}/archive`);

    const exported = await call('GET', `/api/teams/${team.id}/export`);
    expect(exported.statusCode, exported.body).toBe(200);
    expect(exported.headers['content-disposition']).toBe(
      'attachment; filename="release.team.json"',
    );
    const file = exported.json<TeamFile>();
    expect(file.format).toBe('agentome/team@1');
    expect(file.team).toEqual({
      name: 'Release',
      mode: 'manual',
      chatEnabled: true,
      steps: [{ agents: [1], note: 'Write' }],
    });
    expect(file.agents.map((one) => one.name)).toEqual(['File lead', 'File writer']);
    expect(file.agents[1]?.skills).toHaveLength(1);
    expect(file.agents[0]?.tools).toContainEqual({ name: 'team_step', policy: 'allow' });
    expect(exported.body).not.toContain(lead);

    const imported = await call('POST', '/api/teams/import', file);
    expect(imported.statusCode, imported.body).toBe(201);
    const result = imported.json<{
      team: Team & { chatEnabled: boolean };
      skills: object[];
      missingServers: string[];
      allowed: object[];
    }>();
    expect(result.team).toMatchObject({ name: 'Release', mode: 'manual', chatEnabled: true });
    expect(result.team.lead.id).not.toBe(lead);
    const copy = result.team.members[0];
    expect(copy).toMatchObject({ name: 'File writer' });
    expect(copy?.id).not.toBe(writer);
    expect(result.team.steps).toEqual([{ agents: [copy?.id], note: 'Write' }]);
    expect(result.skills).toEqual([{ name: 'team-notes', version: 1, added: false }]);
    expect(result.allowed).toContainEqual({ agent: 'File lead', tool: 'team_step' });
    // The policies come with the team, unlike an agent's own import.
    const view = (await call('GET', `/api/agents/${result.team.lead.id}`)).json<{
      tools: { name: string; policy: string }[];
    }>();
    expect(view.tools.find((tool) => tool.name === 'team_step')?.policy).toBe('allow');
  });

  it('is refused whole when a step names an agent it does not have', async () => {
    const count = async () =>
      (await call('GET', '/api/agents')).json<{ agents: object[] }>().agents.length;
    const before = await count();
    const refused = await call('POST', '/api/teams/import', {
      format: 'agentome/team@1',
      team: { name: 'Broken', mode: 'manual', steps: [{ agents: [2], note: 'Nobody' }] },
      agents: [
        {
          name: 'Broken lead',
          roleTitle: '',
          instructions: '',
          engine: 'claude-code',
          modelPref: null,
          budget: null,
          template: null,
          skills: [],
          tools: [],
          mcpServers: [],
        },
      ],
    });
    expect(refused.statusCode, refused.body).toBe(400);
    expect(await count()).toBe(before);
  });
});
