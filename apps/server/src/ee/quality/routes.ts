// SPDX-License-Identifier: LicenseRef-Agentome-Enterprise
// Copyright 2026 Vasilii Matveev. Agentome Enterprise, under src/ee/LICENSE, not Apache 2.0.

import { type Db, sql } from '@agentome/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { lastMonth, perTask, qualityOf, type Window } from '../../agents/quality.js';
import { agentFor } from '../../agents/service.js';
import { AppError } from '../../errors.js';
import { requireEnterprise } from '../../license/service.js';
import { IdParams } from '../../protocol.js';
import { startReview } from './review.js';

// Agent quality: an agent's last 30 days in detail, the tasks that came back most, and the
// agent's review of its own work. The numbers on the list of agents are the core's
// (agents/quality.ts); reading them in full and acting on them is Enterprise.

const Iso = z.iso.datetime();
const Count = z.number().int();
const QualityNumbers = z.object({
  tasks: Count,
  handed: Count,
  accepted: Count,
  firstTime: Count,
  changeRequests: z.object({ merged: Count, closed: Count, open: Count }),
  returns: z.object({ total: Count, tasks: Count, person: Count, ci: Count, review: Count }),
  usd: z.object({ median: z.string().nullable(), total: z.string().nullable() }),
  seconds: z.object({ work: Count.nullable(), toReview: Count.nullable() }),
  runs: z.object({ ended: Count, failed: Count, limited: Count }),
});
const Quality = QualityNumbers.extend({
  since: Iso,
  mostReturned: z.array(
    z.object({ id: z.uuid(), title: z.string(), returns: Count, usd: z.string().nullable() }),
  ),
});

/** The agent's tasks of the window that came back most, for a person to read first. */
export async function mostReturned(db: Db, agentId: string, window: Window) {
  const rows = await db.execute<{
    id: string;
    title: string;
    returns: number;
    usd: string | null;
  }>(sql`
    with ${perTask([agentId], window)}
    select id, title, returns::int as returns, usd::text as usd from per_task
    where returns > 0 order by returns desc, created_at desc limit 5
  `);
  return rows.map((row) => ({ ...row }));
}

export const qualityRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.addHook('onRequest', app.requireSession);

  app.get(
    '/api/agents/:id/quality',
    {
      schema: {
        summary:
          "The agent's last 30 days: tasks accepted, tasks that came back, merged change requests, cost and time per task, failed runs",
        params: IdParams,
        response: { 200: Quality },
      },
    },
    async (request) => {
      const agent = await agentFor(db, request.params.id, request.user.id);
      await requireEnterprise(db, 'analytics');
      const month = lastMonth();
      const [counted, returned] = await Promise.all([
        qualityOf(db, [agent.id], month),
        mostReturned(db, agent.id, month),
      ]);
      const numbers = counted.get(agent.id);
      if (!numbers) throw new AppError('internal', 'The quality of the agent was not counted');
      return { ...numbers, since: month.from.toISOString(), mostReturned: returned };
    },
  );

  app.post(
    '/api/agents/:id/review',
    {
      schema: {
        summary:
          'Starts a task in which the agent reviews its last 30 days: the tasks that came back and why. It writes lessons into its memory and may propose new instructions for its owner to approve',
        params: IdParams,
        response: { 201: z.object({ taskId: z.uuid() }) },
      },
    },
    async (request, reply) => {
      const agent = await agentFor(db, request.params.id, request.user.id);
      await requireEnterprise(db, 'analytics');
      const started = await startReview(db, agent.id, request.user.id);
      return reply.code(201).send({ taskId: started.task.id });
    },
  );
};
