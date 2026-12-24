import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../app';
import { admin, failure, mockApi } from '../test-api';
import type { TeamSummary } from './teams-data';

// Teams: the list, New team, and a team's page with its members, order and copy.

const owner = { id: 'u1', name: 'Ann Admin' };
const summary = (id: string, name: string, ownerOf = owner) => ({
  id,
  name,
  roleTitle: '',
  status: 'active' as const,
  owner: ownerOf,
  lastRun: null,
  createdAt: '2026-10-12T09:00:00Z',
});
const lead = summary('7f3a9c21-0000-4000-8000-000000000001', 'Payments backend');
const qa = summary('7f3a9c21-0000-4000-8000-0000000000a1', 'QA');
const front = summary('7f3a9c21-0000-4000-8000-0000000000a2', 'Frontend');
const stranger = summary('7f3a9c21-0000-4000-8000-0000000000a3', 'Theirs', {
  id: 'u2',
  name: 'Bo',
});
const ref = ({ id, name, roleTitle, status }: typeof lead) => ({ id, name, roleTitle, status });
const empty: TeamSummary = {
  id: 't1',
  name: 'Payments',
  mode: 'auto',
  lead: ref(lead),
  owner: { id: 'u1', name: 'Ann Admin' },
  members: [],
  steps: [],
  chatEnabled: false,
};
const devTeam = {
  name: 'Development team',
  description: 'A lead and four engineers take a task to one change request.',
  lead: 'Development lead',
  members: ['Backend developer', 'Frontend developer', 'Code reviewer', 'QA engineer'],
  steps: [],
};
// The lead as its editor has it: the owner and the team_step policy matter here.
const leadAgent = { ...lead, tools: [], skills: [], mcpServers: [], projects: [] };

function renderAt(path: string, routes: Parameters<typeof mockApi>[0]) {
  const calls = mockApi({
    'GET /api/me': admin,
    'GET /api/agents': { agents: [lead, qa, front, stranger] },
    [`GET /api/agents/${lead.id}`]: leadAgent,
    'GET /api/teams/templates': { templates: [devTeam] },
    ...routes,
  });
  const router = createMemoryRouter([{ path: '*', element: <App /> }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return { calls, router, user: userEvent.setup() };
}

// The server's answer to a change: the team as saved, its members by name.
const saved = (body: unknown) => {
  const changes = body as { mode?: TeamSummary['mode']; members?: string[]; steps?: unknown[] };
  const all = [qa, front];
  return {
    json: {
      ...empty,
      ...changes,
      members: (changes.members ?? []).map((id) => ref(all.find((a) => a.id === id) ?? qa)),
    },
  };
};

describe('a team', () => {
  it('gets members, switches to manual steps and names when each is done', async () => {
    let current: unknown = { members: [] };
    const { calls, user } = renderAt('/teams/t1', {
      'GET /api/teams/t1': empty,
      'PATCH /api/teams/t1': (body) => {
        current = body;
        return saved(current);
      },
    });
    const section = await screen.findByRole('region', { name: 'Members' });
    expect(within(section).getByText(/No members yet/)).toBeTruthy();
    const add = async (name: string) => {
      await user.click(within(section).getByRole('combobox'));
      // Only the lead owner's other active agents, never the lead or another person's.
      expect(screen.queryByRole('option', { name: /Theirs|Payments backend/ })).toBeNull();
      await user.click(await screen.findByRole('option', { name }));
    };
    await add('QA');
    await add('Frontend');
    const body = () => calls.findLast((call) => call.route === 'PATCH /api/teams/t1')?.body;
    expect(body()).toEqual({ mode: 'auto', members: [qa.id, front.id], steps: [] });

    // Who sets the order is a chip with its menu, as in Linear.
    await user.click(screen.getByRole('button', { name: 'Who sets the order: The lead decides' }));
    await user.click(screen.getByRole('menuitemradio', { name: /Steps you set/ }));
    expect(body()).toEqual({
      mode: 'manual',
      members: [qa.id, front.id],
      steps: [
        { agents: [qa.id], note: '' },
        { agents: [front.id], note: '' },
      ],
    });
    const steps = within(screen.getByRole('region', { name: 'Steps' }));
    const first = steps.getByRole('group', { name: 'Agents of step 1' });
    await user.click(within(first).getByRole('button', { name: 'Frontend' }));
    await user.click(steps.getByRole('button', { name: 'Actions for step 2' }));
    await user.click(screen.getByRole('menuitem', { name: 'Remove step' }));
    expect(body()).toMatchObject({ steps: [{ agents: [qa.id, front.id], note: '' }] });

    // When a step is done is said in place.
    await user.click(steps.getByText('Say what done looks like'));
    await user.type(
      steps.getByRole('textbox', { name: 'Done when, step 1' }),
      'Both screens are tested',
    );
    await user.keyboard('{Enter}');
    expect(body()).toMatchObject({ steps: [{ note: 'Both screens are tested' }] });

    await user.click(within(section).getByRole('button', { name: 'Actions for QA' }));
    await user.click(screen.getByRole('menuitem', { name: 'Remove from team' }));
    expect(body()).toEqual({
      mode: 'manual',
      members: [front.id],
      steps: [{ agents: [front.id], note: 'Both screens are tested' }],
    });
  });

  it('puts its members in another order, from a menu or by dragging', async () => {
    const { calls, user } = renderAt('/teams/t1', {
      'GET /api/teams/t1': { ...empty, members: [ref(qa), ref(front)] },
      'PATCH /api/teams/t1': saved,
    });
    const section = await screen.findByRole('region', { name: 'Members' });
    const body = () => calls.findLast((call) => call.route === 'PATCH /api/teams/t1')?.body;
    await user.click(within(section).getByRole('button', { name: 'Actions for QA' }));
    // The first can't go up.
    expect(screen.getByRole('menuitem', { name: 'Move up' }).getAttribute('aria-disabled')).toBe(
      'true',
    );
    await user.click(screen.getByRole('menuitem', { name: 'Move down' }));
    expect(body()).toEqual({ mode: 'auto', members: [front.id, qa.id], steps: [] });
    await waitFor(() =>
      expect(
        within(section)
          .getAllByRole('link')
          .map((link) => link.textContent),
      ).toEqual(['Frontend', 'QA']),
    );

    const row = (name: string) =>
      within(section).getByRole('link', { name }).closest('li') as HTMLElement;
    fireEvent.dragStart(row('QA'), { dataTransfer: { setData: () => {}, effectAllowed: '' } });
    fireEvent.dragOver(row('Frontend'));
    fireEvent.drop(row('Frontend'));
    await waitFor(() =>
      expect(body()).toEqual({ mode: 'auto', members: [qa.id, front.id], steps: [] }),
    );
  });

  it('says why a change could not be saved', async () => {
    const { user } = renderAt('/teams/t1', {
      'GET /api/teams/t1': empty,
      'PATCH /api/teams/t1': failure(400, 'validation_failed', 'QA is archived'),
    });
    const section = await screen.findByRole('region', { name: 'Members' });
    await user.click(within(section).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'QA' }));
    expect(await screen.findByText('QA is archived')).toBeTruthy();
  });

  it('is exported as a file', async () => {
    const { calls, user } = renderAt('/teams/t1', {
      'GET /api/teams/t1': empty,
      'GET /api/teams/t1/export': { format: 'agentome/team@1' },
    });
    // jsdom saves no files: the test sees the link the browser would follow.
    Object.assign(URL, { createObjectURL: () => 'blob:team', revokeObjectURL: () => {} });
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await user.click(await screen.findByRole('button', { name: 'Export' }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect((save.mock.contexts[0] as HTMLAnchorElement).href).toBe('blob:team');
    expect(calls.map((call) => call.route)).toContain('GET /api/teams/t1/export');
    save.mockRestore();
  });

  it('is copied whole and opens the copy', async () => {
    const { router, user } = renderAt('/teams/t1', {
      'GET /api/teams/t1': empty,
      'POST /api/teams/t1/duplicate': { ...empty, id: 't2', name: 'Payments (copy)' },
      'GET /api/teams/t2': { ...empty, id: 't2', name: 'Payments (copy)' },
    });
    await user.click(await screen.findByRole('button', { name: 'Duplicate' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Payments (copy)' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/teams/t2');
  });
});

describe('Teams', () => {
  it('imports a team from a file, saying what its agents may do without asking', async () => {
    const agentOf = (name: string, tools: { name: string; policy: string }[] = []) => ({
      name,
      roleTitle: '',
      instructions: '',
      engine: 'claude-code',
      modelPref: null,
      budget: null,
      template: null,
      skills: [{ content: `---\nname: ${name.toLowerCase()}-notes\ndescription: Notes.\n---\n` }],
      tools,
      mcpServers: [],
    });
    const file = {
      format: 'agentome/team@1',
      team: {
        name: 'Release',
        mode: 'manual',
        chatEnabled: false,
        steps: [{ agents: [1], note: '' }],
      },
      agents: [
        agentOf('Lead', [
          { name: 'team_step', policy: 'allow' },
          { name: 'agent_propose_instructions', policy: 'allow' },
        ]),
        agentOf('Writer'),
      ],
    };
    const { calls, router, user } = renderAt('/teams/chart?view=list', {
      'GET /api/teams': { teams: [empty] },
      'POST /api/teams/import': () => ({
        status: 201,
        json: { team: { ...empty, id: 't4', name: 'Release' }, missingServers: [] },
      }),
      'GET /api/teams/t4': { ...empty, id: 't4', name: 'Release' },
    });
    await user.click(await screen.findByRole('button', { name: 'Import' }));
    const dialog = screen.getByRole('dialog', { name: 'Import a team' });
    const input = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
    const json = { type: 'application/json' };
    await user.upload(input, new File(['{}'], 'other.json', json));
    expect(within(dialog).getByRole('alert').textContent).toMatch(/other.json isn't a team file/);

    await user.upload(input, new File([JSON.stringify(file)], 'release.team.json', json));
    expect(within(dialog).getByText('lead-notes, writer-notes')).toBeTruthy();
    // New instructions are asked about whatever the file allows, so only team_step is listed.
    expect(
      within(within(dialog).getByLabelText('Tools allowed in the file'))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Lead: team_step']);
    await user.click(within(dialog).getByRole('button', { name: 'Import team' }));
    expect(calls.find((call) => call.route === 'POST /api/teams/import')?.body).toEqual(file);
    expect(await screen.findByRole('heading', { level: 1, name: 'Release' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/teams/t4');
  });

  it('lists the teams, and New team makes one with its lead and opens it', async () => {
    const { calls, router, user } = renderAt('/teams/chart?view=list', {
      'GET /api/teams': { teams: [{ ...empty, members: [ref(qa)] }] },
      'POST /api/teams': { ...empty, id: 't3', name: 'Checkout' },
      'GET /api/teams/t3': { ...empty, id: 't3', name: 'Checkout' },
    });
    const row = (await screen.findByRole('link', { name: 'Payments' })).closest('tr');
    expect(row?.textContent).toBe('PaymentsPayments backendQAThe lead decides');

    await user.click(screen.getByRole('button', { name: 'New team' }));
    const dialog = screen.getByRole('dialog', { name: 'New team' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Checkout');
    await user.click(within(dialog).getByRole('combobox', { name: 'Lead' }));
    await user.click(await screen.findByRole('option', { name: 'Payments backend' }));
    await user.click(within(dialog).getByRole('button', { name: 'Create team' }));
    expect(calls.find((call) => call.route === 'POST /api/teams')?.body).toEqual({
      name: 'Checkout',
      leadId: lead.id,
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Checkout' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/teams/t3');
  });

  it('makes a team from a template, its agents with it', async () => {
    const { calls, router, user } = renderAt('/teams/chart?view=list', {
      'GET /api/teams': { teams: [] },
      'POST /api/teams/from-template': { ...empty, id: 't4', name: 'Development team' },
      'GET /api/teams/t4': { ...empty, id: 't4', name: 'Development team' },
    });
    await user.click(await screen.findByRole('button', { name: 'New team' }));
    const dialog = screen.getByRole('dialog', { name: 'New team' });
    // The person has agents, so their own come first; the template says what it creates.
    const own = await within(dialog).findByRole('radio', { name: 'Your agents' });
    expect(own.getAttribute('aria-checked')).toBe('true');
    const template = within(dialog).getByRole('radio', { name: 'Development team' });
    expect(template.getAttribute('aria-describedby')).toBeTruthy();
    expect(dialog.textContent).toContain(
      'Creates 5 agents: Development lead, Backend developer, Frontend developer, Code reviewer, QA engineer.',
    );

    await user.click(template);
    expect(within(dialog).queryByRole('combobox', { name: 'Lead' })).toBeNull();
    const name = within(dialog).getByRole('textbox', { name: 'Name' });
    expect((name as HTMLInputElement).value).toBe('Development team');
    await user.click(within(dialog).getByRole('button', { name: 'Create team' }));
    expect(calls.find((call) => call.route === 'POST /api/teams/from-template')?.body).toEqual({
      template: 'Development team',
      name: 'Development team',
    });
    expect(router.state.location.pathname).toBe('/teams/t4');
  });

  it('says why a template could not be made: Free holds five agents', async () => {
    const { user } = renderAt('/teams/chart?view=list', {
      'GET /api/teams': { teams: [] },
      'POST /api/teams/from-template': failure(
        402,
        'license_required',
        'Free holds five active agents. Archive one or add a license key.',
      ),
    });
    await user.click(await screen.findByRole('button', { name: 'New team' }));
    const dialog = screen.getByRole('dialog', { name: 'New team' });
    await user.click(await within(dialog).findByRole('radio', { name: 'Development team' }));
    await user.click(within(dialog).getByRole('button', { name: 'Create team' }));
    expect(await within(dialog).findByText(/Free holds five active agents/)).toBeTruthy();
  });

  it('lists the top teams only: a team whose lead is in another team is part of it', async () => {
    const company = { ...empty, id: 't0', name: 'Company', lead: ref(front), members: [ref(lead)] };
    renderAt('/teams/chart?view=list', {
      'GET /api/teams': { teams: [{ ...empty, members: [ref(qa)] }, company] },
    });
    const row = (await screen.findByRole('link', { name: 'Company' })).closest('tr') as HTMLElement;
    expect(within(row).getByText('Payments backend, QA')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Payments/ })).toBeNull();
  });
});

// The chart: Frontend leads Company with Payments backend in it, who leads Payments with QA.
describe('the chart of the teams', () => {
  const payments = { ...empty, members: [ref(qa)] };
  const company = { ...empty, id: 't0', name: 'Company', lead: ref(front), members: [ref(lead)] };
  const chart = (routes: Parameters<typeof mockApi>[0] = {}) =>
    renderAt('/teams/chart', { 'GET /api/teams': { teams: [payments, company] }, ...routes });

  // Each team opens from its lead's arrow: the chart comes folded.
  const unfold = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: "Frontend's team" }));
    await user.click(screen.getByRole('button', { name: "Payments backend's team" }));
  };

  it('comes folded, and reads from the top lead down as each lead opens', async () => {
    chart();
    const user = userEvent.setup();
    const tree = await screen.findByRole('list', { name: 'Chart of the teams' });
    const names = () =>
      within(tree)
        .getAllByRole('link')
        .map((link) => link.textContent);
    expect(names()).toEqual(['Frontend', 'Company, 1']);
    expect(screen.getByText('Every agent of yours is on the chart.')).toBeTruthy();
    await unfold(user);
    // Only the top team is named: the agents Payments backend leads are its people, under it.
    expect(names()).toEqual(['Frontend', 'Company', 'Payments backend', 'QA']);
    await user.click(screen.getByRole('button', { name: "Payments backend's team" }));
    expect(within(tree).queryByRole('link', { name: 'QA' })).toBeNull();
    expect(within(tree).getByText('1')).toBeTruthy();
  });

  it('puts an agent under one with no team, which makes its team', async () => {
    const { calls, user } = chart({ 'POST /api/teams': { ...empty, id: 't9' } });
    await unfold(user);
    await user.click(await screen.findByRole('combobox', { name: 'Put an agent under QA' }));
    await user.click(await screen.findByRole('option', { name: 'Frontend' }));
    await screen.findAllByRole('link', { name: 'QA' });
    expect(calls.find((call) => call.route === 'POST /api/teams')?.body).toEqual({
      name: 'QA team',
      leadId: qa.id,
      members: [front.id],
    });
  });

  it('moves an agent dragged onto another, out of the team it was in', async () => {
    const { calls, user } = chart({
      'PATCH /api/teams/t0': saved({}),
      'PATCH /api/teams/t1': saved({}),
    });
    await unfold(user);
    const tree = await screen.findByRole('list', { name: 'Chart of the teams' });
    const row = (name: string) =>
      within(tree).getByRole('link', { name }).closest('[draggable]') as HTMLElement;
    fireEvent.dragStart(row('QA'), { dataTransfer: { setData: () => {}, effectAllowed: '' } });
    fireEvent.dragOver(row('Frontend'));
    fireEvent.drop(row('Frontend'));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.route.startsWith('PATCH')).map((call) => call.body),
      ).toEqual([
        { members: [lead.id, qa.id], steps: [] },
        { members: [], steps: [] },
      ]),
    );
  });

  it('gives an agent moved into a manual team a step of its own', async () => {
    const manual = {
      ...company,
      mode: 'manual' as const,
      steps: [{ agents: [lead.id], note: 'Build' }],
    };
    const { calls, user } = renderAt('/teams/chart', {
      'GET /api/teams': { teams: [payments, manual] },
      'PATCH /api/teams/t0': saved({}),
      'PATCH /api/teams/t1': saved({}),
    });
    await unfold(user);
    const tree = await screen.findByRole('list', { name: 'Chart of the teams' });
    const row = (name: string) =>
      within(tree).getByRole('link', { name }).closest('[draggable]') as HTMLElement;
    fireEvent.dragStart(row('QA'), { dataTransfer: { setData: () => {}, effectAllowed: '' } });
    fireEvent.dragOver(row('Frontend'));
    fireEvent.drop(row('Frontend'));
    await waitFor(() =>
      expect(calls.find((call) => call.route === 'PATCH /api/teams/t0')?.body).toEqual({
        members: [lead.id, qa.id],
        steps: [
          { agents: [lead.id], note: 'Build' },
          { agents: [qa.id], note: '' },
        ],
      }),
    );
  });

  it('removes an agent from its team from its menu', async () => {
    const { calls, user } = chart({ 'PATCH /api/teams/t1': saved({}) });
    await unfold(user);
    await user.click(await screen.findByRole('button', { name: 'Actions for QA' }));
    await user.click(
      screen.getByRole('menuitem', { name: 'Take out from under Payments backend' }),
    );
    await waitFor(() =>
      expect(calls.find((call) => call.route === 'PATCH /api/teams/t1')?.body).toEqual({
        members: [],
        steps: [],
      }),
    );
  });
});
