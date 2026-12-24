import { tagLog } from '../logs/context.js';
import { and, type Db, eq, inArray, seats } from '@agentome/db';
import { RunStatus } from '@agentome/shared';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireUser } from '../auth.js';
import { AppError, withoutQueryParameters } from '../errors.js';
import {
  EventsBody,
  EventsResponse,
  FinishBody,
  FinishResponse,
  HeartbeatResponse,
  IdParams,
  noStore,
} from '../protocol.js';
import { bearerToken, hashSecret } from '../tokens.js';
import {
  assertReadable,
  EventPage,
  EVENTS_PAGE,
  EventsQuery,
  getRun,
  ListQuery,
  listRuns,
  ReadQuery,
  readEvents,
  RunDetail,
  RunList,
  sseWriter,
  streamRun,
} from './read.js';
import {
  cancelRun,
  finishRun,
  heartbeat,
  recordEvents,
  type RunReporter,
  runSkills,
  SEAT_REPORTED,
  reportedBySeat,
} from './service.js';
import { skillFilesOf } from '../library/skills.js';
import type { Jobs } from '../jobs.js';
import { tellJira } from '../jira/push.js';
import { notifyBudget } from '../budgets/service.js';
import { notifyRunEnded } from '../push/service.js';

// A batch may carry a large diff or tool output; Fastify's default of 1 MiB is too tight.
const EVENTS_BODY_LIMIT = 8 * 1024 * 1024;

const ended = () =>
  new AppError('unauthorized', 'This run token is not valid any more: the run has ended.');

/** Why the reporter's token opens nothing here: the run has ended, or its seat reports it. */
const refused = async (db: Db, runId: string, by: RunReporter) =>
  (await reportedBySeat(db, runId, by))
    ? new AppError(
        'unauthorized',
        "This run is reported by its seat: the run's token opens the gateway, the model's relay and the way out only.",
      )
    : ended();

export const runRoutes: FastifyPluginAsyncZod<{
  db: Db;
  jobs: Pick<Jobs, 'fileJira' | 'filePush'>;
}> = async (app, { db, jobs }) => {
  app.addHook('onSend', noStore);

  app.post(
    '/api/runs/:id/events',
    {
      bodyLimit: EVENTS_BODY_LIMIT,
      schema: {
        summary: 'Appends a batch of run events; a batch sent again is ignored by seq',
        params: IdParams,
        body: EventsBody,
        response: { 200: EventsResponse },
      },
    },
    async (request) => {
      const by = await requireRun(db, request);
      const result = await recordEvents(db, request.params.id, by, request.body);
      if (!result) throw await refused(db, request.params.id, by);
      // Only once the run's token opened it: a wrong token files nothing under the run.
      tagLog({ runId: request.params.id });
      return result;
    },
  );

  app.get(
    '/api/runs/:id/skills/:skillId/files',
    {
      schema: {
        summary: "A skill's files, for a live run of an agent that has it or of its team",
        params: IdParams.extend({ skillId: z.uuid() }),
        response: {
          200: z.object({ files: z.array(z.object({ path: z.string(), content: z.string() })) }),
        },
      },
    },
    async (request) => {
      const by = await requireRun(db, request);
      const allowed = await runSkills(db, request.params.id, by);
      if (!allowed) throw await refused(db, request.params.id, by);
      tagLog({ runId: request.params.id });
      // Not found either way: a run learns nothing of a skill it was not given.
      if (!allowed.has(request.params.skillId))
        throw new AppError('not_found', 'This run has no such skill');
      const files = await skillFilesOf(db, request.params.skillId);
      return {
        files: files.map(({ path, content }) => ({ path, content: content.toString('base64') })),
      };
    },
  );

  app.post(
    '/api/runs/:id/heartbeat',
    {
      schema: {
        summary: 'Keeps a run alive and tells the seat whether to stop',
        params: IdParams,
        response: { 200: HeartbeatResponse },
      },
    },
    async (request) => {
      const by = await requireRun(db, request);
      const result = await heartbeat(db, request.params.id, by);
      if (!result) throw await refused(db, request.params.id, by);
      tagLog({ runId: request.params.id });
      return result;
    },
  );

  app.post(
    '/api/runs/:id/finish',
    {
      schema: {
        summary: 'Ends a run with its summary, artifacts and usage',
        params: IdParams,
        body: FinishBody,
        response: { 200: FinishResponse },
      },
    },
    async (request) => {
      const by = await requireRun(db, request);
      const run = await finishRun(db, request.params.id, by, request.body);
      if (!run) throw await refused(db, request.params.id, by);
      tagLog({ runId: request.params.id });
      await notifyRunEnded(db, request.params.id)
        .then(async (ids) => [...ids, ...(await notifyBudget(db, request.params.id))])
        .then(jobs.filePush)
        .catch((error: unknown) =>
          request.log.warn({ err: error, runId: request.params.id }, 'the run notification failed'),
        );
      if (run.taskId) {
        const job = { step: 'comment', taskId: run.taskId, runId: request.params.id } as const;
        await tellJira(db, jobs.fileJira, job, request.log);
      }
      return { status: run.status };
    },
  );

  app.post(
    '/api/runs/:id/cancel',
    {
      schema: {
        summary: 'Cancels a queued run, or asks the seat to stop a running one',
        params: IdParams,
        response: { 200: z.object({ status: RunStatus, cancelRequested: z.boolean() }) },
      },
    },
    async (request) => cancelRun(db, request.params.id, (await requireUser(db, request)).id),
  );

  // What people read (read.ts). preClose runs before Fastify waits for requests in flight:
  // without it, shutdown would wait for every open stream to end.
  const closing = new AbortController();
  app.addHook('preClose', async () => closing.abort());

  app.get(
    '/api/runs',
    {
      onRequest: app.requireSession,
      schema: {
        summary: 'Runs the signed-in person may read, newest first',
        querystring: ListQuery,
        response: { 200: RunList },
      },
    },
    async (request) => listRuns(db, request.user, request.query),
  );

  app.get(
    '/api/runs/:id',
    {
      onRequest: app.requireSession,
      schema: {
        summary: 'A run with its artifacts and cost; an admin reads any',
        params: IdParams,
        querystring: ReadQuery,
        response: { 200: RunDetail },
      },
    },
    async (request) => getRun(db, request.user, request.params.id, request.query.all),
  );

  app.get(
    '/api/runs/:id/events',
    {
      onRequest: app.requireSession,
      schema: {
        summary: `The transcript of a run after a seq, at most ${EVENTS_PAGE} events`,
        params: IdParams,
        querystring: EventsQuery,
        response: { 200: EventPage },
      },
    },
    async (request) => {
      const { id } = request.params;
      await assertReadable(db, request.user, id, request.query.all);
      const events = await readEvents(db, id, request.query.after, EVENTS_PAGE + 1);
      const page = events.slice(0, EVENTS_PAGE);
      const more = events.length > EVENTS_PAGE;
      return { events: page, nextAfter: more ? (page.at(-1)?.seq ?? null) : null };
    },
  );

  app.get(
    '/api/runs/:id/stream',
    {
      onRequest: app.requireSession,
      schema: {
        summary: 'The transcript of a run as server-sent events, live until the run ends',
        params: IdParams,
        querystring: EventsQuery,
      },
    },
    async (request, reply) => {
      const { id } = request.params;
      // Refusals before the stream starts, as JSON like any other error.
      await assertReadable(db, request.user, id, request.query.all);
      reply.hijack();
      // What the hooks set stays: a session past half its life sends its new cookie here.
      for (const [name, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) reply.raw.setHeader(name, value);
      }
      reply.raw.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        // A proxy that buffers responses (nginx) would hold the events back.
        'x-accel-buffering': 'no',
      });
      const hungUp = new AbortController();
      reply.raw.once('close', () => hungUp.abort());
      const signal = AbortSignal.any([hungUp.signal, closing.signal]);
      try {
        await streamRun(db, id, request.query.after, sseWriter(reply.raw, signal), signal);
      } catch (error) {
        // A client that left mid-write is no error; a failed query is. Either way the stream
        // ends, and the client reconnects with the last seq it has.
        if (!signal.aborted)
          request.log.error({ err: withoutQueryParameters(error) }, 'run stream');
      }
      reply.raw.end();
    },
  );
};

/**
 * The hash of the request's run token. Whether it opens the run is checked by the statement
 * that acts on the run (service.ts, `live`), so the check and the change cannot drift apart.
 */
/**
 * Who reports the run: a person's place and a server seat by their seat's token, a person's
 * computer by the run's own token.
 */
async function requireRun(db: Db, request: FastifyRequest): Promise<RunReporter> {
  const token = bearerToken(request);
  if (!token) throw ended();
  const tokenHash = hashSecret(token);
  const [seat] = await db
    .select({ id: seats.id })
    .from(seats)
    .where(
      and(
        eq(seats.tokenHash, tokenHash),
        inArray(seats.kind, [...SEAT_REPORTED]),
        eq(seats.status, 'active'),
      ),
    );
  return seat ? { seatId: seat.id } : { tokenHash };
}
