import { describe, expect, it } from 'vitest';
import { byVendor, vendorOf } from './model-vendors';

describe('whose a model is', () => {
  it('names Claude and GPT, and calls the rest Other', () => {
    expect(vendorOf('claude-sonnet-4-5')).toBe('Claude');
    expect(vendorOf('anthropic/claude-opus-4-1')).toBe('Claude');
    expect(vendorOf('gpt-5-codex')).toBe('GPT');
    expect(vendorOf('openai/o3')).toBe('GPT');
    expect(vendorOf('o4-mini')).toBe('GPT');
    expect(vendorOf('qwen3-coder')).toBe('Other');
    expect(vendorOf('glm-5.4')).toBe('Other');
    expect(vendorOf('openrouter/moonshotai/kimi-k2')).toBe('Other');
  });

  it('groups models Claude first and Other last, leaving out empty groups', () => {
    const groups = byVendor([
      { id: 'qwen3-coder' },
      { id: 'claude-sonnet-4-5' },
      { id: 'glm-5.4' },
    ]);
    expect(groups.map((group) => [group.vendor, group.models.map((model) => model.id)])).toEqual([
      ['Claude', ['claude-sonnet-4-5']],
      ['Other', ['qwen3-coder', 'glm-5.4']],
    ]);
  });
});
