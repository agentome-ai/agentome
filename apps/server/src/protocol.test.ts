import { describe, expect, it } from 'vitest';
import { ClaimQuery } from './protocol.js';

describe('ClaimQuery plans', () => {
  it('reads the plan each engine names', () => {
    expect(ClaimQuery.parse({ plans: 'claude-code:max,codex:chatgpt' }).plans).toEqual({
      'claude-code': 'max',
      codex: 'chatgpt',
    });
    expect(ClaimQuery.parse({ plans: '' }).plans).toEqual({});
    // A coding plan signed in in a place names itself too.
    expect(ClaimQuery.parse({ plans: 'claude-code:max,glm:key' }).plans).toEqual({
      'claude-code': 'max',
      glm: 'key',
    });
    expect(ClaimQuery.parse({}).plans).toBeUndefined();
  });

  it('takes no engine it does not know and no plan that is not a plain word', () => {
    expect(ClaimQuery.safeParse({ plans: 'emacs:max' }).success).toBe(false);
    expect(ClaimQuery.safeParse({ plans: 'claude-code:<b>' }).success).toBe(false);
    expect(ClaimQuery.safeParse({ plans: 'claude-code' }).success).toBe(false);
  });
});
