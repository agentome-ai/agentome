import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from '../app';
import { admin, failure, mockApi } from '../test-api';
import type { ChatMessage, ChatView } from './chat-data';

// Team chat (beta): the channels in the sidebar, one conversation of people, the lead and the
// members, @ to write to one agent, who is typing, and the dock on the other pages.

const agent = (id: string, name: string) => ({
  id,
  name,
  roleTitle: '',
  status: 'active' as const,
});
const lead = agent('a1', 'Payments lead');
const backend = agent('a2', 'Backend dev');
const team = (chatEnabled: boolean) => ({
  id: 't1',
  name: 'Payments',
  mode: 'auto',
  lead,
  members: [backend],
  steps: [],
  chatEnabled,
});
const docs = { ...team(true), id: 't2', name: 'Docs' };
const cast = {
  owner: { id: admin.id, name: admin.name },
  id: 't1',
  name: 'Payments',
  lead: { id: lead.id, key: 'lead', name: lead.name },
  members: [{ id: backend.id, key: 'backend-dev', name: backend.name }],
};

const ann = { kind: 'person' as const, id: admin.id, name: admin.name };
const leadAuthor = { kind: 'agent' as const, id: lead.id, name: lead.name };
const backendAuthor = { kind: 'agent' as const, id: backend.id, name: backend.name };
const task = { id: 'k1', title: 'Refund webhooks retry', status: 'open' };

const message = (
  id: string,
  minute: number,
  author: ChatMessage['author'],
  body: string,
  more: Partial<ChatMessage> = {},
): ChatMessage => ({
  id,
  kind: 'chat',
  author,
  to: null,
  body,
  createdAt: `2026-12-13T09:${String(minute).padStart(2, '0')}:00Z`,
  task: null,
  delivery: author.kind === 'person' ? 'delivered' : null,
  forLead: false,
  ...more,
});

const conversation: ChatMessage[] = [
  message('m1', 0, ann, 'Hi, how is it going?'),
  message('m2', 1, leadAuthor, 'All quiet. What do you need?'),
  message('m3', 20, ann, 'Retry failed webhook deliveries with backoff.'),
  message('m4', 21, leadAuthor, `Started a task: ${task.title}`, { task }),
  message('m5', 22, leadAuthor, 'Is 8 attempts enough?', {
    kind: 'comment',
    task,
    to: { id: backend.id, name: backend.name },
  }),
  message('m6', 23, backendAuthor, 'Eight is fine, over a day.', {
    kind: 'comment',
    task,
    to: { id: lead.id, name: lead.name },
  }),
];

/** A time as the chat shows it, in the zone the tests run in. */
const clockOf = (iso: string) => {
  const date = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

const chat = (
  messages: ChatMessage[],
  more: Partial<
    Pick<ChatView, 'typing' | 'nextBefore' | 'failed' | 'stoppable' | 'spentThisMonth'>
  > = {},
): ChatView => ({
  team: cast,
  messages,
  nextBefore: null,
  typing: [],
  failed: [],
  stoppable: [],
  spentThisMonth: 0,
  ...more,
});

function renderAt(path: string, routes: Parameters<typeof mockApi>[0]) {
  const calls = mockApi({ 'GET /api/me': admin, ...routes });
  const router = createMemoryRouter([{ path: '*', element: <App /> }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return { calls, router, user: userEvent.setup() };
}

const posts = (calls: ReturnType<typeof mockApi>) =>
  calls.filter((call) => call.route === 'POST /api/teams/t1/chat');

/** The server's answer to a post: the message as it keeps it, waiting for the lead. */
const kept = (body: unknown) => {
  const sent = body as { body: string; to?: string };
  const to = sent.to === backend.id ? { id: backend.id, name: backend.name } : null;
  return {
    status: 201,
    json: { message: message('new', 30, ann, sent.body, { to, delivery: 'waiting' }) },
  };
};

describe('team chat', () => {
  it('opens the first team with its chat on, and lists the chats in the sidebar there only', async () => {
    const { router } = renderAt('/chat', {
      'GET /api/teams': { teams: [team(false), docs] },
      'GET /api/teams/t2/chat': { ...chat([]), team: { ...cast, id: 't2', name: 'Docs' } },
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/chat/t2'));
    expect(await screen.findByText(/Nothing written to Docs yet/)).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    // Only the teams whose chat is on are channels.
    expect(within(nav).getByRole('link', { name: 'Docs' })).toBeTruthy();
    expect(within(nav).queryByRole('link', { name: 'Payments' })).toBeNull();
    await router.navigate('/tasks');
    await waitFor(() => expect(within(nav).queryByText('Team chats')).toBeNull());
  });

  it('says how to turn the chat on when no team has it', async () => {
    renderAt('/chat', { 'GET /api/teams': { teams: [team(false)] } });
    expect(await screen.findByRole('heading', { name: 'No team chat yet' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Teams' }).getAttribute('href')).toBe('/teams');
  });

  it('shows one conversation: who wrote, to whom, and the task it is about, with no runs', async () => {
    renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true)] },
      'GET /api/teams/t1/chat': chat(conversation),
    });
    const log = within(await screen.findByRole('log', { name: 'Messages in Payments' }));
    expect(screen.getByRole('link', { name: 'Team' }).getAttribute('href')).toBe('/teams?team=t1');
    // Each message under its author, the agents named as agents in words, not by the tile only.
    const answer = await log.findByRole('article', {
      name: `Payments lead, ${clockOf(conversation[1]!.createdAt)}`,
    });
    expect(within(answer).getByText('Lead')).toBeTruthy();
    expect(within(answer).getByText('All quiet. What do you need?')).toBeTruthy();
    const asked = log.getByRole('article', { name: new RegExp(`^Backend dev`) });
    expect(within(asked).getByText('Agent')).toBeTruthy();
    expect(within(asked).getByText('Payments lead').parentElement?.textContent).toBe(
      '→ to Payments lead',
    );
    // Ann's own messages say so.
    expect(log.getAllByText('You').length).toBeGreaterThan(0);
    // Small talk started no task; the work did, as a linked card.
    const started = log.getByRole('link', { name: 'Task: Refund webhooks retry' });
    expect(started.getAttribute('href')).toBe('/tasks/k1');
    expect(log.getByText('Started a task')).toBeTruthy();
    // The comments in that task show in place, each with the task beside it.
    const comment = log.getByText('Is 8 attempts enough?').closest('article');
    expect(comment).toBeTruthy();
    const chip = within(comment as HTMLElement).getByRole('link', { name: task.title });
    expect(chip.getAttribute('href')).toBe('/tasks/k1');
    expect(within(comment as HTMLElement).getByText('Open')).toBeTruthy();
    // A messenger's times, as <time>.
    expect(document.querySelectorAll('time[datetime]').length).toBe(conversation.length);
    // No runs: the conversation is not wrapped in them.
    expect(screen.getByRole('main').textContent).not.toMatch(/\brun\b|\bruns\b/i);
    // The person's latest message says it was read.
    expect(log.getAllByText('Read')).toHaveLength(1);
  });

  it('heads a turn of one author once', async () => {
    renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true)] },
      'GET /api/teams/t1/chat': chat([
        message('m1', 0, leadAuthor, 'First.'),
        message('m2', 1, leadAuthor, 'Second.'),
        message('m3', 30, leadAuthor, 'Much later.'),
      ]),
    });
    const log = within(await screen.findByRole('log', { name: 'Messages in Payments' }));
    await log.findByText('Second.');
    // Two turns: the name shows twice, once hidden for the turn's second message.
    expect(log.getAllByText('Lead')).toHaveLength(2);
  });

  it('sends with Enter, types a new line with Shift+Enter, and not while a word is composed', async () => {
    let messages: ChatMessage[] = [];
    const { calls, user } = renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true)] },
      'GET /api/teams/t1/chat': () => ({ json: chat(messages) }),
      'POST /api/teams/t1/chat': (body) => {
        const answer = kept(body);
        messages = [...messages, answer.json.message];
        return answer;
      },
    });
    const field = (await screen.findByRole('textbox', {
      name: 'Message Payments',
    })) as HTMLTextAreaElement;
    expect(
      screen.getByText('Enter to send, Shift+Enter for a new line, @ to write to one agent'),
    ).toBeTruthy();
    await user.type(field, 'First line{Shift>}{Enter}{/Shift}second line');
    expect(field.value).toBe('First line\nsecond line');
    expect(posts(calls)).toHaveLength(0);
    // An input method picks its word with Enter: that Enter sends nothing.
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 });
    expect(posts(calls)).toHaveLength(0);
    await user.type(field, '{Enter}');
    await waitFor(() => expect(posts(calls)[0]?.body).toEqual({ body: 'First line\nsecond line' }));
    await waitFor(() => expect(field.value).toBe(''));
    // The message shows at once, waiting for the lead.
    const log = within(screen.getByRole('log', { name: 'Messages in Payments' }));
    expect(await log.findByText('Payments lead hasn’t read this yet')).toBeTruthy();
    // ⌘ or Ctrl with Enter sends as well.
    await user.type(field, 'Again{Control>}{Enter}{/Control}');
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
  });

  it('writes to one agent with @: the list filters, the keys pick, and the chip takes it back', async () => {
    const { calls, user } = renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true)] },
      'GET /api/teams/t1/chat': chat([]),
      'POST /api/teams/t1/chat': kept,
    });
    const field = (await screen.findByRole('textbox', {
      name: 'Message Payments',
    })) as HTMLTextAreaElement;
    expect(field.getAttribute('aria-autocomplete')).toBe('list');
    await user.type(field, 'Hey @');
    const list = await screen.findByRole('listbox', { name: 'Agents of the team' });
    expect(field.getAttribute('aria-controls')).toBe(list.id);
    expect(
      within(list)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['PLPayments leadLead', 'BDBackend devAgent']);
    // The first is active, named to a screen reader from the box.
    expect(field.getAttribute('aria-activedescendant')).toBe(
      within(list).getByRole('option', { name: /Payments lead/ }).id,
    );
    await user.type(field, 'ba', { skipClick: true });
    expect(within(list).getAllByRole('option')).toHaveLength(1);
    // Esc closes the list and keeps the text.
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(field.value).toBe('Hey @ba');
    await user.type(field, '{Backspace}{Backspace}', { skipClick: true });
    await screen.findByRole('listbox', { name: 'Agents of the team' });
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: /Backend dev/ }).getAttribute('aria-selected')).toBe(
      'true',
    );
    // Enter picks, and sends nothing.
    await user.keyboard('{Enter}');
    expect(posts(calls)).toHaveLength(0);
    expect(field.value).toBe('Hey @Backend dev ');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByText('Backend dev', { selector: 'b' }).parentElement?.textContent).toBe(
      'To Backend dev',
    );
    // The chip takes the agent and its mention back.
    await user.click(screen.getByRole('button', { name: 'Remove Backend dev' }));
    expect(field.value).toBe('Hey ');
    expect(screen.queryByRole('button', { name: 'Remove Backend dev' })).toBeNull();
    // Tab picks too; the message goes to that agent.
    await user.type(field, '@back');
    await screen.findByRole('listbox');
    await user.keyboard('{Tab}');
    await user.type(field, 'are 8 tries enough?{Enter}');
    await waitFor(() =>
      expect(posts(calls)[0]?.body).toEqual({
        body: 'Hey @Backend dev are 8 tries enough?',
        to: backend.id,
      }),
    );
    // Sent: the box no longer writes to the agent.
    await waitFor(() => expect(field.value).toBe(''));
    expect(screen.queryByRole('button', { name: 'Remove Backend dev' })).toBeNull();
  });

  it('stops writing to an agent when its mention is deleted', async () => {
    const { calls, user } = renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true)] },
      'GET /api/teams/t1/chat': chat([]),
      'POST /api/teams/t1/chat': kept,
    });
    const field = await screen.findByRole('textbox', { name: 'Message Payments' });
    await user.type(field, '@pay');
    await user.click(await screen.findByRole('option', { name: /Payments lead/ }));
    expect(screen.getByRole('button', { name: 'Remove Payments lead' })).toBeTruthy();
    await user.clear(field);
    expect(screen.queryByRole('button', { name: 'Remove Payments lead' })).toBeNull();
    await user.type(field, 'Just to the team{Enter}');
    await waitFor(() => expect(posts(calls)[0]?.body).toEqual({ body: 'Just to the team' }));
  });

  it('says who is typing while an answer comes, and stops when it is in', async () => {
    let typing = [{ agentId: lead.id, name: lead.name }];
    let messages = [message('m1', 0, ann, 'Hi there', { delivery: 'waiting' })];
    const { calls } = renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true)] },
      'GET /api/teams/t1/chat': () => ({ json: chat(messages, { typing }) }),
    });
    const status = await screen.findByText('Payments lead is typing…');
    expect(status.closest('[role="status"]')).toBeTruthy();
    expect(screen.getByText('Payments lead hasn’t read this yet')).toBeTruthy();
    typing = [];
    messages = [{ ...messages[0]!, delivery: 'delivered' }, message('m2', 1, leadAuthor, 'Hello!')];
    // The chat is asked again while someone types.
    await waitFor(() => expect(screen.queryByText('Payments lead is typing…')).toBeNull(), {
      timeout: 6000,
    });
    expect(screen.getByText('Hello!')).toBeTruthy();
    expect(screen.getByText('Read')).toBeTruthy();
    expect(calls.filter((call) => call.route === 'GET /api/teams/t1/chat').length).toBe(2);
  }, 10_000);

  it('names two at once', async () => {
    renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true)] },
      'GET /api/teams/t1/chat': chat(conversation, {
        typing: [
          { agentId: lead.id, name: lead.name },
          { agentId: backend.id, name: backend.name },
        ],
      }),
    });
    expect(await screen.findByText('Payments lead and Backend dev are typing…')).toBeTruthy();
  });

  it('says who could not answer, with its run, and what the answers cost apart from tasks', async () => {
    renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true)] },
      'GET /api/teams/t1/chat': chat(
        [
          message('m1', 0, ann, 'Are the tests in?', {
            delivery: 'waiting',
            to: { id: backend.id, name: backend.name },
          }),
        ],
        {
          failed: [{ agentId: backend.id, name: backend.name, runId: 'r9' }],
          spentThisMonth: 0.42,
        },
      ),
    });
    const why = await screen.findByRole('link', { name: 'what went wrong' });
    expect(why.getAttribute('href')).toBe('/runs/r9');
    expect(why.closest('p')?.textContent).toBe(
      'Backend dev couldn’t answer. Write again, or see what went wrong.',
    );
    // The one it was written to has not read it, not the lead.
    expect(screen.getByText('Backend dev hasn’t read this yet')).toBeTruthy();
    expect(screen.getByText('$0.42 for answers this month')).toBeTruthy();
  });

  it('stops an answer, and names the lead as the reader of a message it answers for another', async () => {
    let going = true;
    const { calls, user } = renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true)] },
      'GET /api/teams/t1/chat': () => ({
        json: chat(
          [
            message('m1', 0, ann, 'Are the tests in?', {
              delivery: 'waiting',
              to: { id: backend.id, name: backend.name },
              forLead: true,
            }),
          ],
          {
            failed: [{ agentId: backend.id, name: backend.name, runId: null }],
            stoppable: going ? [{ agentId: lead.id, name: lead.name, runId: 'r8' }] : [],
          },
        ),
      }),
      'POST /api/runs/r8/cancel': () => {
        going = false;
        return { json: { status: 'running', cancelRequested: true } };
      },
    });
    await user.click(await screen.findByRole('button', { name: `Stop ${lead.name}` }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: `Stop ${lead.name}` })).toBeNull(),
    );
    expect(calls.filter((call) => call.route === 'POST /api/runs/r8/cancel')).toHaveLength(1);
    expect(screen.getByText(`${lead.name} hasn’t read this yet`)).toBeTruthy();
    expect(screen.getByText('Backend dev couldn’t answer. Write again.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'what went wrong' })).toBeNull();
  });

  it("tells an admin who reads another's chat what failed, and offers nothing to write", async () => {
    const view = chat([message('m1', 0, ann, 'Hi')], {
      failed: [{ agentId: backend.id, name: backend.name, runId: 'r9' }],
    });
    renderAt('/chat/t1', {
      'GET /api/teams': { teams: [] },
      'GET /api/teams/t1/chat': { ...view, team: { ...cast, canEdit: false } },
    });
    const why = await screen.findByRole('link', { name: 'what went wrong' });
    expect(why.closest('p')?.textContent).toBe('Backend dev couldn’t answer. See what went wrong.');
    expect(
      screen.getByText(`${lead.name} answers here, and an agent named with @ answers itself.`),
    ).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('says the chat is off when a message is refused for it, and keeps what was written', async () => {
    const { user } = renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true)] },
      'GET /api/teams/t1/chat': chat([]),
      'POST /api/teams/t1/chat': failure(
        409,
        'chat_off',
        "Payments's chat is off. Turn it on on the team's page.",
      ),
    });
    const field = (await screen.findByRole('textbox', {
      name: 'Message Payments',
    })) as HTMLTextAreaElement;
    await user.type(field, 'Anyone there?{Enter}');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("Payments's chat is off.");
    expect(within(alert).getByRole('link', { name: 'Open the team' }).getAttribute('href')).toBe(
      '/teams/t1',
    );
    expect(field.value).toBe('Anyone there?');
  });

  it('says the team chats failed to load instead of saying none is on, and retries', async () => {
    let up = false;
    renderAt('/chat', {
      'GET /api/teams': () =>
        up ? { json: { teams: [docs] } } : failure(500, 'internal', 'The server is down.')(),
      'GET /api/teams/t2/chat': { ...chat([]), team: { ...cast, id: 't2', name: 'Docs' } },
    });
    expect(await screen.findByText("Couldn't load the team chats")).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'No team chat yet' })).toBeNull();
    up = true;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/Nothing written to Docs yet/)).toBeTruthy();
  });

  it("keeps a team's chat when the last team's answer comes after it", async () => {
    let answerFirst: (reply: { json: unknown }) => void = () => undefined;
    const { router } = renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true), docs] },
      'GET /api/teams/t1/chat': () =>
        new Promise<{ json: unknown }>((resolve) => {
          answerFirst = resolve;
        }),
      'GET /api/teams/t2/chat': { ...chat([]), team: { ...cast, id: 't2', name: 'Docs' } },
    });
    await screen.findByRole('status', { name: 'Loading the team chat' });
    await act(() => router.navigate('/chat/t2'));
    expect(await screen.findByText(/Nothing written to Docs yet/)).toBeTruthy();
    await act(async () => answerFirst({ json: chat(conversation) }));
    expect(screen.getByText(/Nothing written to Docs yet/)).toBeTruthy();
    expect(screen.queryByText('All quiet. What do you need?')).toBeNull();
  });

  it('says quietly when a refresh fails while the chat is shown, and retries', async () => {
    let down = false;
    const { user } = renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true)] },
      'GET /api/teams/t1/chat': () =>
        down ? failure(503, 'unavailable', 'The server is busy.')() : { json: chat(conversation) },
      'POST /api/teams/t1/chat': kept,
    });
    const field = await screen.findByRole('textbox', { name: 'Message Payments' });
    await screen.findByText('Is 8 attempts enough?');
    down = true;
    await user.type(field, 'Eight is fine.{Enter}');
    expect(await screen.findByText(/Couldn't refresh the chat/)).toBeTruthy();
    // What was shown stays, the message sent among it.
    expect(screen.getByText('Is 8 attempts enough?')).toBeTruthy();
    expect(screen.getByText('Eight is fine.')).toBeTruthy();
    down = false;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText(/Couldn't refresh the chat/)).toBeNull());
  });

  it('loads earlier messages above, oldest first', async () => {
    const [first, second, ...rest] = conversation;
    const { calls, user } = renderAt('/chat/t1', {
      'GET /api/teams': { teams: [team(true)] },
      'GET /api/teams/t1/chat': chat(rest, { nextBefore: '2026-12-13T09:20:00Z_m3' }),
      'GET /api/teams/t1/chat?before=2026-12-13T09%3A20%3A00Z_m3': chat([first!, second!]),
    });
    await screen.findByText('Is 8 attempts enough?');
    expect(screen.queryByText('Hi, how is it going?')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Load earlier messages' }));
    expect(await screen.findByText('Hi, how is it going?')).toBeTruthy();
    expect(calls.map((call) => call.route)).toContain(
      'GET /api/teams/t1/chat?before=2026-12-13T09%3A20%3A00Z_m3',
    );
    const items = within(screen.getByRole('list', { name: 'Messages' })).getAllByRole('listitem');
    expect(items.map((item) => item.dataset.message)).toEqual(conversation.map((one) => one.id));
    expect(screen.queryByRole('button', { name: 'Load earlier messages' })).toBeNull();
  });

  it('turns the chat on from the team page, beside its Beta badge', async () => {
    const { calls, user } = renderAt('/teams/t1', {
      'GET /api/teams/t1': team(false),
      'GET /api/agents': { agents: [] },
      [`GET /api/agents/${lead.id}`]: {
        ...lead,
        owner: { id: admin.id, name: admin.name },
        lastRun: null,
        createdAt: '2026-10-12T09:00:00Z',
        tools: [],
        skills: [],
        mcpServers: [],
        projects: [],
      },
      'GET /api/teams/templates': { templates: [] },
      'PATCH /api/teams/t1': (body) => ({ json: { ...team(true), ...(body as object) } }),
    });
    const toggle = await screen.findByRole('switch', { name: 'Team chat Beta' });
    await user.click(toggle);
    expect(calls.find((call) => call.route === 'PATCH /api/teams/t1')?.body).toEqual({
      chatEnabled: true,
    });
    expect((await screen.findByRole('link', { name: 'Open the chat' })).getAttribute('href')).toBe(
      '/chat/t1',
    );
  });
});

describe('team chat dock', () => {
  const routes = {
    'GET /api/teams': { teams: [team(true), docs] },
    'GET /api/teams/t1/chat': chat(conversation),
  };

  it('keeps the chat open on the other pages, and not on its own', async () => {
    const { router, user } = renderAt('/chat/t1', routes);
    const keep = await screen.findByRole('button', { name: 'Keep open on other pages' });
    expect(keep.getAttribute('aria-pressed')).toBe('false');
    // On the chat itself the dock would repeat the page.
    await user.click(keep);
    expect(keep.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('region', { name: 'Payments chat' })).toBeNull();
    expect(JSON.parse(localStorage.getItem('agentome-chat-dock') ?? 'null')).toEqual({
      teamId: 't1',
      collapsed: false,
    });
    await act(() => router.navigate('/tasks'));
    const dock = within(await screen.findByRole('region', { name: 'Payments chat' }));
    // The same conversation and message box as the page.
    expect(await dock.findByRole('log', { name: 'Messages in Payments' })).toBeTruthy();
    expect(dock.getByText('Is 8 attempts enough?')).toBeTruthy();
    expect(dock.getByRole('textbox', { name: 'Message Payments' })).toBeTruthy();
    expect(dock.getByText('Beta')).toBeTruthy();
    expect(dock.getByRole('link', { name: 'Open the Payments chat' }).getAttribute('href')).toBe(
      '/chat/t1',
    );
    await act(() => router.navigate('/chat/t2'));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Payments chat' })).toBeNull());
  });

  it('sends from the dock', async () => {
    localStorage.setItem('agentome-chat-dock', JSON.stringify({ teamId: 't1', collapsed: false }));
    const { calls, user } = renderAt('/tasks', {
      ...routes,
      'POST /api/teams/t1/chat': kept,
    });
    const region = within(await screen.findByRole('region', { name: 'Payments chat' }));
    await user.type(await region.findByRole('textbox', { name: 'Message Payments' }), 'Ok{Enter}');
    await waitFor(() => expect(posts(calls)[0]?.body).toEqual({ body: 'Ok' }));
  });

  it('stays open across a reload, folds to its bar, and Close removes it', async () => {
    localStorage.setItem('agentome-chat-dock', JSON.stringify({ teamId: 't1', collapsed: false }));
    const { calls, user } = renderAt('/tasks', routes);
    const region = await screen.findByRole('region', { name: 'Payments chat' });
    await within(region).findByText('Is 8 attempts enough?');
    await user.click(within(region).getByRole('button', { name: 'Collapse the chat' }));
    expect(within(region).queryByRole('log')).toBeNull();
    expect(JSON.parse(localStorage.getItem('agentome-chat-dock') ?? 'null')).toEqual({
      teamId: 't1',
      collapsed: true,
    });
    expect(
      within(region).getByRole('button', { name: 'Expand the chat' }).getAttribute('aria-expanded'),
    ).toBe('false');
    await user.click(within(region).getByRole('button', { name: 'Close the Payments chat' }));
    expect(screen.queryByRole('region', { name: 'Payments chat' })).toBeNull();
    expect(localStorage.getItem('agentome-chat-dock')).toBeNull();
    expect(calls.filter((call) => call.route === 'GET /api/teams/t1/chat')).toHaveLength(1);
  });

  it('shows no dock for a team whose chat was turned off since', async () => {
    localStorage.setItem('agentome-chat-dock', JSON.stringify({ teamId: 't1', collapsed: false }));
    const { calls } = renderAt('/tasks', { 'GET /api/teams': { teams: [team(false)] } });
    await screen.findByRole('heading', { level: 1, name: 'Tasks' });
    await waitFor(() => expect(calls.some((call) => call.route === 'GET /api/teams')).toBe(true));
    expect(screen.queryByRole('region', { name: 'Payments chat' })).toBeNull();
  });
});
