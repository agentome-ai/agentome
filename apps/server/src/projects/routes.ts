import {
  agentStatusEnum,
  type Db,
  logEntries,
  projectIntakeEnum,
  projectNetworkModeEnum,
  runs,
  sql,
  tasks,
} from '@agentome/db';
import { ConnectionKind, RunStatus } from '@agentome/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { IdParams } from '../protocol.js';
import { repositoryProblem } from '../routes/tasks.js';
import { HostPattern, Name, Text } from '../routes/validators.js';
import { browserOnly } from '../auth.js';
import { AppError } from '../errors.js';
import { hostAllowed, projectHosts } from '../places/egress.js';
import { agentFor } from '../agents/service.js';
import {
  assignAgent,
  createProject,
  deleteProject,
  listProjects,
  projectView,
  requireOwnTeam,
  requireProjectEditor,
  unassignAgent,
  updateProject,
} from './service.js';
import { requireEnterprise } from '../license/service.js';
import { ServiceSpec } from './devcontainer.js';
import { approveEnvironment, readProjectEnvironment, type Registries } from './environment.js';

const Iso = z.iso.datetime();
const Markdown = Text(100_000);
// The same URL twice, or once with a slash at the end, is one repository.
const Repositories = z
  .array(
    z
      .url({ protocol: /^https?$/ })
      .max(500)
      .transform((url) => url.replace(/\/+$/, ''))
      .refine((url) => !repositoryProblem(url), {
        message: 'Remove the user name and password from the URL',
      }),
  )
  .max(20)
  .transform((urls) => [...new Set(urls)]);
const ProjectSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  agentCount: z.int(),
  connectionCount: z.int(),
  createdBy: z.uuid(),
  createdAt: Iso,
});
// The week of the runs of the project's tasks: the dashboard's card and the project's page.
const ProjectWeek = z.object({
  runs: z.int(),
  ended: z.int(),
  done: z.int(),
  medianSeconds: z.int().nullable(),
  usd: z.string().nullable(),
  daily: z.array(z.int()),
});
const ProjectListItem = ProjectSummary.extend({
  team: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  week: ProjectWeek,
  lastRun: z
    .object({
      id: z.uuid(),
      status: RunStatus,
      at: Iso,
      agent: z.object({ id: z.uuid(), name: z.string() }),
      task: z.object({ id: z.uuid(), title: z.string() }),
    })
    .nullable(),
});
const ProjectView = ProjectSummary.extend({
  // Who takes the project's tasks, and whether its lead takes a new one at once.
  team: z
    .object({ id: z.uuid(), name: z.string(), lead: z.object({ id: z.uuid(), name: z.string() }) })
    .nullable(),
  intake: z.enum(projectIntakeEnum.enumValues),
  budget: z.object({ usdPerMonth: z.number().nullable(), usdThisMonth: z.number() }),
  // What its code hosts' webhooks start.
  triggers: z.object({
    onPipelineFailed: z.boolean(),
    onReview: z.boolean(),
    reviewer: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  }),
  description: z.string(),
  goals: z.string(),
  // The first is the main one: what a task gets when nobody names another.
  repositories: z.array(z.string()),
  // What a run in a place on the server may reach past Agentome and the model vendors.
  allowedHosts: z.array(z.string()),
  // What it reaches besides those hosts: nothing more, public registries and code hosts, or any
  // public host.
  networkMode: z.enum(projectNetworkModeEnum.enumValues),
  // What its main repository's devcontainer asks to run next to an agent in a place.
  environment: z
    .object({
      repository: z.string(),
      devcontainer: z.string().nullable(),
      services: z.array(ServiceSpec),
      problems: z.array(z.string()),
      readAt: Iso,
      hash: z.string(),
      // Whether an admin let this list of services run.
      approved: z.boolean(),
    })
    .nullable(),
  agents: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      roleTitle: z.string(),
      status: z.enum(agentStatusEnum.enumValues),
      // The project's team's lead or under it.
      inTeam: z.boolean(),
    }),
  ),
  connections: z.array(
    z.object({
      id: z.uuid(),
      kind: ConnectionKind,
      host: z.string(),
      namespace: z.string(),
      accountLogin: z.string().nullable(),
      // Whose token it is: one agent's, or every agent's of the project (null).
      agentName: z.string().nullable(),
    }),
  ),
  week: ProjectWeek,
});
const Membership = z.object({ id: z.uuid(), agentId: z.uuid() });

export const projectRoutes: FastifyPluginAsyncZod<{
  db: Db;
  key: Buffer;
  images: Registries;
}> = async (app, { db, key, images }) => {
  app.get(
    '/api/projects',
    {
      onRequest: app.requireSession,
      schema: {
        summary: 'Every project, newest first',
        response: { 200: z.object({ projects: z.array(ProjectListItem) }) },
      },
    },
    async () => ({ projects: await listProjects(db) }),
  );

  app.post(
    '/api/projects',
    {
      onRequest: app.requireSession,
      schema: {
        summary: 'Creates a project',
        body: z.object({
          name: Name,
          description: Markdown.default(''),
          goals: Markdown.default(''),
        }),
        response: { 201: ProjectView },
      },
    },
    async (request, reply) => {
      const view = await createProject(db, request.user.id, request.body);
      return reply.code(201).send(view);
    },
  );

  app.get(
    '/api/projects/:id',
    {
      onRequest: app.requireSession,
      schema: {
        summary: 'A project with its agents and connections',
        params: IdParams,
        response: { 200: ProjectView },
      },
    },
    (request) => projectView(db, request.params.id),
  );

  app.patch(
    '/api/projects/:id',
    {
      onRequest: app.requireSession,
      schema: {
        summary:
          "Changes a project. repositories replaces the list, main one first; each must fall under a code-host connection of the project. teamId names the team that takes the project's tasks (its agents join the project); intake auto has its lead take a new task at once; allowedHosts (an admin's) are what its runs in places on the server may reach; networkMode (an admin's) adds to them nothing (closed), public package registries and code hosts (development) or any public host (open)",
        params: IdParams,
        body: z.object({
          name: Name.optional(),
          description: Markdown.optional(),
          goals: Markdown.optional(),
          repositories: Repositories.optional(),
          // The hosts a run in a place on the server may reach: names, *.suffix or IPv4. An admin's.
          allowedHosts: z.array(HostPattern).max(100).optional(),
          networkMode: z.enum(projectNetworkModeEnum.enumValues).optional(),
          teamId: z.uuid().nullable().optional(),
          intake: z.enum(projectIntakeEnum.enumValues).optional(),
          // What the runs of its tasks may cost in a calendar month; null is no limit.
          usdPerMonth: z.number().positive().max(1_000_000).nullable().optional(),
          // A failed pipeline or a review of an agent's change request runs its task again;
          // reviewerAgentId reviews the change requests people open.
          onPipelineFailed: z.boolean().optional(),
          onReview: z.boolean().optional(),
          reviewerAgentId: z.uuid().nullable().optional(),
        }),
        response: { 200: ProjectView },
      },
    },
    async (request) => {
      await requireProjectEditor(db, request.params.id, request.user);
      // The hosts open the company's network to the agents: an admin's call, like connections.
      const network =
        request.body.allowedHosts !== undefined || request.body.networkMode !== undefined;
      if (network && request.user.role !== 'admin') {
        throw new AppError('forbidden', 'Only an admin changes what a project’s runs may reach');
      }
      // In the browser only: a token, an assistant's say, could be led by text a repository
      // wrote to open the company's network.
      if (network) browserOnly(request);
      if (request.body.usdPerMonth != null) await requireEnterprise(db, 'budgets');
      if (request.body.teamId) await requireOwnTeam(db, request.body.teamId, request.user);
      // A person names only their own agent as the reviewer, as they put only their own on it.
      if (request.body.reviewerAgentId && request.user.role !== 'admin') {
        await agentFor(db, request.body.reviewerAgentId, request.user.id);
      }
      const changed = await updateProject(db, request.params.id, request.body);
      // Another main repository may ask for other services.
      if (request.body.repositories === undefined) return changed;
      await readProjectEnvironment(db, key, request.params.id, images);
      return projectView(db, request.params.id);
    },
  );

  // What the project's runs in places asked for and the egress proxy refused, lately: for an
  // admin to allow at once, rather than read it out of the log. Hosts it allows now are left out.
  app.get(
    '/api/projects/:id/refused-hosts',
    {
      onRequest: app.requireSession,
      schema: {
        summary:
          "The hosts the project's runs in places asked for in the last 7 days and were refused, newest first; an admin's",
        params: IdParams,
        response: {
          200: z.object({
            hosts: z.array(
              z.object({
                host: z.string(),
                port: z.number(),
                count: z.number(),
                lastAt: z.iso.datetime(),
              }),
            ),
          }),
        },
      },
    },
    async (request) => {
      if (request.user.role !== 'admin') {
        throw new AppError('forbidden', 'Only an admin sees the hosts a project was refused');
      }
      const project = await projectView(db, request.params.id);
      const found = await db.execute<{
        host: string;
        port: number;
        count: number;
        last_at: string;
        listed: boolean;
      }>(
        sql`select l.context->>'host' as host, coalesce((l.context->>'port')::int, 443) as port,
                   sum(coalesce((l.context->>'count')::int, 1))::int as count,
                   max(l.at) as last_at,
                   bool_and(coalesce(l.context->>'reason', 'not-listed') = 'not-listed') as listed
              from ${logEntries} l
              join ${runs} r on r.id = l.run_id
              join ${tasks} t on t.id = r.task_id
             where t.project_id = ${request.params.id}
               and l.message like 'a place was refused %'
               and l.at > now() - interval '7 days'
               and l.context->>'host' is not null
             group by 1, 2
             order by max(l.at) desc
             limit 50`,
      );
      return {
        hosts: found
          .filter(
            (row) =>
              // Refused for its address or its TLS, it stays: its name was let out, and only an
              // exact host reaches the company's own addresses.
              !row.listed ||
              !hostAllowed(
                row.host,
                row.port,
                projectHosts(project.networkMode, project.allowedHosts),
              ),
          )
          .map((row) => ({
            host: row.host,
            port: row.port,
            count: row.count,
            lastAt: new Date(row.last_at).toISOString(),
          })),
      };
    },
  );

  app.post(
    '/api/projects/:id/environment',
    {
      onRequest: app.requireSession,
      schema: {
        summary:
          "Reads the services the project's main repository asks for in its devcontainer (.devcontainer/devcontainer.json and the compose files it names) from its default branch. Only services that run an image as it is come through; what is left out is in problems. A changed list needs an admin's approval before places run it",
        params: IdParams,
        response: { 200: ProjectView },
      },
    },
    async (request) => {
      await requireProjectEditor(db, request.params.id, request.user);
      await readProjectEnvironment(db, key, request.params.id, images);
      return projectView(db, request.params.id);
    },
  );

  app.post(
    '/api/projects/:id/environment/approve',
    {
      onRequest: app.requireAdmin,
      schema: {
        summary:
          "Lets the project's services run in people's places on the server: give the hash of the list you read, which is refused if the list has changed since. The images are the repository's, run on the company's server",
        params: IdParams,
        body: z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/) }),
        response: { 200: ProjectView },
      },
    },
    async (request) => {
      // In the browser only: the images run on the company's server, and the list is the
      // repository's words, which could lead an assistant holding a token to approve it.
      browserOnly(request);
      await approveEnvironment(db, request.params.id, request.body.hash);
      return projectView(db, request.params.id);
    },
  );

  // A project is how an agent reaches the installation's host tokens: a person puts
  // only their own agents, and only on a project of their own, whose connections an admin made.
  app.delete(
    '/api/projects/:id',
    {
      onRequest: app.requireSession,
      schema: {
        summary:
          'Deletes a project with its connections, knowledge and assignments; its tasks stay',
        params: IdParams,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      await requireProjectEditor(db, request.params.id, request.user);
      await deleteProject(db, request.params.id);
      return reply.code(204).send(null);
    },
  );

  app.put(
    '/api/projects/:id/agents/:agentId',
    {
      onRequest: app.requireSession,
      schema: { summary: 'Assigns an agent to a project', params: Membership },
    },
    async (request, reply) => {
      const { id, agentId } = request.params;
      await requireProjectEditor(db, id, request.user);
      if (request.user.role !== 'admin') await agentFor(db, agentId, request.user.id);
      await assignAgent(db, id, agentId);
      return reply.code(204).send();
    },
  );

  app.delete(
    '/api/projects/:id/agents/:agentId',
    {
      onRequest: app.requireSession,
      schema: { summary: 'Takes an agent off a project', params: Membership },
    },
    async (request, reply) => {
      const { id, agentId } = request.params;
      await requireProjectEditor(db, id, request.user);
      await unassignAgent(db, id, agentId);
      return reply.code(204).send();
    },
  );
};
