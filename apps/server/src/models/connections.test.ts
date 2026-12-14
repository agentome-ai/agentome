import { describe, expect, it } from 'vitest';
import { enginesOf, viewOf } from './connections.js';

type Row = Parameters<typeof viewOf>[0];

const row = (kind: Row['kind'], models: string[]): Row =>
  ({
    id: '00000000-0000-4000-8000-000000000001',
    name: 'LiteLLM',
    kind,
    baseUrl: 'https://litellm.acme.com',
    keyCiphertext: 'v1:x',
    models,
    checkedAt: new Date('2026-12-14T10:00:00Z'),
    createdBy: null,
    createdAt: new Date('2026-12-14T10:00:00Z'),
  }) as unknown as Row;

describe('the engines of a connection’s models', () => {
  it('gives every model of a gateway to Claude Code and Codex alike', () => {
    const view = viewOf(row('gateway', ['claude-sonnet-4-5', 'glm-5.4', 'qwen3-coder']));
    expect(view.models).toEqual([
      { id: 'claude-sonnet-4-5', engine: 'claude-code', engines: ['claude-code', 'codex'] },
      { id: 'glm-5.4', engine: 'codex', engines: ['claude-code', 'codex'] },
      { id: 'qwen3-coder', engine: 'codex', engines: ['claude-code', 'codex'] },
    ]);
  });

  it('gives a vendor’s own model only to the engine of its format', () => {
    expect(enginesOf('anthropic', 'claude-opus-4-1')).toEqual(['claude-code']);
    expect(enginesOf('openai', 'gpt-5-codex')).toEqual(['codex']);
  });
});
