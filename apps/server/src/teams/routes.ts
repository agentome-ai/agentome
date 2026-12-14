import type { Db } from '@agentome/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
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
        summary: 'Lists the teams whose leads the person may see',
        response: { 200: z.object({ teams: z.array(TeamSummary) }) },
      },
    },
    async (request) => ({ teams: await listTeams(db, request.user.id) }),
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
    { schema: { summary: 'One team', params: IdParams, response: { 200: TeamSummary } } },
    async (request) => teamFor(db, request.params.id, request.user.id),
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
          "The team's chat (beta), newest page first and oldest first within it: its messages and the comments in the tasks it started, and who is writing now",
        params: IdParams,
        querystring: ChatQuery,
        response: {
          200: z.object({
            team: z.object({
              id: z.uuid(),
              name: z.string(),
              lead: AgentKey,
              members: z.array(AgentKey),
            }),
            messages: z.array(ChatMessage),
            nextBefore: z.string().nullable(),
            typing: z.array(z.object({ agentId: z.uuid(), name: z.string() })),
          }),
        },
      },
    },
    async (request) => chatOf(db, request.params.id, request.user.id, request.query),
  );

  app.post(
    '/api/teams/:id/chat',
    {
      schema: {
        summary:
          "Writes to the team's chat (beta), to the team or with `to` to one of its agents: the lead reads it in a run, queued unless one is already going; refused while the chat is off",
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
};
