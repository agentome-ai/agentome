import { agents, and, costEvents, type Db, eq, gte, runs, sql, tasks } from '@agentome/db';
import { z } from 'zod';
import { type BudgetedAgent, edition, type Reader } from '../license/edition.js';

// Budgets in money: an agent's and a project's limit for a calendar month, against what
// their runs cost by the price table. What a month cost is the core's, and every agent and
// project shows it. Holding runs to a limit is Enterprise (src/ee/budgets.ts): at 80% the
// agent's owners hear of it; at the limit new runs are refused, until the owner lets the agent
// go on for the month or someone raises it. A run already going finishes: its own limits of
// minutes, turns and tokens hold it.

export type { Reader };

/** The start of this calendar month, by the database's clock: every check counts the same way. */
export const monthStart = sql<Date>`date_trunc('month', now())`;

const AgentLimit = z.object({ usdPerMonth: z.number().positive() }).partial().catch({});

/** What an agent's runs cost this month, in dollars. */
export async function agentSpend(db: Reader, agentId: string): Promise<number> {
  const [row] = await db
    .select({ usd: sql<string>`coalesce(sum(${costEvents.usd}), 0)` })
    .from(costEvents)
    .where(and(eq(costEvents.agentId, agentId), gte(costEvents.createdAt, monthStart)));
  return Number(row?.usd ?? 0);
}

/** What the runs of a project's tasks cost this month, in dollars. */
export async function projectSpend(db: Reader, projectId: string): Promise<number> {
  const [row] = await db
    .select({ usd: sql<string>`coalesce(sum(${costEvents.usd}), 0)` })
    .from(costEvents)
    .innerJoin(runs, eq(runs.id, costEvents.runId))
    .innerJoin(tasks, eq(tasks.id, runs.taskId))
    .where(and(eq(tasks.projectId, projectId), gte(costEvents.createdAt, monthStart)));
  return Number(row?.usd ?? 0);
}

/** An agent's month: what it spent, its limit, and whether its owner let it go past it. */
export async function agentMonth(
  db: Reader,
  agent: { id: string; budget: unknown; budgetResumedAt: Date | null },
) {
  const limit = AgentLimit.parse(agent.budget ?? {}).usdPerMonth ?? null;
  const spent = await agentSpend(db, agent.id);
  const [month] = await db.execute<{ start: Date }>(sql`select ${monthStart} as start`);
  const resumed =
    agent.budgetResumedAt !== null &&
    month !== undefined &&
    agent.budgetResumedAt >= new Date(month.start);
  return { spent, limit, resumed, reached: limit !== null && spent >= limit };
}

/**
 * Refuses a new run of an agent, or of a task of a project, whose month is spent: the
 * Enterprise edition's (src/ee/budgets.ts). In the Community edition no budget can be set, so
 * nothing is refused.
 */
export const requireBudget = (db: Reader, taskId: string): Promise<void> =>
  edition().requireBudget(db, taskId);

/** After a run's costs are in: its owners' notifications near the limit, by the edition. */
export const notifyBudget = (db: Db, runId: string): Promise<string[]> =>
  edition().notifyBudget(db, runId);

/** Refuses a new run of an agent whose month is spent: a task's, or one of its team chat's. */
export const requireAgentBudget = (db: Reader, agent: BudgetedAgent): Promise<void> =>
  edition().requireAgentBudget(db, agent);

/** The owner lets the agent go past its limit for the rest of this month. */
export async function resumeBudget(db: Db, agentId: string): Promise<void> {
  await db.update(agents).set({ budgetResumedAt: new Date() }).where(eq(agents.id, agentId));
}
