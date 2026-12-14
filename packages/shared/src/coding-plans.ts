// Coding plans of other vendors that Claude Code runs on: a person's own subscription, signed in
// in their place like Claude's, and talked to directly, never through the server. Each
// takes the plan's key as a bearer token at an address in Anthropic's format. The addresses and
// models are the vendors' own guides for Claude Code, as of December 2026.

export interface CodingPlan {
  readonly id: 'glm' | 'kimi' | 'minimax' | 'qwen';
  readonly name: string;
  /** In front of /v1/messages: what Claude Code takes as ANTHROPIC_BASE_URL. */
  readonly baseUrl: string;
  /** The vendor's address for an account made in mainland China, where it has one. */
  readonly chinaBaseUrl?: string;
  /** The models the vendor names for its plan; the first is the one to start with. */
  readonly models: readonly string[];
  /** Which model names are the plan's: a model of the agent's that matches runs on it. */
  readonly matches: RegExp;
}

export const CODING_PLANS: readonly CodingPlan[] = [
  {
    id: 'glm',
    name: 'GLM Coding Plan',
    baseUrl: 'https://api.z.ai/api/anthropic',
    chinaBaseUrl: 'https://open.bigmodel.cn/api/anthropic',
    models: ['glm-5.4', 'glm-5.3', 'glm-5.3-flash'],
    matches: /^glm-/i,
  },
  {
    id: 'kimi',
    name: 'Kimi Code',
    baseUrl: 'https://api.kimi.ai/coding',
    models: ['k3.1-pro'],
    matches: /^(k\d|kimi-)/i,
  },
  {
    id: 'minimax',
    name: 'MiniMax Coding Plan',
    baseUrl: 'https://api.minimax.io/anthropic',
    chinaBaseUrl: 'https://api.minimax.cn/anthropic',
    models: ['MiniMax-M4'],
    matches: /^minimax-/i,
  },
  {
    id: 'qwen',
    name: 'Qwen Coding Plan',
    baseUrl: 'https://coding-intl.dashscope.aliyuncs.com/apps/anthropic',
    chinaBaseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic',
    models: ['qwen3.7-plus'],
    matches: /^qwen/i,
  },
];

/** The plan a model of an agent's runs on, if it is one of theirs. */
export const codingPlanOf = (model: string | null | undefined): CodingPlan | undefined =>
  model ? CODING_PLANS.find((plan) => plan.matches.test(model)) : undefined;

/** Every host the plans are reached at: what a place's network lets out for them. */
export const CODING_PLAN_HOSTS: readonly string[] = CODING_PLANS.flatMap((plan) =>
  [plan.baseUrl, plan.chinaBaseUrl].flatMap((url) => (url ? [new URL(url).hostname] : [])),
);
