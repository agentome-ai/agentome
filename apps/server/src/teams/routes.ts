import type { Db } from '@agentome/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { browserOnly } from '../auth.js';
import { AppError } from '../errors.js';
import { IdParams } from '../protocol.js';
import {
  createTeam,
  deleteTeam,
  duplicateTeam,
  listTeams,
  NewTeam,
  TeamChanges,
  teamFor,
  TeamSummary,
  updateTeam,
} from './service.js';
import { requireRoomFor } from '../license/service.js';
import { ChatPost, chatOf, postToChat } from '../tasks/chat.js';
import { createTeamFromTemplate, FromTemplate, TeamTemplate, teamTemplates } from './templates.js';
import { exportTeam, importTeam, TeamFile, TeamImportResult } from './transfer.js';
import { fileName } from '../agents/transfer.js';

const AgentKey = z.object({ id: z.uuid(), key: z.string(), name: z.string() });

/**
 * A message of the team chat (beta): one written there, or a comment in the thread of a task it
 * started. A person's message says whether the lead's run read it yet.
 */
const ChatMessage = z.object({
  id: z.uuid(),
  kind: z.enum(['chat', 'comment']),
  author: z.object({ kind: z.enum(['person', 'agent']), id: z.uuid(), name: z.string() }),
  to: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  body: z.string(),
  createdAt: z.iso.datetime(),
  task: z.object({ id: z.uuid(), title: z.string(), status: z.string() }).nullable(),
  delivery: z.enum(['waiting', 'delivered']).nullable(),
  /** The lead reads it, also when it is to a member: one archived, or that its writer has no grant on. */
  forLead: z.boolean(),
});

const ChatQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  /** `nextBefore` of the previous page: its oldest message's createdAt and id. */
  before: z
    .string()
    .transform((value) => {
      const [at, id] = value.split('_');
      return { at, id };
    })
    .pipe(z.object({ at: z.iso.datetime({ offset: true }), id: z.uuid() }))
    .optional(),
});

/** /api/teams: teams of agents, put together, changed and copied whole. */
export const teamRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.addHook('onRequest', app.requireSession);

  app.get(
    '/api/teams',
    {
      schema: {
        summary:
          'Lists the teams whose leads the person has a grant on; every team with all=true, for admins',
        querystring: z.object({ all: z.stringbool().default(false) }),
        response: { 200: z.object({ teams: z.array(TeamSummary) }) },
      },
    },
    async (request) => {
      const { all } = request.query;
      if (all && request.user.role !== 'admin') {
        throw new AppError('forbidden', 'Only admins can list every team');
      }
      return { teams: await listTeams(db, request.user.id, { all }) };
    },
  );

  app.post(
    '/api/teams',
    {
      schema: {
        summary:
          "Creates a team: its lead, whose runs it works in, and members from the lead's owner's active agents; an agent leads one team at most",
        body: NewTeam,
        response: { 201: TeamSummary },
      },
    },
    async (request, reply) => {
      await requireRoomFor(db, 'teams');
      return reply.code(201).send(await createTeam(db, request.user.id, request.body));
    },
  );

  app.get(
    '/api/teams/templates',
    {
      schema: {
        summary:
          "The platform's team templates: a lead and members named by role template, and their steps",
        response: { 200: z.object({ templates: z.array(TeamTemplate) }) },
      },
    },
    () => ({ templates: teamTemplates }),
  );

  app.post(
    '/api/teams/from-template',
    {
      schema: {
        summary:
          "Creates a team template's agents from their role templates, owned by the person, and their team in manual mode; named as the template unless a name is given",
        body: FromTemplate,
        response: { 201: TeamSummary },
      },
    },
    async (request, reply) =>
      reply.code(201).send(await createTeamFromTemplate(db, request.user.id, request.body)),
  );

  app.get(
    '/api/teams/:id',
    {
      schema: {
        summary: 'One team; an admin reads any',
        params: IdParams,
        response: { 200: TeamSummary },
      },
    },
    async (request) =>
      teamFor(db, request.params.id, request.user.id, request.user.role === 'admin'),
  );

  app.patch(
    '/api/teams/:id',
    {
      schema: {
        summary:
          'Renames a team, or gives it another lead, mode, steps or members (all of them, in order: add an agent by sending the list with it)',
        params: IdParams,
        body: TeamChanges,
        response: { 200: TeamSummary },
      },
    },
    async (request) => updateTeam(db, request.params.id, request.user.id, request.body),
  );

  app.delete(
    '/api/teams/:id',
    {
      schema: {
        summary: 'Removes a team; its agents stay',
        params: IdParams,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      await deleteTeam(db, request.params.id, request.user.id);
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/api/teams/:id/chat',
    {
      schema: {
        summary:
          "The team's chat (beta), newest page first and oldest first within it: its messages and the comments in the tasks it started, who is writing now, whose last answer failed, and what the answers cost this month; an admin reads any team's",
        params: IdParams,
        querystring: ChatQuery,
        response: {
          200: z.object({
            team: z.object({
              id: z.uuid(),
              name: z.string(),
              owner: z.object({ id: z.uuid(), name: z.string() }),
              /** False for an admin reading someone else's chat: they cannot write in it. */
              canEdit: z.boolean(),
              lead: AgentKey,
              members: z.array(AgentKey),
            }),
            messages: z.array(ChatMessage),
            nextBefore: z.string().nullable(),
            typing: z.array(z.object({ agentId: z.uuid(), name: z.string() })),
            /** Agents whose last answer failed, with its run, which says why, to who may see it. */
            failed: z.array(
              z.object({ agentId: z.uuid(), name: z.string(), runId: z.uuid().nullable() }),
            ),
            /** The answers going now that this person may cancel, as their agent's owner. */
            stoppable: z.array(z.object({ agentId: z.uuid(), name: z.string(), runId: z.uuid() })),
            /** What the chat's answers cost this month, in dollars, apart from tasks. */
            spentThisMonth: z.number(),
          }),
        },
      },
    },
    async (request) =>
      chatOf(db, request.params.id, request.user.id, request.query, request.user.role === 'admin'),
  );

  app.post(
    '/api/teams/:id/chat',
    {
      schema: {
        summary:
          "Writes to the team's chat (beta), to the team or with `to` to one of its agents: that agent, or the lead when it is to nobody, answers there, also while it works on a task; refused while the chat is off",
        params: IdParams,
        body: ChatPost,
        response: { 201: z.object({ message: ChatMessage }) },
      },
    },
    async (request, reply) =>
      reply.code(201).send({
        message: await postToChat(db, request.params.id, request.user.id, request.body),
      }),
  );

  app.post(
    '/api/teams/:id/duplicate',
    {
      schema: {
        summary:
          'Copies a team, named "<name> (copy)", with copies of its agents owned by the person copying: their configuration, not their memory, tasks or runs',
        params: IdParams,
        response: { 201: TeamSummary },
      },
    },
    async (request, reply) => {
      await requireRoomFor(db, 'teams');
      return reply.code(201).send(await duplicateTeam(db, request.params.id, request.user));
    },
  );

  app.get(
    '/api/teams/:id/export',
    {
      schema: {
        summary:
          'The team as a JSON file: its lead and active members as agent files, its mode and steps; no ids, grants or secrets',
        params: IdParams,
        response: { 200: TeamFile },
      },
    },
    async (request, reply) => {
      const file = await exportTeam(db, request.params.id, request.user.id);
      reply.header(
        'content-disposition',
        `attachment; filename="${fileName(file.team.name, 'team')}"`,
      );
      return file;
    },
  );

  app.post(
    '/api/teams/import',
    {
      // Eleven agents of up to fifty skills each; the agent import's limit holds one.
      bodyLimit: 16 * 1024 * 1024,
      schema: {
        summary:
          "New agents of the person from a team file, with the file's tool policies, and the team they make; in the browser only",
        body: TeamFile,
        response: { 201: TeamImportResult },
      },
    },
    async (request, reply) => {
      // Unlike an agent's file, a team's sets its tools to run without asking.
      browserOnly(request);
      return reply.code(201).send(await importTeam(db, request.user.id, request.body));
    },
  );
};
