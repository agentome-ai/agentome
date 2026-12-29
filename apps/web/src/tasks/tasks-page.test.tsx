import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../app';
import { admin, answer, failure, mockApi } from '../test-api';
import { repositoryProblem } from './tasks-data';

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const agentOf = (id: string, name: string) => ({
  id,
  name,
  roleTitle: 'Backend engineer',
  status: 'active',
  owner: { id: 'u1', name: 'Ann Admin' },
  lastRun: null,
  createdAt: '2026-10-12T09:00:00Z',
});
const agents = [agentOf('a1', 'Payments backend'), agentOf('a2', 'Checkout QA')];
const summary = (
  id: string,
  title: string,
  agent = agents[0],
  latestRun: object | null = null,
) => ({
  id,
  title,
  agent: { id: agent?.id, name: agent?.name },
  status: 'open',
  source: 'manual',
  repository: '~/code/test-repo',
  createdBy: { id: 'u1', name: 'Ann Admin' },
  createdAt: ago(90),
  latestRun,
});
const page = (tasks: object[], nextBefore: string | null = null) => ({ tasks, nextBefore });
/** A project as its page reads it: its agents, its team and its repositories, main first. */
const projectOf = (
  id: string,
  name: string,
  on: typeof agents,
  repositories: string[] = [],
  team: object | null = null,
) => ({
  id,
  name,
  agentCount: on.length,
  connectionCount: 1,
  createdBy: 'u1',
  createdAt: ago(9),
  team,
  intake: 'manual',
  repositories,
  agents: on.map(({ id: agentId, name: agentName, roleTitle, status }) => ({
    id: agentId,
    name: agentName,
    roleTitle,
    status,
  })),
});
const payments = projectOf('p1', 'Payments', agents, [
  'https://github.com/acme/payments',
  'https://github.com/acme/ledger',
]);
const onPayments = (agent: (typeof agents)[number]) => ({
  ...agent,
  projects: [{ id: 'p1', name: 'Payments', hosts: ['github'], repositories: [] }],
});

/** The Tasks page, where the person has two agents, both on the one project Payments. */
function renderTasks(routes: Parameters<typeof mockApi>[0], entry: string | object = '/tasks') {
  const calls = mockApi({
    'GET /api/me': admin,
    'GET /api/agents': { agents },
    'GET /api/teams': { teams: [] },
    'GET /api/projects': { projects: [payments] },
    'GET /api/projects/p1': payments,
    'GET /api/agents/a1': onPayments(agents[0]!),
    'GET /api/agents/a2': onPayments(agents[1]!),
    ...routes,
  });
  const router = createMemoryRouter([{ path: '*', element: <App /> }], {
    initialEntries: [entry],
  });
  render(<RouterProvider router={router} />);
  return { calls, router, user: userEvent.setup() };
}

describe('Tasks', () => {
  const open = (tasks: object[], nextBefore: string | null = null) => ({
    'GET /api/tasks?status=open&limit=100': page(tasks, nextBefore),
  });
  const withStatus = <T extends object>(task: T, status: string) => ({ ...task, status });

  it('groups the tasks by where they stand, what needs the person first, and folds Done', async () => {
    const { user } = renderTasks({
      ...open([
        summary('k1', 'Add a README', agents[0], { id: 'r1', status: 'running', at: ago(4) }),
        summary('k2', 'Fix the flaky test', agents[1], { id: 'r2', status: 'failed', at: ago(9) }),
        summary('k3', 'Write the changelog', agents[1]),
      ]),
      'GET /api/tasks?status=review&limit=100': page([
        withStatus(
          summary('k4', 'Bump the SDK', agents[0], { id: 'r4', status: 'done', at: ago(30) }),
          'review',
        ),
      ]),
      'GET /api/tasks?status=done&limit=50': page([
        withStatus(summary('k5', 'Old work', agents[0]), 'done'),
      ]),
    });
    const groups = await screen.findAllByRole('heading', { level: 2 });
    expect(groups.map((group) => group.textContent)).toEqual([
      'Needs you2',
      'Working1',
      'Queue1',
      'Done1',
    ]);
    const needs = within(screen.getByRole('region', { name: 'Needs you2' }));
    expect(needs.getByText('Review the result')).toBeTruthy();
    expect(needs.getByText('Run failed')).toBeTruthy();
    expect(needs.getByRole('button', { name: 'Accept' })).toBeTruthy();
    expect(needs.getByRole('button', { name: 'Retry' })).toBeTruthy();
    // Done is folded until opened.
    expect(screen.queryByRole('link', { name: 'Old work' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Done1' }));
    expect(screen.getByRole('link', { name: 'Old work' }).getAttribute('href')).toBe('/tasks/k5');
  });

  it('reads an older link to the done list as the Done filter, opened', async () => {
    renderTasks(
      {
        ...open([summary('k1', 'Add a README', agents[0])]),
        'GET /api/tasks?status=done&limit=50': page([
          withStatus(summary('k5', 'Old work', agents[0]), 'done'),
        ]),
      },
      '/tasks?status=done',
    );
    expect(await screen.findByRole('link', { name: 'Old work' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Add a README' })).toBeNull();
  });

  it('searches and filters the list, says how many it shows, and clears them', async () => {
    const { router, user } = renderTasks({
      ...open([
        summary('k1', 'Add a README', agents[0]),
        summary('k2', 'Fix the flaky test', agents[1]),
      ]),
      'GET /api/tasks?status=done&limit=50': page([
        withStatus(summary('k5', 'Read me later', agents[0]), 'done'),
      ]),
    });
    const search = await screen.findByRole('searchbox', { name: 'Search tasks' });
    await user.type(search, 'read');
    // A match in Done is never hidden by the fold, and its words are marked.
    expect(screen.getByText('2 of 3 tasks')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Read me later' })).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Add a README' }).querySelector('mark')?.textContent,
    ).toBe('READ');
    expect(screen.queryByRole('link', { name: 'Fix the flaky test' })).toBeNull();
    expect(router.state.location.search).toBe('?q=read');

    await user.click(screen.getByRole('combobox', { name: 'Status' }));
    await user.click(await screen.findByRole('option', { name: 'Queue' }));
    expect(screen.getByText('1 of 3 tasks')).toBeTruthy();

    await user.clear(search);
    await user.click(screen.getByRole('combobox', { name: 'Agent' }));
    await user.click(await screen.findByRole('option', { name: 'Checkout QA' }));
    expect(screen.getByRole('link', { name: 'Fix the flaky test' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Add a README' })).toBeNull();

    await user.type(search, 'nothing like it');
    expect(screen.getByRole('heading', { name: 'No tasks match' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('Fix the flaky test')).toBeTruthy();
    expect(router.state.location.search).toBe('');
  });

  it("filters by team: its lead's and its members' tasks", async () => {
    const ref = (agent: (typeof agents)[number]) => ({ ...agent, status: 'active' });
    const other = agentOf('a3', 'Docs writer');
    const checkout = { id: 't1', name: 'Checkout', lead: ref(agents[1]!), members: [] };
    const payments = { id: 't2', name: 'Payments', lead: ref(agents[0]!), members: [ref(other)] };
    const { router, user } = renderTasks({
      'GET /api/teams': { teams: [payments, checkout] },
      ...open([
        summary('k1', 'Add a README', agents[0]),
        summary('k2', 'Fix the flaky test', agents[1]),
        summary('k3', 'Write the docs', other),
      ]),
    });
    await screen.findByRole('link', { name: 'Add a README' });
    await user.click(screen.getByRole('combobox', { name: 'Team' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'All teams',
      'Checkout',
      'Payments',
    ]);
    await user.click(screen.getByRole('option', { name: 'Payments' }));
    expect(screen.getByText('2 of 3 tasks')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Write the docs' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Fix the flaky test' })).toBeNull();
    expect(router.state.location.search).toBe('?team=t2');

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(router.state.location.search).toBe('');
  });

  it('keeps a team the list lacks in the filter, and shows none of the tasks', async () => {
    renderTasks(open([summary('k1', 'Add a README', agents[0])]), '/tasks?team=gone');
    expect(await screen.findByRole('combobox', { name: 'Team' })).toHaveProperty(
      'textContent',
      'This team',
    );
    expect(screen.queryByRole('link', { name: 'Add a README' })).toBeNull();
  });

  it('groups by agent on request, and keeps it in the address', async () => {
    const { router, user } = renderTasks(
      open([
        summary('k1', 'Add a README', agents[0]),
        summary('k2', 'Fix the flaky test', agents[1]),
      ]),
    );
    await screen.findByRole('link', { name: 'Add a README' });
    await user.click(screen.getByRole('combobox', { name: 'Group' }));
    await user.click(await screen.findByRole('option', { name: 'Group by agent' }));
    const groups = screen.getAllByRole('heading', { level: 2 }).map((group) => group.textContent);
    expect(groups).toEqual(['Checkout QA1', 'Payments backend1']);
    expect(router.state.location.search).toBe('?group=agent');
  });

  it('accepts a result from its row, and opens a task beside the list with its result first', async () => {
    const review = withStatus(
      summary('k4', 'Bump the SDK', agents[0], { id: 'r4', status: 'done', at: ago(30) }),
      'review',
    );
    const { calls, router, user } = renderTasks({
      'GET /api/tasks?status=review&limit=100': page([review]),
      'PATCH /api/tasks/k4': { ...review, status: 'done' },
      'GET /api/tasks/k4': {
        ...review,
        agent: { ...review.agent, status: 'active' },
        body: 'Move to the new SDK.',
        externalError: null,
        runs: [
          {
            id: 'r4',
            status: 'done',
            startedAt: ago(40),
            endedAt: ago(30),
            errorCode: null,
            seat: null,
            createdAt: ago(41),
            usd: '0.42',
            summary: 'Bumped the SDK to 5.0 and fixed two call sites.',
          },
        ],
        changeRequests: [],
        questions: [],
        comments: [],
        parent: null,
        subtasks: [],
      },
    });
    const row = await screen.findByRole('link', { name: 'Bump the SDK' });
    await user.click(row);
    expect(router.state.location.search).toBe('?task=k4');
    // The focus goes into the panel, and back to the row when it closes.
    expect(document.activeElement).toBe(screen.getByRole('complementary', { name: 'Task' }));
    const panel = within(screen.getByRole('complementary', { name: 'Task' }));
    expect(await panel.findByText('Bumped the SDK to 5.0 and fixed two call sites.')).toBeTruthy();
    const headings = panel.getAllByRole('heading').map((heading) => heading.textContent);
    expect(headings.indexOf('Result')).toBeLessThan(headings.indexOf('Description'));
    expect(panel.getByRole('link', { name: 'Open full page' }).getAttribute('href')).toBe(
      '/tasks/k4',
    );
    await user.click(panel.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('complementary', { name: 'Task' })).toBeNull();
    expect(document.activeElement).toBe(row);

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    await vi.waitFor(() =>
      expect(
        calls.filter((call) => call.route === 'PATCH /api/tasks/k4').map((call) => call.body),
      ).toEqual([{ status: 'done' }]),
    );
  });

  it('says what to do when there are no tasks', async () => {
    renderTasks({});
    expect(await screen.findByRole('heading', { name: 'No tasks yet' })).toBeTruthy();
    expect(
      screen.getByText(
        'Give an agent something to do: create a task, then run it on a connected computer.',
      ),
    ).toBeTruthy();
  });

  it('moves the picked tasks at once, and keeps the one refused picked with its reason', async () => {
    const tasks = [summary('k1', 'Add a README'), summary('k2', 'Fix the flaky test')];
    const { calls, user } = renderTasks({
      ...open(tasks),
      'PATCH /api/tasks/k1': { ...tasks[0], status: 'done' },
      'PATCH /api/tasks/k2': failure(409, 'run_in_progress', 'Its run goes on.'),
    });
    await user.click(await screen.findByRole('checkbox', { name: 'Select Add a README' }));
    // X on a focused row picks it, as the box does.
    screen.getByRole('link', { name: 'Fix the flaky test' }).focus();
    await user.keyboard('x');
    const bar = within(screen.getByRole('toolbar', { name: 'Selected tasks' }));
    expect(bar.getByText('2 selected')).toBeTruthy();
    // The filters give their place to the bar while tasks are picked.
    expect(screen.queryByRole('search')).toBeNull();

    await user.click(bar.getByRole('button', { name: 'Mark as done' }));
    expect(calls.filter((call) => call.route.startsWith('PATCH')).map((call) => call.body)).toEqual(
      [{ status: 'done' }, { status: 'done' }],
    );
    expect(
      await screen.findByText('Not changed: Fix the flaky test: Its run goes on.'),
    ).toBeTruthy();
    expect(screen.getByText('1 selected')).toBeTruthy();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(screen.getByRole('search')).toBeTruthy();
  });

  it('deletes the picked tasks after one question', async () => {
    const tasks = [summary('k1', 'Add a README'), summary('k2', 'Fix the flaky test')];
    const { calls, user } = renderTasks({
      ...open(tasks),
      'DELETE /api/tasks/k1': () => ({ status: 204 }),
      'DELETE /api/tasks/k2': () => ({ status: 204 }),
    });
    await user.click(await screen.findByRole('checkbox', { name: 'Select Add a README' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Fix the flaky test' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Delete 2 tasks?' }));
    await user.click(dialog.getByRole('button', { name: 'Delete 2 tasks' }));
    await vi.waitFor(() =>
      expect(calls.filter((call) => call.route.startsWith('DELETE')).length).toBe(2),
    );
    await vi.waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull());
  });
});

/** Opens New task from the page's button, once the dialog has the person's agents. */
async function openNewTask(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'New task' }));
  const dialog = screen.getByRole('dialog', { name: 'New task' });
  return { dialog, agent: await within(dialog).findByRole('combobox', { name: /^For/ }) };
}

/** The chip that names where the task works: a folder on the computer or a repository. */
const repositoryChip = (dialog: HTMLElement) =>
  within(dialog).getByRole('button', { name: /^Where it works/ });

/** Types a path or URL into the repository's menu and takes it with Enter. */
async function chooseRepository(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  where: string,
) {
  await user.click(repositoryChip(dialog));
  await user.type(screen.getByRole('combobox', { name: 'Folder path or repository URL' }), where);
  await user.keyboard('{Enter}');
}

describe('New task', () => {
  it('opens for the agent whose Run brought the person here, and opens the run it queued', async () => {
    const created = {
      task: { ...summary('k9', 'Add a README'), body: '', runs: [] },
      run: { id: 'r9' },
    };
    const { calls, router, user } = renderTasks(
      {
        'GET /api/tasks?agent=a2&status=open': page([]),
        'POST /api/tasks': answer(201, created),
        'GET /api/runs/r9': failure(404, 'not_found', 'Run not found'),
      },
      { pathname: '/tasks', search: '?agent=a2', state: { newTask: true } },
    );
    const dialog = await screen.findByRole('dialog', { name: 'New task' });
    const title = within(dialog).getByRole('textbox', { name: 'Title' });
    expect(document.activeElement).toBe(title);
    expect(await within(dialog).findByRole('combobox', { name: 'For: Checkout QA' })).toBeTruthy();
    expect(within(dialog).getByText(/No computer is connected yet/)).toBeTruthy();

    await user.type(title, 'Add a README');
    // Enter in the title goes on to the description: a title is one line.
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(
      within(dialog).getByRole('textbox', { name: 'Description' }),
    );
    await user.keyboard('Say **how**.');
    await chooseRepository(user, dialog, '~/code/repo');
    expect(repositoryChip(dialog).getAttribute('aria-label')).toBe('Where it works: ~/code/repo');
    expect(within(dialog).getByRole('combobox', { name: 'Project: Payments' })).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Create and run' }));
    expect(calls.find((call) => call.route === 'POST /api/tasks')?.body).toEqual({
      agentId: 'a2',
      projectId: 'p1',
      title: 'Add a README',
      body: 'Say **how**.',
      repository: '~/code/repo',
      run: true,
    });
    expect(await screen.findByRole('heading', { name: 'Run not found' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/runs/r9');
  });

  it('creates a task without running it when Run now is cleared, and opens the task', async () => {
    const created = { task: { ...summary('k8', 'Later'), body: '', runs: [] }, run: null };
    const { calls, router, user } = renderTasks({
      'GET /api/tasks?status=open&limit=100': page([summary('k1', 'Add a README')]),
      'POST /api/tasks': answer(201, created),
      'GET /api/tasks/k8': failure(404, 'not_found', 'Task not found'),
    });
    const { dialog, agent } = await openNewTask(user);
    expect(agent.getAttribute('aria-label')).toBe('For: Payments backend');
    await user.type(within(dialog).getByRole('textbox', { name: 'Title' }), 'Later');
    await user.click(within(dialog).getByRole('switch', { name: 'Run now' }));
    expect(within(dialog).getByText('The task waits until you run it')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Create task' }));
    expect(calls.find((call) => call.route === 'POST /api/tasks')?.body).toMatchObject({
      agentId: 'a1',
      projectId: 'p1',
      // The project's main repository is none of the task's own: it follows the project.
      repository: null,
      run: false,
    });
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/tasks/k8'));
  });

  it("starts in the project's main repository, offers its others, and keeps what was typed", async () => {
    const checkout = projectOf('p2', 'Checkout', agents, ['https://github.com/acme/checkout']);
    const { user } = renderTasks({
      'GET /api/tasks?status=open&limit=100': page([summary('k1', 'Add a README')]),
      'GET /api/projects': { projects: [payments, checkout] },
      'GET /api/projects/p2': checkout,
    });
    const { dialog } = await openNewTask(user);
    // Two projects: the person picks one, and the task waits for it.
    const project = within(dialog).getByRole('combobox', { name: 'Project: none yet' });
    await user.click(project);
    await user.click(await screen.findByRole('option', { name: 'Payments' }));
    const chip = () => repositoryChip(dialog).getAttribute('aria-label');
    await vi.waitFor(() => expect(chip()).toBe('Where it works: https://github.com/acme/payments'));
    await user.click(repositoryChip(dialog));
    await user.click(await screen.findByRole('option', { name: 'acme/ledger' }));
    expect(chip()).toBe('Where it works: https://github.com/acme/ledger');

    // Another project: the chip follows it while it holds what was offered...
    await user.click(project);
    await user.click(screen.getByRole('option', { name: 'Checkout' }));
    await vi.waitFor(() => expect(chip()).toBe('Where it works: https://github.com/acme/checkout'));
    // ...and keeps what the person typed.
    await chooseRepository(user, dialog, '~/code/mine');
    await user.click(project);
    await user.click(screen.getByRole('option', { name: 'Payments' }));
    await user.click(repositoryChip(dialog));
    await user.clear(screen.getByRole('combobox', { name: 'Folder path or repository URL' }));
    expect(await screen.findByRole('option', { name: 'acme/ledger' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(chip()).toBe('Where it works: ~/code/mine');
  });

  it("offers only the project's agents, and says how to put one on it", async () => {
    const checkout = projectOf('p2', 'Checkout', []);
    const { user } = renderTasks({
      'GET /api/tasks?status=open&limit=100': page([]),
      'GET /api/projects': { projects: [payments, checkout] },
      'GET /api/projects/p2': checkout,
    });
    const { dialog, agent } = await openNewTask(user);
    await user.click(within(dialog).getByRole('combobox', { name: 'Project: none yet' }));
    await user.click(await screen.findByRole('option', { name: 'Checkout' }));
    expect(await within(dialog).findByText(/None of your agents is on Checkout yet/)).toBeTruthy();
    expect(
      within(dialog).getByRole('link', { name: 'Add one on its page' }).getAttribute('href'),
    ).toBe('/projects/p2');
    expect(agent.textContent).toBe('Choose an agent or a team');
  });

  it('sends the person to make a project first when there is none', async () => {
    const { user } = renderTasks({
      'GET /api/tasks?status=open&limit=100': page([]),
      'GET /api/projects': { projects: [] },
    });
    await user.click(await screen.findByRole('button', { name: 'New task' }));
    const dialog = screen.getByRole('dialog', { name: 'New task' });
    expect(await within(dialog).findByRole('link', { name: 'Create a project' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Create and run' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  it("gives a team's task to its lead, and files a task in a project with its team", async () => {
    const delivery = {
      id: 't1',
      name: 'Delivery',
      mode: 'auto',
      lead: { id: 'a2', name: 'Checkout QA' },
      members: [],
      steps: [],
    };
    const teamed = projectOf('p1', 'Payments', agents, payments.repositories, {
      id: 't1',
      name: 'Delivery',
      lead: { id: 'a2', name: 'Checkout QA' },
    });
    const created = { task: { ...summary('k7', 'Ship refunds'), body: '', runs: [] }, run: null };
    const { calls, user } = renderTasks({
      'GET /api/tasks?status=open&limit=100': page([]),
      'GET /api/teams': { teams: [delivery] },
      'GET /api/projects': { projects: [teamed] },
      'GET /api/projects/p1': teamed,
      'GET /api/tasks/folders': { folders: ['~/code/payments'] },
      'POST /api/tasks': answer(201, created),
    });
    const { dialog } = await openNewTask(user);
    // The only project is chosen, and it picks its team; its task starts in its main repository...
    expect(await within(dialog).findByRole('combobox', { name: 'Project: Payments' })).toBeTruthy();
    expect(await within(dialog).findByRole('combobox', { name: 'For: Delivery' })).toBeTruthy();
    const chip = () => repositoryChip(dialog).getAttribute('aria-label');
    await vi.waitFor(() => expect(chip()).toBe('Where it works: https://github.com/acme/payments'));
    // ...or in a folder of the person's, in its place: there is no "none" for a project's task.
    await user.click(repositoryChip(dialog));
    expect(await screen.findByRole('option', { name: /acme\/payments.*Main/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /No repository/ })).toBeNull();
    await user.click(await screen.findByRole('option', { name: '~/code/payments' }));
    expect(chip()).toBe('Where it works: ~/code/payments');
    expect(within(dialog).getByRole('combobox', { name: 'For: Delivery' })).toBeTruthy();
    await user.type(within(dialog).getByRole('textbox', { name: 'Title' }), 'Ship refunds');
    await user.click(within(dialog).getByRole('switch', { name: 'Run now' }));
    await user.click(within(dialog).getByRole('button', { name: 'Create task' }));
    expect(calls.find((call) => call.route === 'POST /api/tasks')?.body).toMatchObject({
      agentId: 'a2',
      projectId: 'p1',
      repository: '~/code/payments',
      run: false,
    });
  });

  it('asks for a title and a repository the computer can use before it sends anything', async () => {
    const { calls, user } = renderTasks({
      'GET /api/tasks?status=open&limit=100': page([]),
      'POST /api/tasks': failure(409, 'agent_archived', 'This agent is archived.'),
    });
    const { dialog, agent } = await openNewTask(user);
    // The repository's menu takes no path the computer can't use, and says why.
    await chooseRepository(user, dialog, 'code/repo');
    expect(screen.getByText(/Use a URL that starts with https:\/\//)).toBeTruthy();
    expect(
      screen.getByRole('option', { name: /Use code\/repo/ }).getAttribute('aria-disabled'),
    ).toBe('true');
    await user.keyboard('{Escape}');
    expect(repositoryChip(dialog).getAttribute('aria-label')).toBe(
      'Where it works: https://github.com/acme/payments',
    );

    await user.click(within(dialog).getByRole('button', { name: 'Create and run' }));
    expect(within(dialog).getByText('Enter a title for the task.')).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('textbox', { name: 'Title' }));
    expect(calls.map((call) => call.route)).not.toContain('POST /api/tasks');

    // What only the server knows shows where it belongs.
    await user.type(within(dialog).getByRole('textbox', { name: 'Title' }), 'Wake up');
    await user.click(within(dialog).getByRole('button', { name: 'Create and run' }));
    expect(await within(dialog).findByText('This agent is archived.')).toBeTruthy();
    expect(document.activeElement).toBe(agent);
  });

  it('chooses no agent rather than another one when the one it opened for is gone', async () => {
    const { calls, user } = renderTasks(
      { 'GET /api/tasks?agent=a9': page([]) },
      { pathname: '/tasks', search: '?agent=a9', state: { newTask: true } },
    );
    const dialog = await screen.findByRole('dialog', { name: 'New task' });
    const agent = await within(dialog).findByRole('combobox', { name: /^For/ });
    expect(agent.textContent).toBe('Choose an agent or a team');
    await user.type(within(dialog).getByRole('textbox', { name: 'Title' }), 'Orphan');
    await user.click(within(dialog).getByRole('button', { name: 'Create and run' }));
    expect(
      within(dialog).getByText('Choose the agent or the team that does the task.'),
    ).toBeTruthy();
    expect(calls.map((call) => call.route)).not.toContain('POST /api/tasks');
  });

  it('says when the agents could not be loaded, and tries again', async () => {
    let fail = true;
    const { user } = renderTasks({
      'GET /api/tasks?status=open&limit=100': page([]),
      'GET /api/agents': () =>
        fail
          ? { status: 500, json: { error: { code: 'internal', message: 'Internal error' } } }
          : { json: { agents } },
    });
    await user.click(await screen.findByRole('button', { name: 'New task' }));
    const dialog = screen.getByRole('dialog', { name: 'New task' });
    expect(await within(dialog).findByText("Couldn't load your agents")).toBeTruthy();
    fail = false;
    await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog).findByRole('combobox', { name: /^For/ })).toBeTruthy();
  });

  it('sends the person to make an agent first when they have none', async () => {
    const { user } = renderTasks({
      'GET /api/agents': { agents: [] },
      'GET /api/tasks?status=open&limit=100': page([]),
    });
    await user.click(await screen.findByRole('button', { name: 'New task' }));
    const dialog = screen.getByRole('dialog', { name: 'New task' });
    expect(await within(dialog).findByRole('link', { name: 'Create an agent' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Create and run' })).toHaveProperty(
      'disabled',
      true,
    );
  });
});

describe('the repository rule', () => {
  it('takes a URL without credentials or an absolute path, as the server does', () => {
    for (const ok of ['https://github.com/acme/repo.git', '/srv/repo', '~/code/repo']) {
      expect(repositoryProblem(ok), ok).toBeUndefined();
    }
    for (const wrong of [
      'code/repo',
      '//host.example/share/repo',
      'git@github.com:acme/repo.git',
      'ssh://host/repo',
      'https://',
      'Https://github.com/acme/repo.git',
    ]) {
      expect(repositoryProblem(wrong), wrong).toMatch(/absolute path/);
    }
    for (const secret of [
      'https://ann:secret@github.com/acme/repo.git',
      'https://ann\\:secret@github.com/acme/repo.git',
    ]) {
      expect(repositoryProblem(secret), secret).toMatch(/without credentials/);
    }
  });
});
