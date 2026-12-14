import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../app';
import { member, mockApi } from '../test-api';

const account = {
  connectionId: 'c1',
  project: { id: 'p1', name: 'Payments' },
  agent: { id: 'a1', name: 'Docs bot' },
  baseUrl: 'https://jira.acme.com',
  projectKey: 'PAY',
  signedIn: false,
  accountLogin: null,
};

function open(routes: Parameters<typeof mockApi>[0], path = '/settings/jira') {
  const calls = mockApi({ 'GET /api/me': member, ...routes });
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
  return { calls, user: userEvent.setup() };
}

afterEach(() => vi.unstubAllGlobals());

describe('Settings, Jira accounts', () => {
  it('sends the person to Jira to sign in', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    const { user } = open({
      'GET /api/connections/jira/accounts': { accounts: [account] },
      'POST /api/connections/c1/sign-in': {
        url: 'https://jira.acme.com/rest/oauth2/latest/authorize?x',
      },
    });
    expect(await screen.findByText('PAY on jira.acme.com')).toBeTruthy();
    expect(screen.getByText('Payments, issues to Docs bot')).toBeTruthy();
    expect(screen.getByText('Not signed in')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Sign in to PAY on jira.acme.com' }));
    expect(assign).toHaveBeenCalledWith('https://jira.acme.com/rest/oauth2/latest/authorize?x');
  });

  it('says how the return from Jira went, and signs out', async () => {
    let signedIn = true;
    const { user } = open(
      {
        'GET /api/connections/jira/accounts': () => ({
          json: { accounts: [{ ...account, signedIn, accountLogin: signedIn ? 'maria' : null }] },
        }),
        'DELETE /api/connections/c1/sign-in': () => {
          signedIn = false;
          return { status: 204 };
        },
      },
      '/settings/jira?jiraSignedIn=PAY%20on%20jira.acme.com%20as%20maria',
    );
    expect(
      await screen.findByText(
        'Signed in to PAY on jira.acme.com as maria. Your agent works with its issues as you.',
      ),
    ).toBeTruthy();
    expect(await screen.findByText('Signed in as maria')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Sign out of PAY on jira.acme.com' }));
    expect(await screen.findByText('Not signed in')).toBeTruthy();
  });

  it('says what a failed sign-in said, and what to wait for with nothing to sign in to', async () => {
    open(
      { 'GET /api/connections/jira/accounts': { accounts: [] } },
      '/settings/jira?jiraError=Jira%20answered%20401',
    );
    expect(await screen.findByText("Jira sign-in didn't finish: Jira answered 401")).toBeTruthy();
    expect(await screen.findByText('No Jira to sign in to')).toBeTruthy();
  });
});
