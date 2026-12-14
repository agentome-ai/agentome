// Whose a model is, by its name: Claude's, OpenAI's GPT, or another vendor's, such as Qwen or GLM
// on a gateway. Which engine runs it is a separate matter: on a gateway, either does.

export type Vendor = 'Claude' | 'GPT' | 'Other';

const ORDER: Vendor[] = ['Claude', 'GPT', 'Other'];

/** A gateway may put a route in front of the name, as `openrouter/qwen/qwen3-coder`. */
export function vendorOf(model: string): Vendor {
  if (/claude/i.test(model)) return 'Claude';
  if (/(^|\/)(gpt|o[1-9]|codex|openai\/)/i.test(model)) return 'GPT';
  return 'Other';
}

/** The models by vendor, Claude's first, Other last, with no empty group. */
export function byVendor<T extends { id: string }>(models: readonly T[]) {
  return ORDER.map((vendor) => ({
    vendor,
    models: models.filter((model) => vendorOf(model.id) === vendor),
  })).filter((group) => group.models.length > 0);
}
