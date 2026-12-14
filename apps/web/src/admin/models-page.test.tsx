import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from '../app';
import { admin, failure, member, mockApi } from '../test-api';

const gateway = {
  id: 'mc1',
  name: 'Company LiteLLM',
  kind: 'gateway',
  baseUrl: 'https://litellm.acme.com',
  models: [
    { id: 'claude-sonnet-4-5', engine: 'claude-code', engines: ['claude-code', 'codex'] },
    { id: 'qwen3-coder', engine: 'codex', engines: ['claude-code', 'codex'] },
  ],
  checkedAt: '2026-11-01T08:40:00Z',
  createdAt: '2026-11-01T08:40:00Z',
};

function renderModels(routes: Parameters<typeof mockApi>[0]) {
  const calls = mockApi({ 'GET /api/me': admin, ...routes });
  render(
    <MemoryRouter initialEntries={['/admin/models']}>
      <App />
    </MemoryRouter>,
  );
  return { calls, user: userEvent.setup() };
}

describe('Admin, Models', () => {
  it('connects a gateway, the company’s LiteLLM, with its address and key, and lists its models', async () => {
    const { calls, user } = renderModels({
      'GET /api/model-connections': { connections: [] },
      'POST /api/model-connections': () => ({ status: 201, json: gateway }),
    });
    await user.click(await screen.findByRole('button', { name: 'New connection' }));
    const composer = screen.getByRole('dialog', { name: 'New model connection' });
    const connect = within(composer).getByRole('button', { name: 'Connect' });
    // Pressed with nothing filled in, it says what is missing and goes to the first of it.
    await user.click(connect);
    expect(within(composer).getByText('Name the connection')).toBeTruthy();
    expect(within(composer).getByText('Paste the API key')).toBeTruthy();
    expect(within(composer).getByLabelText('Name').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(within(composer).getByLabelText('Name'));
    await user.type(within(composer).getByLabelText('Name'), 'Company LiteLLM');
    expect(within(composer).queryByText('Name the connection')).toBeNull();
    await user.type(within(composer).getByLabelText('API key'), 'sk-test');
    // A gateway has no address of its own: none given, no connection.
    await user.click(connect);
    expect(within(composer).getByText('Give the gateway’s address')).toBeTruthy();
    expect(document.activeElement).toBe(within(composer).getByLabelText('Address'));
    expect(calls.some((call) => call.route === 'POST /api/model-connections')).toBe(false);
    await user.type(within(composer).getByLabelText('Address'), 'https://litellm.acme.com');
    await user.click(connect);
    expect(calls.find((call) => call.route === 'POST /api/model-connections')?.body).toEqual({
      name: 'Company LiteLLM',
      kind: 'gateway',
      key: 'sk-test',
      baseUrl: 'https://litellm.acme.com',
    });

    // A gateway's models go by vendor, Qwen's under Other, and either engine runs them all.
    const row = await screen.findByRole('button', { name: 'Company LiteLLM, Gateway' });
    expect(row.closest('tr')?.textContent).toContain('1 Claude, 1 other');
    expect(row.closest('tr')?.textContent).not.toContain('Codex');
    await user.click(row);
    const models = screen.getByRole('dialog', { name: 'Company LiteLLM' });
    expect(within(models).getByText(/Claude Code and Codex run any of them/)).toBeTruthy();
    expect(within(models).getByRole('region', { name: 'Claude' }).textContent).toContain(
      'claude-sonnet-4-5',
    );
    expect(within(models).getByRole('region', { name: 'Other' }).textContent).toContain(
      'qwen3-coder',
    );
    expect(within(models).queryByRole('region', { name: 'Codex' })).toBeNull();
  });

  it('says either engine runs a gateway’s models when an older server names no engines', async () => {
    const older = {
      ...gateway,
      models: [
        { id: 'glm-5.4', engine: 'codex' },
        { id: 'gpt-5-codex', engine: 'codex' },
      ],
    };
    const { user } = renderModels({ 'GET /api/model-connections': { connections: [older] } });
    const row = await screen.findByRole('button', { name: 'Company LiteLLM, Gateway' });
    expect(row.closest('tr')?.textContent).toContain('1 GPT, 1 other');
    await user.click(row);
    const models = screen.getByRole('dialog', { name: 'Company LiteLLM' });
    expect(within(models).getByText(/Claude Code and Codex run any of them/)).toBeTruthy();
    expect(within(models).getByRole('region', { name: 'Other' }).textContent).toContain('glm-5.4');
  });

  it('says a vendor’s own models run on the engine of their format', async () => {
    const anthropic = {
      ...gateway,
      id: 'mc2',
      name: 'Anthropic',
      kind: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      models: [{ id: 'claude-opus-4-1', engine: 'claude-code', engines: ['claude-code'] }],
    };
    const { user } = renderModels({ 'GET /api/model-connections': { connections: [anthropic] } });
    const row = await screen.findByRole('button', { name: 'Anthropic, Anthropic' });
    expect(row.closest('tr')?.textContent).toContain('1 Claude');
    await user.click(row);
    const models = screen.getByRole('dialog', { name: 'Anthropic' });
    expect(within(models).getByText(/Claude Code runs them/)).toBeTruthy();
    expect(within(models).getByRole('region', { name: 'Claude' }).textContent).toContain(
      'claude-opus-4-1',
    );
  });

  it('says what the server said when the key is refused', async () => {
    const { user } = renderModels({
      'GET /api/model-connections': { connections: [] },
      'POST /api/model-connections': failure(
        400,
        'connection_unauthorized',
        'api.anthropic.com refused the key. Check it and paste it again.',
      ),
    });
    await user.click(await screen.findByRole('button', { name: 'New connection' }));
    const composer = screen.getByRole('dialog', { name: 'New model connection' });
    await user.click(within(composer).getByRole('combobox', { name: 'Kind: Gateway' }));
    await user.click(await screen.findByRole('option', { name: /Anthropic/ }));
    await user.type(within(composer).getByLabelText('Name'), 'Anthropic');
    await user.type(within(composer).getByLabelText('API key'), 'sk-wrong');
    await user.click(within(composer).getByRole('button', { name: 'Connect' }));
    expect((await within(composer).findByRole('alert')).textContent).toContain('refused the key');
  });

  it('sends a member to Team: the page is not theirs', async () => {
    renderModels({ 'GET /api/me': member });
    expect(await screen.findByRole('heading', { level: 1, name: 'Teams' })).toBeTruthy();
  });
});
