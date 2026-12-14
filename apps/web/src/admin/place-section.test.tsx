import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi } from '../test-api';
import { PlaceSection, subscriptionOf } from './place-section';
import { terminalUrl } from './place-terminal';

afterEach(() => vi.unstubAllGlobals());

const awake = {
  available: true,
  place: {
    seatId: 's1',
    state: 'awake',
    signedOut: ['claude-code'],
    lastSeenAt: null,
    agents: [{ id: 'a1', name: 'Backend developer' }],
  },
};

describe('Your place on the server', () => {
  it('is not shown on an installation without places', async () => {
    const calls = mockApi({ 'GET /api/me/place': { available: false, place: null } });
    const { container } = render(<PlaceSection />);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(container.textContent).toBe('');
  });

  it('is made with a button', async () => {
    const calls = mockApi({
      'GET /api/me/place': { available: true, place: null },
      'POST /api/me/place': () => ({ json: awake, status: 201 }),
    });
    render(<PlaceSection />);
    await userEvent.click(await screen.findByRole('button', { name: 'Make my place' }));
    expect(await screen.findByText('Awake')).toBeTruthy();
    expect(calls.map((call) => call.route)).toContain('POST /api/me/place');
    // Not signed in to Claude Code: it says so, and how.
    expect(screen.getByText(/Claude Code is not signed in there yet/)).toBeTruthy();
  });

  it('is put to sleep and woken, and deleted after asking', async () => {
    const asleep = { ...awake, place: { ...awake.place, state: 'asleep', signedOut: [] } };
    const calls = mockApi({
      'GET /api/me/place': awake,
      'POST /api/me/place/sleep': asleep,
      'POST /api/me/place/wake': awake,
      'DELETE /api/me/place': () => ({ status: 204 }),
    });
    const user = userEvent.setup();
    render(<PlaceSection />);
    await user.click(await screen.findByRole('button', { name: 'Put to sleep' }));
    expect(
      await screen.findByText(/Asleep: it wakes when one of your agents has work/),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Wake' }));
    expect(await screen.findByText('Awake')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Delete place' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete your place on the server?' });
    expect(calls.map((call) => call.route)).not.toContain('DELETE /api/me/place');
    await user.click(within(dialog).getByRole('button', { name: 'Delete place' }));
    await vi.waitFor(() =>
      expect(calls.map((call) => call.route)).toContain('DELETE /api/me/place'),
    );
  });
  it('works while its person is away only once they confirm, and stops at once', async () => {
    const quiet = { ...awake, awayAllowed: true, place: { ...awake.place, signedOut: [] } };
    const on = { ...quiet, place: { ...quiet.place, worksWhileAway: true } };
    const calls = mockApi({
      'GET /api/me/place': quiet,
      'PUT /api/me/place/away': (body) => ({ json: (body as { on: boolean }).on ? on : quiet }),
    });
    const user = userEvent.setup();
    render(<PlaceSection />);
    await user.click(await screen.findByRole('switch', { name: "Work while I'm away" }));
    const dialog = screen.getByRole('dialog', { name: 'Let your place work while you are away?' });
    expect(dialog.textContent).toMatch(/a block would fall on your account/);
    expect(calls.some((call) => call.route === 'PUT /api/me/place/away')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: "Work while I'm away" }));
    const away = await screen.findByRole('switch', { name: "Work while I'm away" });
    await vi.waitFor(() => expect(away.getAttribute('aria-checked')).toBe('true'));
    await user.click(away);
    await vi.waitFor(() => expect(away.getAttribute('aria-checked')).toBe('false'));
    expect(
      calls.filter((call) => call.route === 'PUT /api/me/place/away').map((c) => c.body),
    ).toEqual([{ on: true }, { on: false }]);
  });

  it('cannot work while its person is away when an admin turned that off; an admin decides', async () => {
    const off = { ...awake, awayAllowed: false, place: { ...awake.place, worksWhileAway: true } };
    const calls = mockApi({
      'GET /api/me/place': off,
      'PUT /api/admin/places/away': { ...off, awayAllowed: true },
    });
    const user = userEvent.setup();
    render(<PlaceSection admin />);
    const mine = await screen.findByRole('switch', { name: "Work while I'm away" });
    expect(mine.getAttribute('aria-checked')).toBe('false');
    expect(mine.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(/An admin has turned this off/)).toBeTruthy();
    await user.click(
      screen.getByRole('switch', { name: "Let people's places work while they are away" }),
    );
    await vi.waitFor(() => expect(mine.getAttribute('aria-checked')).toBe('true'));
    expect(calls.find((call) => call.route === 'PUT /api/admin/places/away')?.body).toEqual({
      allowed: true,
    });
  });
});

describe('the subscriptions of a place', () => {
  it('says what each CLI is signed in with', async () => {
    mockApi({
      'GET /api/me/place': {
        ...awake,
        place: { ...awake.place, signedOut: ['codex'], plans: { 'claude-code': 'max' } },
      },
    });
    render(<PlaceSection />);
    const list = within(
      await screen
        .findByRole('heading', { name: 'Subscriptions' })
        .then((heading) => heading.parentElement as HTMLElement),
    );
    expect(list.getByText('Claude Max')).toBeTruthy();
    expect(list.getByText('Not signed in')).toBeTruthy();
  });

  it('names a plan it does not know as the CLI said it, and a sign-in without one plainly', () => {
    expect(
      subscriptionOf({ signedOut: [], plans: { 'claude-code': 'ultra' } }, 'claude-code'),
    ).toEqual({ text: 'ultra', signedIn: true });
    expect(subscriptionOf({ signedOut: [] }, 'codex')).toEqual({
      text: 'Signed in',
      signedIn: true,
    });
  });
});

describe('the terminal of a place', () => {
  it('says when it holds more than it may, and what to do', async () => {
    const gb = 1024 ** 3;
    mockApi({
      'GET /api/me/place': {
        ...awake,
        place: {
          ...awake.place,
          state: 'asleep',
          signedOut: [],
          disk: { usedBytes: 25 * gb, limitBytes: 20 * gb },
        },
      },
    });
    render(<PlaceSection />);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Your place holds 25.0 GB of its 20.0 GB, so it sleeps and takes no runs. Start an agent’s folders fresh on its page, under Engine & model, then wake it.',
    );
  });

  it('opens on the same host, over wss behind https', () => {
    expect(terminalUrl({ protocol: 'https:', host: 'agentome.example.com' })).toBe(
      'wss://agentome.example.com/api/me/place/terminal',
    );
    expect(terminalUrl({ protocol: 'http:', host: 'localhost:3000' })).toBe(
      'ws://localhost:3000/api/me/place/terminal',
    );
  });

  it('is offered with the place, first when Claude Code is not signed in there', async () => {
    mockApi({ 'GET /api/me/place': awake });
    render(<PlaceSection />);
    expect(await screen.findByRole('button', { name: 'Open terminal' })).toBeTruthy();
    expect(screen.getByText(/Open the terminal, run/)).toBeTruthy();
  });
});

describe('the working folders of a place', () => {
  it('are on each agent’s page, not here', async () => {
    mockApi({ 'GET /api/me/place': awake });
    render(<PlaceSection />);
    expect(await screen.findByText('Awake')).toBeTruthy();
    expect(screen.queryByText('Working folders')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start fresh' })).toBeNull();
  });
});
