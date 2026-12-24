// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../app';
import { admin, member, mockApi } from '../test-api';

// An admin's view of other people's agents, teams, tasks and runs: listed on asking, read only.

const olga = { id: 'u9', name: 'Olga Petrova' };
const lead = { id: 'a9', name: 'Payments lead', roleTitle: 'Lead', status: 'active' };
const team = {
  id: 't9',
  name: 'Payments',
  mode: 'auto',
  lead,
  owner: olga,
  canEdit: false,
  members: [],
  steps: [],
  chatEnabled: true,
};
const summary = {
  id: 'k9',
  title: 'Refund twice',
  agent: { id: 'a9', name: 'Payments lead' },
  owner: olga,
  canEdit: false,
  status: 'review',
  source: 'manual',
  repository: null,
  repositoryFromProject: false,
  createdBy: olga,
  createdAt: '2026-12-20T10:00:00.000000Z',
  project: null,
  latestRun: { id: 'r9', status: 'done', at: '2026-12-20T10:10:00.000Z' },
  changeRequest: null,
};
const task = {
  ...summary,
  agent: { ...summary.agent, status: 'active' },
  body: 'Customers were refunded twice.',
  externalError: null,
  connection: null,
  parent: null,
  subtasks: [],
  runs: [],
  changeRequests: [],
  comments: [],
  questions: [],
};
const agent = {
  ...lead,
  owner: olga,
  canEdit: false,
  lastRun: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  instructions: 'Split the refunds between the members.',
  engine: 'claude-code',
  modelPref: null,
  runsOn: 'laptop',
  modelConnection: null,
  serverShell: false,
  budget: null,
  runDefaults: { maxMinutes: null, maxTurns: null, maxTokens: null },
  copiedFromAgentId: null,
  template: null,
  seat: null,
  people: [],
  tools: [],
  memoryDocuments: 0,
  spend: { usdThisMonth: 0, limit: null, reached: false, resumed: false },
  skills: [],
  mcpServers: [],
  projects: [],
};
const none = { tasks: [], nextBefore: null };

function open(path: string, routes: Parameters<typeof mockApi>[0] = {}, me = admin) {
  const calls = mockApi({
    'GET /api/me': me,
    'GET /api/agents?all=true': { agents: [agent] },
    'GET /api/teams?all=true': { teams: [team] },
    'GET /api/teams/t9': team,
    'GET /api/agents/a9': agent,
    'GET /api/models': { connections: [] },
    'GET /api/tasks/k9': task,
    'GET /api/tasks/k9/changes': { branches: [], requests: [], problem: null },
    'GET /api/tasks?status=open&limit=100&all=true': none,
    'GET /api/tasks?status=review&limit=100&all=true': { tasks: [summary], nextBefore: null },
    'GET /api/tasks?status=done&limit=50&all=true': none,
    'GET /api/tasks?all=true&agent=a9&limit=50': { tasks: [summary], nextBefore: null },
    ...routes,
  });
  const router = createMemoryRouter([{ path: '*', element: <App /> }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return { calls, router, user: userEvent.setup() };
}

const viewOnly = /This belongs to Olga Petrova/;

afterEach(cleanup);

describe("everyone's work", () => {
  it("lists everyone's tasks on asking, as their owners' to act on", async () => {
    const { router, user } = open('/tasks?agent=a1');
    await user.click(await screen.findByRole('tab', { name: "Everyone's" }));
    expect(router.state.location.search).toBe('?who=all');
    expect(await screen.findByRole('button', { name: /Needs its owner/ })).toBeTruthy();
    const row = screen.getByRole('link', { name: 'Refund twice' }).closest('li') as HTMLElement;
    expect(within(row).getAllByText(/Olga Petrova/).length).toBeGreaterThan(0);
    expect(within(row).queryByRole('checkbox')).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Accept' })).toBeNull();
  });

  it('is no choice for a member, whatever the address says', async () => {
    const { calls } = open('/tasks?who=all', {}, member);
    expect(await screen.findByText('No tasks yet')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: "Everyone's" })).toBeNull();
    expect(calls.some((call) => call.route.includes('all=true'))).toBe(false);
  });

  it("opens someone else's task with nothing to change", async () => {
    open('/tasks/k9');
    expect(await screen.findByText(viewOnly)).toBeTruthy();
    expect(screen.getByText('Customers were refunded twice.')).toBeTruthy();
    for (const name of ['Delete task', 'Mark as done', 'Run', 'Run again', 'Comment', 'Change']) {
      expect(screen.queryByRole('button', { name }), name).toBeNull();
    }
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it("opens someone else's agent: its instructions, and only Transfer", async () => {
    open('/agents/a9');
    expect(await screen.findByText(viewOnly)).toBeTruthy();
    expect(await screen.findByText('Split the refunds between the members.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Transfer ownership' })).toBeTruthy();
    for (const name of ['Run', 'Duplicate', 'Export', 'Archive', 'Preview workspace']) {
      expect(screen.queryByRole('button', { name }), name).toBeNull();
    }
  });

  it("opens someone else's team and reads its chat, with no box to write in", async () => {
    const { user } = open('/teams/t9', {
      'GET /api/teams/t9/chat': {
        team: {
          id: 't9',
          name: 'Payments',
          owner: olga,
          canEdit: false,
          lead: { id: 'a9', key: 'lead', name: 'Payments lead' },
          members: [],
        },
        messages: [
          {
            id: 'm1',
            kind: 'chat',
            author: { kind: 'person', ...olga },
            to: null,
            body: 'How are the refunds?',
            createdAt: '2026-12-20T10:00:00.000000Z',
            task: null,
            delivery: 'delivered',
          },
        ],
        nextBefore: null,
        typing: [],
        failed: [],
        stoppable: [],
        spentThisMonth: 0,
      },
    });
    expect(await screen.findByText(viewOnly)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete team' })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    await user.click(screen.getByRole('link', { name: 'Open the chat' }));
    expect(await screen.findByText('How are the refunds?')).toBeTruthy();
    expect(screen.getByText(viewOnly)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it("shows a picked team's work on Teams, asked for by its agents", async () => {
    open('/teams?who=all&team=t9');
    const feed = within(await screen.findByRole('region', { name: "Payments's work" }));
    expect(await feed.findByRole('button', { name: 'Refund twice' })).toBeTruthy();
    expect(feed.getByText(viewOnly)).toBeTruthy();
    expect(feed.queryByRole('button', { name: 'Accept' })).toBeNull();
    expect(feed.queryByRole('textbox')).toBeNull();
  });

  it('offers the switch to an admin with no agents, and a retry when the list fails', async () => {
    let broken = true;
    const { user } = open('/teams', {
      'GET /api/agents?all=true': () =>
        broken
          ? { status: 500, json: { error: { code: 'internal', message: 'Down' } } }
          : { json: { agents: [agent] } },
    });
    expect(await screen.findByText('No agents yet')).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: "Everyone's" }));
    expect(await screen.findByText("Couldn't load agents")).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Mine' })).toBeTruthy();
    broken = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: /^Payments/ })).toBeTruthy();
  });

  it("shows a team whose lead is archived as its owner's", async () => {
    open('/teams?who=all&team=t9', {
      'GET /api/agents?all=true': { agents: [{ ...agent, id: 'a8', name: 'Refunds' }] },
      'GET /api/teams?all=true': {
        teams: [{ ...team, members: [{ ...lead, id: 'a8', name: 'Refunds' }] }],
      },
      'GET /api/tasks?all=true&agent=a8&limit=50': {
        tasks: [{ ...summary, agent: { id: 'a8', name: 'Refunds' } }],
        nextBefore: null,
      },
    });
    const feed = within(await screen.findByRole('region', { name: "Payments's work" }));
    expect(await feed.findByRole('button', { name: 'Refund twice' })).toBeTruthy();
    expect(feed.getByText(viewOnly)).toBeTruthy();
  });

  it("says what a transfer changes for the agent's owner, not for the admin", async () => {
    const { user } = open('/agents/a9', { 'GET /api/people': { people: [olga] } });
    await user.click(await screen.findByRole('button', { name: 'Transfer ownership' }));
    expect(await screen.findByText(/^Olga Petrova loses access to it\./)).toBeTruthy();
  });

  it("drops a status only others have, in one's own list", async () => {
    open('/tasks?state=owner');
    expect(await screen.findByText('No tasks yet')).toBeTruthy();
  });
});
