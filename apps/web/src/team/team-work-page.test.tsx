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

function renderTeam(routes: Parameters<typeof mockApi>[0] = {}, at = '/') {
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
  it('lists the agents by team, says who waits on the person, and opens the one that does', async () => {
    renderTeam();
    const list = within(await screen.findByRole('region', { name: 'Agents' }));
    // Checkout QA waits on a step to approve and a result to review: two.
    expect(await list.findByRole('button', { name: 'Checkout QA, 2 waiting on you' })).toBeTruthy();
    expect(list.getAllByRole('heading').map((heading) => heading.textContent)).toEqual([
      'Payments',
      'No team',
    ]);
    // The one at work says what it works on.
    expect(list.getByText('Add a README')).toBeTruthy();
    // With nothing picked, the feed is the first agent that waits on the person.
    const feed = within(screen.getByRole('region', { name: "Checkout QA's work" }));
    expect(feed.getByText('Release the SDK', { selector: 'button' })).toBeTruthy();
    expect(feed.getByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(feed.getByRole('button', { name: 'Accept' })).toBeTruthy();
  });

  it('searches the agents by name, role and team, and filters to those that wait', async () => {
    const { user } = renderTeam();
    const list = within(await screen.findByRole('region', { name: 'Agents' }));
    await list.findByRole('button', { name: 'Checkout QA, 2 waiting on you' });
    await user.type(list.getByRole('searchbox', { name: 'Search agents' }), 'writer');
    expect(list.getAllByRole('button', { name: /^(Payments|Checkout|Docs)/ })).toHaveLength(1);
    expect(list.getByRole('button', { name: 'Docs writer' })).toBeTruthy();
    await user.clear(list.getByRole('searchbox', { name: 'Search agents' }));
    await user.type(list.getByRole('searchbox', { name: 'Search agents' }), 'payments');
    // A team's name finds its members.
    expect(list.getByRole('button', { name: 'Checkout QA, 2 waiting on you' })).toBeTruthy();
    await user.clear(list.getByRole('searchbox', { name: 'Search agents' }));

    await user.click(list.getByRole('combobox', { name: 'Show' }));
    await user.click(await screen.findByRole('option', { name: 'Waiting on you (2)' }));
    expect(list.queryByRole('button', { name: 'Docs writer' })).toBeNull();
    expect(list.getByRole('button', { name: 'Checkout QA, 2 waiting on you' })).toBeTruthy();
  });

  it("shows a picked agent's work, accepts a result and gives it a task as a message", async () => {
    const { calls, router, user } = renderTeam({
      'PATCH /api/tasks/t3': { status: 'done' },
    });
    const list = within(await screen.findByRole('region', { name: 'Agents' }));
    await user.click(await list.findByRole('button', { name: 'Checkout QA, 2 waiting on you' }));
    await vi.waitFor(() => expect(router.state.location.search).toBe('?agent=a2'));
    const feed = within(screen.getByRole('region', { name: "Checkout QA's work" }));
    await user.click(feed.getByRole('button', { name: 'Accept' }));
    await vi.waitFor(() =>
      expect(calls.filter((call) => call.route === 'PATCH /api/tasks/t3')).toHaveLength(1),
    );

    await user.click(list.getByRole('button', { name: 'Docs writer' }));
    const docs = within(screen.getByRole('region', { name: "Docs writer's work" }));
    expect(docs.getByText('Docs writer has no tasks yet. Give it one below.')).toBeTruthy();
    await user.type(
      docs.getByRole('textbox', { name: 'Give Docs writer a task' }),
      'Write the FAQ',
    );
    await user.keyboard('{Enter}');
    const dialog = within(await screen.findByRole('dialog', { name: 'New task' }));
    expect((dialog.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe(
      'Write the FAQ',
    );
  });
});
