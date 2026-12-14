import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi } from '../test-api';
import { PlaceFolders } from './place-folders';

afterEach(() => vi.unstubAllGlobals());

const place = (agents: { id: string; name: string }[]) => ({
  available: true,
  place: { seatId: 's1', state: 'awake', signedOut: [], lastSeenAt: null, agents },
});

describe("an agent's working folders in its owner's place", () => {
  it('start fresh after asking', async () => {
    const calls = mockApi({
      'GET /api/me/place': place([{ id: 'a1', name: 'Backend developer' }]),
      'DELETE /api/me/place/folders/a1': () => ({ status: 204 }),
    });
    const user = userEvent.setup();
    render(<PlaceFolders agentId="a1" agentName="Backend developer" />);
    await user.click(await screen.findByRole('button', { name: 'Start fresh' }));
    const dialog = screen.getByRole('dialog', { name: "Start Backend developer's folders fresh?" });
    await user.click(within(dialog).getByRole('button', { name: 'Start fresh' }));
    expect((await screen.findByRole('status')).textContent).toBe(
      'Its next run clones the repository again.',
    );
    expect(calls.map((call) => call.route)).toContain('DELETE /api/me/place/folders/a1');
  });

  it('are not shown for an agent with no folders in a place', async () => {
    const calls = mockApi({ 'GET /api/me/place': place([{ id: 'other', name: 'Other' }]) });
    const { container } = render(<PlaceFolders agentId="a1" agentName="Backend developer" />);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(container.textContent).toBe('');
  });

  it('are not shown without a place', async () => {
    const calls = mockApi({ 'GET /api/me/place': { available: false, place: null } });
    const { container } = render(<PlaceFolders agentId="a1" agentName="Backend developer" />);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(container.textContent).toBe('');
  });
});
