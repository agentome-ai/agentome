import { describe, expect, it } from 'vitest';

import { folderMain } from './folder-step.js';

// The folder's container runs with the agent's volume mounted: its worker readies or reads only a
// repository's folder there, never another path a caller names.

const run = async (step: string | undefined, input: unknown) => {
  const out: string[] = [];
  const code = await folderMain(step, JSON.stringify(input), (text) => out.push(text));
  return { code, out };
};

const prepare = (repo: string, more: object = {}) => ({
  folders: '/agent',
  repo,
  kept: repo,
  runId: 'r',
  agentId: 'a',
  agentName: 'A',
  timeout: 1000,
  ...more,
});

describe("a folder step in the agent's own container", () => {
  it('refuses a folder outside the agent’s volume, or a run without a kept folder', async () => {
    for (const input of [
      prepare('/seat/runs/r/repo'),
      prepare('/agent'),
      prepare('/agent/../seat/0123456789abcdef'),
      prepare('/agent/0123456789abcdef/x'),
      prepare('/agent/0123456789ABCDEF'),
      prepare('/agent/0123456789abcdef', { folders: '/seat/folders/a' }),
      prepare('/agent/0123456789abcdef', { kept: undefined }),
    ]) {
      const { code, out } = await run('prepare', input);
      expect(code, JSON.stringify(input)).toBe(1);
      expect(out).toEqual([]);
    }
    const finish = (repo: string) => ({
      workspace: { repo, gitConfig: '' },
      runId: 'r',
      keep: false,
    });
    for (const repo of ['/seat/runs/r/repo', '/agent', '/home/node']) {
      expect((await run('finish', finish(repo))).code).toBe(1);
    }
  });

  it('knows only prepare and finish', async () => {
    expect((await run('shell', {})).code).toBe(2);
    expect((await run(undefined, {})).code).toBe(2);
  });
});
