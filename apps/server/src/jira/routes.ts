import { type Db, eq, projectConnections } from '@agentome/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { CodeHostError } from '../code-host/errors.js';
import type { Config } from '../config.js';
import { connectionsKey } from '../connections/crypto.js';
import { ConnectionConfig } from '../connections/service.js';
import { AppError } from '../errors.js';
import { IdParams } from '../protocol.js';
import {
  accountsOf,
  askedOf,
  beginSignIn,
  clientOf,
  finishSignIn,
  JIRA_CALLBACK_PATH,
  pendingSignIn,
  signOut,
} from './oauth.js';

// A person's sign-in to the Jira connections that act as them: the owner of the
// connection's agent, whoever that is, admin or not. The tokens never leave the server.

const Account = z.object({
  connectionId: z.uuid(),
  project: z.object({ id: z.uuid(), name: z.string() }),
  agent: z.object({ id: z.uuid(), name: z.string() }),
  baseUrl: z.string(),
  projectKey: z.string(),
  signedIn: z.boolean(),
  accountLogin: z.string().nullable(),
});

export const jiraSignInRoutes: FastifyPluginAsyncZod<{
  db: Db;
  config: Config;
  fetchImpl?: typeof fetch;
}> = async (app, { db, config, fetchImpl }) => {
  const key = connectionsKey(config.secretKey);
  // The public address, not AGENTOME_OAUTH_RETURN_URL: that one is for authorization servers
  // that take only localhost, while Jira's link takes whatever its admin enters, and
  // only over HTTPS. So the callback always comes with the person's session.
  const redirectUri = new URL(JIRA_CALLBACK_PATH, config.publicUrl).toString();
  const accounts = (query: Record<string, string>) =>
    `/settings/jira?${new URLSearchParams(query).toString()}`;
  app.addHook('onRequest', app.requireSession);
  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
  });

  /** An OAuth connection that acts as this person, with its link's client. */
  async function mine(connectionId: string, userId: string) {
    const [row] = await db
      .select()
      .from(projectConnections)
      .where(eq(projectConnections.id, connectionId));
    const asked = row && (await askedOf(db, row.id));
    if (!row || row.kind !== 'jira' || asked?.userId !== userId) {
      throw new AppError('not_found', 'No Jira connection acts as you here');
    }
    const parsed = ConnectionConfig.parse({ kind: row.kind, ...row.config });
    if (parsed.kind !== 'jira' || parsed.auth !== 'oauth') {
      throw new AppError('validation_failed', 'This Jira connection signs in with a token');
    }
    return {
      name: `${parsed.projectKey} on ${new URL(parsed.baseUrl).host}`,
      client: clientOf(key, row, parsed),
    };
  }

  // For the admin's application link in Jira: the address Jira must send the browser back to.
  app.get(
    '/api/connections/jira/redirect-url',
    {
      onRequest: app.requireAdmin,
      schema: {
        summary: "The redirect URL for Jira's application link",
        response: { 200: z.object({ url: z.string() }) },
      },
    },
    () => ({ url: redirectUri }),
  );

  app.get(
    '/api/connections/jira/accounts',
    {
      schema: {
        summary: 'The Jira connections that act as the person, and whether they signed in',
        response: { 200: z.object({ accounts: z.array(Account) }) },
      },
    },
    async (request) => {
      const rows = await accountsOf(db, request.user.id);
      return {
        accounts: rows.map(({ config: stored, ...row }) => ({
          ...row,
          baseUrl: stored.baseUrl ?? '',
          projectKey: stored.projectKey ?? '',
        })),
      };
    },
  );

  app.post(
    '/api/connections/:id/sign-in',
    {
      schema: {
        summary: 'Starts the person’s OAuth sign-in to Jira: the address to open in the browser',
        params: IdParams,
        response: { 200: z.object({ url: z.string() }) },
      },
    },
    async (request) => {
      const { client } = await mine(request.params.id, request.user.id);
      return { url: await beginSignIn(db, key, client, request.user.id, redirectUri) };
    },
  );

  app.delete(
    '/api/connections/:id/sign-in',
    {
      schema: {
        summary: 'Signs the person out of Jira for a connection; it stops until they sign in',
        params: IdParams,
        response: { 204: z.null() },
      },
    },
    async (request, reply) => {
      await mine(request.params.id, request.user.id);
      await signOut(db, request.params.id, request.user.id);
      return reply.code(204).send(null);
    },
  );

  // Jira sends the browser here; it answers with a redirect to Jira accounts, which says how
  // the sign-in went.
  app.get(
    JIRA_CALLBACK_PATH,
    {
      schema: {
        summary: 'Where the browser comes back from a Jira sign-in',
        querystring: z.object({
          code: z.string().max(4000).optional(),
          state: z.string().max(200).optional(),
          error: z.string().max(200).optional(),
          error_description: z.string().max(500).optional(),
        }),
      },
    },
    async (request, reply) => {
      const back = (query: Record<string, string>) => reply.redirect(accounts(query));
      const { code, state, error, error_description: said } = request.query;
      if (!code || !state) return back({ jiraError: said ?? error ?? 'The sign-in was cancelled' });
      try {
        const pending = await pendingSignIn(db, state, request.user.id);
        const { name, client } = await mine(pending.connectionId, pending.userId);
        const login = await finishSignIn(db, key, client, pending, code, redirectUri, fetchImpl);
        return back({ jiraSignedIn: `${name} as ${login}` });
      } catch (caught) {
        if (caught instanceof AppError || caught instanceof CodeHostError) {
          return back({ jiraError: caught.message });
        }
        throw caught;
      }
    },
  );
};
