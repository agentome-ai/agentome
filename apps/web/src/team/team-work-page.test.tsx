import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../app';
import { admin, mockApi } from '../test-api';

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const agentOf = (id: string, name: string, roleTitle: string, lastRun: object | null = null) => ({
  id,
  name,
  roleTitle,
  status: 'active',
  owner: { id: 'u1', name: 'Ann Admin' },
  lastRun,
  createdAt: '2026-10-12T09:00:00Z',
});
const agents = [
  agentOf('a1', 'Payments backend', 'Backend engineer', {
    id: 'r1',
    taskId: 't1',
    status: 'running',
    at: ago(3),
    task: { title: 'Add a README', project: null },
  }),
  agentOf('a2', 'Checkout QA', 'QA engineer'),
  agentOf('a3', 'Docs writer', 'Technical writer'),
];
const task = (
  id: string,
  title: string,
  agent: (typeof agents)[number],
  status = 'open',
  latestRun: object | null = null,
) => ({
  id,
  title,
  agent: { id: agent.id, name: agent.name },
  status,
  source: 'manual',
  repository: null,
  createdBy: { id: 'u1', name: 'Ann Admin' },
  createdAt: ago(60),
  latestRun,
  changeRequest: null,
  repositoryFromProject: false,
  project: null,
});
const page = (tasks: object[]) => ({ tasks, nextBefore: null });
const approval = {
  id: 'c1',
  tool: 'Bash',
  input: { command: 'pnpm publish' },
  runId: 'r2',
  agent: { id: 'a2', name: 'Checkout QA' },
  task: { id: 't2', title: 'Release the SDK', repository: null },
  createdAt: ago(2),
};

function renderTeam(routes: Parameters<typeof mockApi>[0] = {}, at = '/teams') {
  const calls = mockApi({
    'GET /api/me': admin,
    'GET /api/agents': { agents },
    'GET /api/approvals': { approvals: [approval] },
    'GET /api/teams': {
      teams: [
        {
          id: 'team1',
          name: 'Payments',
          mode: 'auto',
          lead: { id: 'a1', name: 'Payments backend', roleTitle: '', status: 'active' },
          members: [{ id: 'a2', name: 'Checkout QA', roleTitle: '', status: 'active' }],
          steps: [],
        },
      ],
    },
    'GET /api/tasks?status=open&limit=100': page([
      task('t1', 'Add a README', agents[0]!, 'open', { id: 'r1', status: 'running', at: ago(3) }),
      task('t2', 'Release the SDK', agents[1]!, 'open', {
        id: 'r2',
        status: 'waiting_approval',
        at: ago(2),
      }),
    ]),
    'GET /api/tasks?status=review&limit=100': page([
      task('t3', 'Check the checkout', agents[1]!, 'review', {
        id: 'r3',
        status: 'done',
        at: ago(20),
      }),
    ]),
    ...routes,
  });
  const router = createMemoryRouter([{ path: '*', element: <App /> }], { initialEntries: [at] });
  render(<RouterProvider router={router} />);
  return { calls, router, user: userEvent.setup() };
}

describe('Team', () => {
  it('lists the agents by team, the lead first, says who waits on the person and opens that one', async () => {
    const { user } = renderTeam();
    const list = within(await screen.findByRole('region', { name: 'Agents' }));
    // Every team opens folded, with what waits on the person in it: here Checkout QA's step to
    // approve and result to review.
    const team = await list.findByRole('button', { name: 'Payments, 2 waiting on you' });
    expect(team).toBeTruthy();
    expect(
      list.getByRole('button', { name: 'Unfold Payments' }).getAttribute('aria-expanded'),
    ).toBe('false');
    expect(list.queryByRole('button', { name: /^Checkout QA/ })).toBeNull();
    await user.click(list.getByRole('button', { name: 'Unfold Payments' }));
    expect(list.getByRole('button', { name: 'Checkout QA, 2 waiting on you' })).toBeTruthy();
    const payments = list.getAllByRole('listitem').map((item) => item.textContent);
    expect(payments[0]).toContain('Payments backend');
    expect(payments[0]).toContain('Lead');
    expect(list.getByRole('button', { name: 'Payments backend, lead' })).toBeTruthy();
    // The agents in no team stay folded.
    expect(list.getByRole('heading', { name: /No team/ })).toBeTruthy();
    expect(list.queryByRole('button', { name: 'Docs writer' })).toBeNull();
    // The one at work says what it works on.
    expect(list.getByText('Add a README')).toBeTruthy();
    // With nothing picked, the feed is the first agent that waits on the person.
    const feed = within(screen.getByRole('region', { name: "Checkout QA's work" }));
    expect(feed.getByText('Release the SDK', { selector: 'button' })).toBeTruthy();
    expect(feed.getByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(feed.getByRole('button', { name: 'Accept' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Teams chart' }).getAttribute('href')).toBe(
      '/teams/chart',
    );
  });

  it('starts a team from here, before there is one, since the chart is off the menu', async () => {
    const team = {
      id: 't4',
      name: 'Development team',
      mode: 'auto',
      lead: null,
      members: [],
      steps: [],
    };
    const { calls, router, user } = renderTeam({
      'GET /api/teams': { teams: [] },
      'GET /api/teams/templates': {
        templates: [
          {
            name: 'Development team',
            description: 'A lead and an engineer take a task to one change request.',
            lead: 'Development lead',
            members: ['Backend developer'],
            steps: [],
          },
        ],
      },
      'POST /api/teams/from-template': team,
      'GET /api/teams/t4': team,
    });
    await user.click(await screen.findByRole('button', { name: 'New team' }));
    const dialog = screen.getByRole('dialog', { name: 'New team' });
    await user.click(await within(dialog).findByRole('radio', { name: 'Development team' }));
    await user.click(within(dialog).getByRole('button', { name: 'Create team' }));
    expect(calls.find((call) => call.route === 'POST /api/teams/from-template')?.body).toEqual({
      template: 'Development team',
      name: 'Development team',
    });
    expect(router.state.location.pathname).toBe('/teams/t4');
  });

  it("lives at /teams: the old home and the chart's old links still land where they did", async () => {
    const { router } = renderTeam({}, '/?team=team1');
    await screen.findByRole('region', { name: "Payments's work" });
    expect(router.state.location.pathname).toBe('/teams');
    expect(router.state.location.search).toBe('?team=team1');
    expect(
      within(screen.getByRole('navigation', { name: 'Main' }))
        .getByRole('link', { name: /^Teams/ })
        .getAttribute('aria-current'),
    ).toBe('page');
    await router.navigate('/teams?view=list');
    await screen.findByRole('heading', { level: 1, name: 'Teams chart' });
    expect(router.state.location.pathname).toBe('/teams/chart');
    expect(router.state.location.search).toBe('?view=list');
  });

  it('opens only the team the address names, or the team of the agent it names', async () => {
    const { router, user } = renderTeam({}, '/teams?agent=a2');
    const list = within(await screen.findByRole('region', { name: 'Agents' }));
    expect(await list.findByRole('button', { name: 'Checkout QA, 2 waiting on you' })).toBeTruthy();
    expect(list.getByRole('button', { name: 'Fold Payments' })).toBeTruthy();
    expect(list.queryByRole('button', { name: 'Docs writer' })).toBeNull();
    // Folded by hand, a click on the team's name opens it again with its work.
    await user.click(list.getByRole('button', { name: 'Fold Payments' }));
    await user.click(list.getByRole('button', { name: 'Payments, 2 waiting on you' }));
    await vi.waitFor(() => expect(router.state.location.search).toBe('?team=team1'));
    expect(list.getByRole('button', { name: 'Fold Payments' })).toBeTruthy();
    expect(list.getByRole('button', { name: 'Payments backend, lead' })).toBeTruthy();
  });

  it('folds and unfolds a team, and all of them at once', async () => {
    const { user } = renderTeam();
    const list = within(await screen.findByRole('region', { name: 'Agents' }));
    await user.click(await list.findByRole('button', { name: 'Unfold Payments' }));
    expect(list.getByRole('button', { name: 'Checkout QA, 2 waiting on you' })).toBeTruthy();
    await user.click(list.getByRole('button', { name: 'Fold Payments' }));
    expect(list.queryByRole('button', { name: 'Checkout QA, 2 waiting on you' })).toBeNull();
    expect(
      list.getByRole('button', { name: 'Unfold Payments' }).getAttribute('aria-expanded'),
    ).toBe('false');
    await user.click(list.getByRole('button', { name: 'Unfold all' }));
    expect(list.getByRole('button', { name: 'Checkout QA, 2 waiting on you' })).toBeTruthy();
    expect(list.getByRole('button', { name: 'Docs writer' })).toBeTruthy();
    await user.click(list.getByRole('button', { name: 'Fold all' }));
    expect(list.queryByRole('button', { name: 'Docs writer' })).toBeNull();
    expect(list.queryByRole('button', { name: /^Payments backend/ })).toBeNull();
  });

  it('searches the agents by name, role and team, and filters to those that wait', async () => {
    const { user } = renderTeam();
    const list = within(await screen.findByRole('region', { name: 'Agents' }));
    await list.findByRole('button', { name: 'Payments, 2 waiting on you' });
    const search = list.getByRole('searchbox', { name: 'Search agents and teams' });
    // A search opens the folded teams it finds in.
    await user.type(search, 'writer');
    expect(list.queryAllByRole('button', { name: /^(Payments|Checkout)/ })).toHaveLength(0);
    expect(list.getByRole('button', { name: 'Docs writer' })).toBeTruthy();
    await user.clear(search);
    await user.type(search, 'payments');
    // A team's name finds its members.
    expect(list.getByRole('button', { name: 'Checkout QA, 2 waiting on you' })).toBeTruthy();
    expect(list.queryByRole('button', { name: 'Docs writer' })).toBeNull();
    await user.clear(search);

    await user.click(list.getByRole('combobox', { name: 'Show' }));
    await user.click(await screen.findByRole('option', { name: 'Waiting on you (2)' }));
    expect(list.queryByRole('heading', { name: /No team/ })).toBeNull();
    await user.click(list.getByRole('button', { name: 'Unfold Payments' }));
    expect(list.queryByRole('button', { name: 'Payments backend, lead' })).toBeNull();
    expect(list.getByRole('button', { name: 'Checkout QA, 2 waiting on you' })).toBeTruthy();
  });

  it("opens a team's chat (beta) from its work when the chat is on", async () => {
    renderTeam(
      {
        'GET /api/teams': {
          teams: [
            {
              id: 'team1',
              name: 'Payments',
              mode: 'auto',
              chatEnabled: true,
              lead: { id: 'a1', name: 'Payments backend', roleTitle: '', status: 'active' },
              members: [{ id: 'a2', name: 'Checkout QA', roleTitle: '', status: 'active' }],
              steps: [],
            },
          ],
        },
      },
      '/teams?team=team1',
    );
    const feed = within(await screen.findByRole('region', { name: "Payments's work" }));
    expect(feed.getByRole('link', { name: 'Team chat' }).getAttribute('href')).toBe('/chat/team1');
  });

  it("shows a team's work, and whose each task is", async () => {
    const { router, user } = renderTeam();
    const list = within(await screen.findByRole('region', { name: 'Agents' }));
    await user.click(await list.findByRole('button', { name: 'Payments, 2 waiting on you' }));
    await vi.waitFor(() => expect(router.state.location.search).toBe('?team=team1'));
    const feed = within(screen.getByRole('region', { name: "Payments's work" }));
    expect(feed.getByText('Lead Payments backend · 1 member')).toBeTruthy();
    // The tasks of the lead and of the members, each with whose it is.
    for (const title of ['Add a README', 'Release the SDK', 'Check the checkout']) {
      expect(feed.getByText(title, { selector: 'button' })).toBeTruthy();
    }
    expect(feed.getAllByText('Checkout QA').length).toBeGreaterThan(0);
    expect(feed.getByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(feed.getByRole('link', { name: 'Team settings' }).getAttribute('href')).toBe(
      '/teams/team1',
    );
    // Its chat is off: no way there from here.
    expect(feed.queryByRole('link', { name: 'Team chat' })).toBeNull();

    // A member opens that agent's own work.
    await user.click(
      within(feed.getByRole('list', { name: 'Who is in Payments' })).getByRole('button', {
        name: /Checkout QA/,
      }),
    );
    await vi.waitFor(() => expect(router.state.location.search).toBe('?agent=a2'));
    expect(screen.getByRole('region', { name: "Checkout QA's work" })).toBeTruthy();
  });

  it('lists the agents a member leads under it, in its team, not as a team of their own', async () => {
    const { user } = renderTeam({
      'GET /api/teams': {
        teams: [
          {
            id: 'team2',
            name: 'Checkout',
            mode: 'auto',
            lead: { id: 'a2', name: 'Checkout QA', roleTitle: '', status: 'active' },
            members: [{ id: 'a3', name: 'Docs writer', roleTitle: '', status: 'active' }],
            steps: [],
          },
          {
            id: 'team1',
            name: 'Payments',
            mode: 'auto',
            lead: { id: 'a1', name: 'Payments backend', roleTitle: '', status: 'active' },
            members: [{ id: 'a2', name: 'Checkout QA', roleTitle: '', status: 'active' }],
            steps: [],
          },
        ],
      },
    });
    const list = within(await screen.findByRole('region', { name: 'Agents' }));
    await list.findByRole('button', { name: 'Payments, 2 waiting on you' });
    await user.click(list.getByRole('button', { name: 'Unfold all' }));
    expect(list.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual([
      'Payments',
    ]);
    expect(list.getByRole('button', { name: 'Payments, 2 waiting on you' }).textContent).toContain(
      '3',
    );
    const rows = list.getAllByRole('listitem');
    expect(rows.map((row) => within(row).getByRole('button').getAttribute('aria-label'))).toEqual([
      'Payments backend, lead',
      'Checkout QA, 2 waiting on you',
      'Docs writer',
    ]);
    // The lead and its member stand level; the agent the member leads, under it.
    expect(rows[1]?.getAttribute('style')).toBeNull();
    expect(rows[2]?.getAttribute('style')).toContain('padding-left: 1rem');
    expect(list.queryByRole('heading', { name: /No team/ })).toBeNull();
  });

  it("shows a picked agent's work, accepts a result and sends a first task to Tasks", async () => {
    const { calls, router, user } = renderTeam({
      'PATCH /api/tasks/t3': { status: 'done' },
    });
    const list = within(await screen.findByRole('region', { name: 'Agents' }));
    await user.click(await list.findByRole('button', { name: 'Unfold Payments' }));
    await user.click(list.getByRole('button', { name: 'Checkout QA, 2 waiting on you' }));
    await vi.waitFor(() => expect(router.state.location.search).toBe('?agent=a2'));
    const feed = within(screen.getByRole('region', { name: "Checkout QA's work" }));
    await user.click(feed.getByRole('button', { name: 'Accept' }));
    await vi.waitFor(() =>
      expect(calls.filter((call) => call.route === 'PATCH /api/tasks/t3')).toHaveLength(1),
    );

    await user.click(list.getByRole('button', { name: 'Unfold No team' }));
    await user.click(list.getByRole('button', { name: 'Docs writer' }));
    const docs = within(screen.getByRole('region', { name: "Docs writer's work" }));
    expect(docs.getByText(/Docs writer has no tasks yet/)).toBeTruthy();
    // A new task starts on Tasks, for this agent; there is no box for it here.
    expect(docs.getByRole('link', { name: 'Tasks' }).getAttribute('href')).toBe('/tasks?agent=a3');
    expect(docs.queryByRole('textbox')).toBeNull();
  });
});
