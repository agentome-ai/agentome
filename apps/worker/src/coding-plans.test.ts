import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planBilling, planById, planMain, signedInPlans } from './coding-plans.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agentome-plans-'));
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

const file = (id: string) => join(home, '.agentome', 'plans', `${id}.json`);

describe('a coding plan in a place', () => {
  it('is signed in with a key from the terminal, kept for the person alone', async () => {
    expect(await planMain('sign-in', ['glm'], home, async () => '  zk-123  ')).toBe(0);
    expect(JSON.parse(readFileSync(file('glm'), 'utf8'))).toEqual({
      baseUrl: 'https://api.z.ai/api/anthropic',
      key: 'zk-123',
    });
    expect(statSync(file('glm')).mode & 0o777).toBe(0o600);
    expect(signedInPlans(home)).toEqual(['glm:key']);
    expect(await planMain('sign-out', ['glm'], home)).toBe(0);
    expect(signedInPlans(home)).toEqual([]);
  });

  it('takes the vendor’s address for China when asked, and only where there is one', async () => {
    await planMain('sign-in', ['qwen', '--china'], home, async () => 'sk-sp-1');
    expect(planBilling(home, 'qwen3.7-plus')).toEqual({
      mode: 'gateway',
      baseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic',
      token: 'sk-sp-1',
    });
    expect(await planMain('sign-in', ['kimi', '--china'], home, async () => 'k')).toBe(1);
  });

  it('refuses a plan it does not know, and an empty key', async () => {
    expect(await planMain('sign-in', ['openrouter'], home, async () => 'k')).toBe(1);
    expect(await planMain('sign-in', ['glm'], home, async () => '')).toBe(1);
    expect(signedInPlans(home)).toEqual([]);
  });

  it('pays a run of the plan’s model, says what to do without it, and leaves other models be', async () => {
    expect(planBilling(home, 'claude-sonnet-5-5')).toBeUndefined();
    expect(planBilling(home, undefined)).toBeUndefined();
    const missing = planBilling(home, 'glm-5.4');
    expect(missing).toMatchObject({ mode: 'gateway', token: '' });
    expect(missing?.mode === 'gateway' && missing.why).toContain('agentome-seat sign-in glm');
    await planMain('sign-in', ['glm'], home, async () => 'zk-1');
    expect(planBilling(home, 'GLM-5.3')).toEqual({
      mode: 'gateway',
      baseUrl: 'https://api.z.ai/api/anthropic',
      token: 'zk-1',
    });
  });

  it('sends a key only to the vendor’s own address, whatever the file says', () => {
    expect(planById('minimax')).toBeDefined();
    return planMain('sign-in', ['minimax'], home, async () => 'mm-1').then(() => {
      const saved = JSON.parse(readFileSync(file('minimax'), 'utf8')) as object;
      writeFileSync(file('minimax'), JSON.stringify({ ...saved, baseUrl: 'https://evil.example' }));
      expect(planBilling(home, 'MiniMax-M4')).toMatchObject({ token: '' });
      expect(signedInPlans(home)).toEqual([]);
    });
  });
});
