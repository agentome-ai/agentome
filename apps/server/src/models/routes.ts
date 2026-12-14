import type { Db } from '@agentome/db';
import { ModelConnectionKind } from '@agentome/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { browserOnly } from '../auth.js';
import type { Config } from '../config.js';
import { connectionsKey } from '../connections/crypto.js';
import type { FetchLike } from '../mcp/remote.js';
import { IdParams } from '../protocol.js';
import { serverSeatUp } from '../runs/read.js';
import {
  ApiKey,
  BaseUrl,
  checkModelConnection,
  createModelConnection,
  deleteModelConnection,
  listModelConnections,
  Name,
  updateModelConnection,
} from './connections.js';

// Admin → Models: an admin's, as code-host connections are; no answer carries the key.

const Iso = z.iso.datetime();
export const ModelConnection = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: ModelConnectionKind,
  baseUrl: z.string(),
  models: z.array(
    z.object({
      id: z.string(),
      /** The engine of the model's own vendor: Claude Code for Claude's, Codex for the rest. */
      engine: z.enum(['claude-code', 'codex']),
      /** The engines that can run it here: both for every model of a gateway. */
      engines: z.array(z.enum(['claude-code', 'codex'])),
    }),
  ),
  checkedAt: Iso.nullable(),
  createdAt: Iso,
});

export const modelConnectionRoutes: FastifyPluginAsyncZod<{
  db: Db;
  config: Config;
  fetchImpl?: FetchLike;
}> = async (app, { db, config, fetchImpl }) => {
  const key = connectionsKey(config.secretKey);
  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.get(
    '/api/model-connections',
    {
      onRequest: app.requireAdmin,
      schema: {
        summary: 'Every model connection, by name, with the models of its last check',
        response: { 200: z.object({ connections: z.array(ModelConnection) }) },
      },
    },
    async () => ({ connections: await listModelConnections(db) }),
  );

  // For everyone who sets an agent to work on the server: names and models, never an address or
  // a key, which stay an admin's.
  app.get(
    '/api/models',
    {
      onRequest: app.requireSession,
      schema: {
        summary: 'The models agents may work with on the server, by connection',
        response: {
          200: z.object({
            connections: z.array(
              ModelConnection.pick({ id: true, name: true, kind: true, models: true }),
            ),
            /** Whether a server seat is up to take the runs of agents that work by themselves. */
            serverSeat: z.boolean(),
          }),
        },
      },
    },
    async () => ({
      connections: (await listModelConnections(db)).map(({ id, name, kind, models }) => ({
        id,
        name,
        kind,
        models,
      })),
      serverSeat: await serverSeatUp(db),
    }),
  );

  app.post(
    '/api/model-connections',
    {
      onRequest: app.requireAdmin,
      schema: {
        summary: 'Adds a model connection once its key lists its models',
        body: z.object({
          name: Name,
          kind: ModelConnectionKind,
          // Anthropic's and OpenAI's own unless given; a gateway's is always given.
          baseUrl: BaseUrl.optional(),
          key: ApiKey,
        }),
        response: { 201: ModelConnection },
      },
    },
    async (request, reply) => {
      // A key comes in through the browser's session only, never a token's.
      browserOnly(request);
      const view = await createModelConnection(db, key, request.user.id, request.body, fetchImpl);
      return reply.code(201).send(view);
    },
  );

  app.patch(
    '/api/model-connections/:id',
    {
      onRequest: app.requireAdmin,
      schema: {
        summary: 'Renames a model connection, or changes its address or key',
        params: IdParams,
        body: z.object({
          name: Name.optional(),
          baseUrl: BaseUrl.optional(),
          key: ApiKey.optional(),
        }),
        response: { 200: ModelConnection },
      },
    },
    (request) => {
      browserOnly(request);
      return updateModelConnection(db, key, request.params.id, request.body, fetchImpl);
    },
  );

  app.post(
    '/api/model-connections/:id/check',
    {
      onRequest: app.requireAdmin,
      schema: {
        summary: 'Reads the models of a connection again',
        params: IdParams,
        response: { 200: ModelConnection },
      },
    },
    (request) => checkModelConnection(db, key, request.params.id, fetchImpl),
  );

  app.delete(
    '/api/model-connections/:id',
    {
      onRequest: app.requireAdmin,
      schema: { summary: 'Removes a model connection and its key', params: IdParams },
    },
    async (request, reply) => {
      await deleteModelConnection(db, request.params.id);
      return reply.code(204).send();
    },
  );
};
