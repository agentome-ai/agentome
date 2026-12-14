import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CODING_PLANS, type CodingPlan, codingPlanOf } from '@agentome/shared';
import type { ClaudeBilling } from './claude/launcher.js';

// A person's coding plans of other vendors, in their place: the key they pasted in its terminal
// (`agentome-seat sign-in glm`), kept on the place's volume as Claude's sign-in is, and read only
// here, by the worker, for a run of an agent whose model is the plan's. Agentome never sees it:
// the place's CLI calls the vendor directly. A run's own containers mount only the CLIs' folders,
// not this one, so an agent's commands cannot read it.

const DIR = join('.agentome', 'plans');

type Saved = { baseUrl: string; key: string };

const fileOf = (home: string, plan: CodingPlan) => join(home, DIR, `${plan.id}.json`);

export function planById(id: string | undefined): CodingPlan | undefined {
  return CODING_PLANS.find((plan) => plan.id === id);
}

export function savePlan(home: string, plan: CodingPlan, key: string, china = false): string {
  const baseUrl = (china && plan.chinaBaseUrl) || plan.baseUrl;
  mkdirSync(join(home, DIR), { recursive: true, mode: 0o700 });
  const file = fileOf(home, plan);
  writeFileSync(file, `${JSON.stringify({ baseUrl, key } satisfies Saved)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return baseUrl;
}

export function removePlan(home: string, plan: CodingPlan): boolean {
  const file = fileOf(home, plan);
  if (!existsSync(file)) return false;
  rmSync(file, { force: true });
  return true;
}

function readPlan(home: string, plan: CodingPlan): Saved | undefined {
  try {
    const saved = JSON.parse(readFileSync(fileOf(home, plan), 'utf8')) as Partial<Saved>;
    const ours = [plan.baseUrl, plan.chinaBaseUrl];
    // Only the vendor's own address: a file changed by hand sends the key nowhere else.
    if (typeof saved.key !== 'string' || saved.key.trim() === '') return undefined;
    if (typeof saved.baseUrl !== 'string' || !ours.includes(saved.baseUrl)) return undefined;
    return { baseUrl: saved.baseUrl, key: saved.key.trim() };
  } catch {
    return undefined;
  }
}

/** The plans signed in here, as the claim names them: `glm:key`. */
export function signedInPlans(home: string): string[] {
  return CODING_PLANS.filter((plan) => readPlan(home, plan)).map((plan) => `${plan.id}:key`);
}

/**
 * Who pays for a run of a model that is a coding plan's, in a person's place: their plan,
 * straight to the vendor; or nothing, with what to do, when they have not signed in to it.
 * Undefined for a model that is no plan's: the subscription pays.
 */
export function planBilling(home: string, model: string | undefined): ClaudeBilling | undefined {
  const plan = codingPlanOf(model);
  if (!plan) return undefined;
  const saved = readPlan(home, plan);
  if (!saved) {
    return {
      mode: 'gateway',
      baseUrl: plan.baseUrl,
      token: '',
      why: `${model ?? ''} runs on the ${plan.name}, which is not signed in in this place. Open the terminal of your place and run \`agentome-seat sign-in ${plan.id}\`.`,
    };
  }
  return { mode: 'gateway', baseUrl: saved.baseUrl, token: saved.key };
}

/** Reads a line from the terminal without showing it: a key is not for the screen. */
function readHidden(prompt: string): Promise<string> {
  const input = process.stdin;
  process.stderr.write(prompt);
  if (!input.isTTY) {
    return new Promise((resolve) => {
      let text = '';
      input.setEncoding('utf8');
      input.on('data', (chunk: string) => (text += chunk));
      input.on('end', () => resolve(text.split('\n')[0] ?? ''));
    });
  }
  return new Promise((resolve) => {
    let text = '';
    input.setRawMode(true);
    input.setEncoding('utf8');
    const done = (value: string) => {
      input.setRawMode(false);
      input.pause();
      input.removeListener('data', onData);
      process.stderr.write('\n');
      resolve(value);
    };
    const onData = (chunk: string) => {
      // A paste comes bracketed in a terminal that asks for it: the marks are not the key.
      for (const char of chunk.replaceAll('\x1b[200~', '').replaceAll('\x1b[201~', '')) {
        if (char === '\r' || char === '\n') return done(text);
        if (char === '\u0003') return done('');
        if (char === '\u007f') text = text.slice(0, -1);
        else if (char >= ' ') text += char;
      }
    };
    input.on('data', onData);
    input.resume();
  });
}

const PLAN_IDS = CODING_PLANS.map((plan) => plan.id).join(', ');

/** `sign-in <plan> [--china]` and `sign-out <plan>`, in the terminal of a person's place. */
export async function planMain(
  command: 'sign-in' | 'sign-out',
  args: readonly string[],
  home: string,
  ask: (prompt: string) => Promise<string> = readHidden,
): Promise<number> {
  const plan = planById(args.find((arg) => !arg.startsWith('-')));
  if (!plan) {
    process.stderr.write(`Name the plan: agentome-seat ${command} <${PLAN_IDS}>\n`);
    return 1;
  }
  if (command === 'sign-out') {
    const gone = removePlan(home, plan);
    process.stdout.write(
      gone ? `Signed out of the ${plan.name}.\n` : `The ${plan.name} was not signed in.\n`,
    );
    return 0;
  }
  const china = args.includes('--china');
  if (china && !plan.chinaBaseUrl) {
    process.stderr.write(`The ${plan.name} has no address of its own for China.\n`);
    return 1;
  }
  const key = (await ask(`Paste the key of your ${plan.name}, then Enter: `)).trim();
  if (key === '') {
    process.stderr.write('No key: nothing changed.\n');
    return 1;
  }
  const baseUrl = savePlan(home, plan, key, china);
  process.stdout.write(
    `Signed in to the ${plan.name} (${new URL(baseUrl).host}). Your agents on ${plan.models.join(', ')} run on it here.\n`,
  );
  return 0;
}
