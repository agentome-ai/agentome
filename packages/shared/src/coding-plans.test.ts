import { describe, expect, it } from 'vitest';
import { CODING_PLAN_HOSTS, codingPlanOf } from './coding-plans.js';

describe('coding plans', () => {
  it('know their models by name, and nobody else’s', () => {
    expect(codingPlanOf('glm-5.4')?.id).toBe('glm');
    expect(codingPlanOf('k3.1-pro')?.id).toBe('kimi');
    expect(codingPlanOf('MiniMax-M4')?.id).toBe('minimax');
    expect(codingPlanOf('qwen3.7-plus')?.id).toBe('qwen');
    expect(codingPlanOf('claude-opus-5-5')).toBeUndefined();
    expect(codingPlanOf('gpt-5-codex')).toBeUndefined();
    expect(codingPlanOf(null)).toBeUndefined();
  });

  it('name each vendor host once per address', () => {
    expect(CODING_PLAN_HOSTS).toContain('api.z.ai');
    expect(CODING_PLAN_HOSTS).toContain('coding.dashscope.aliyuncs.com');
    expect(CODING_PLAN_HOSTS.every((host) => !host.includes('/'))).toBe(true);
  });
});
