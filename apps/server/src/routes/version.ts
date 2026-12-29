import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Config } from '../config.js';

// What Admin shows as the installation's version, and when its browser looks for a newer
// release. The server itself asks nobody: an installation behind a VPN only misses the line.

export const versionRoutes: FastifyPluginAsyncZod<{
  config: Pick<Config, 'build' | 'updateCheck'>;
}> = async (app, { config }) => {
  app.get(
    '/api/admin/version',
    {
      onRequest: app.requireAdmin,
      schema: {
        summary:
          'The release and commit this server was built from, null for a development build, and when Admin looks for a newer release',
        response: {
          200: z.object({
            version: z.string().nullable(),
            commit: z.string().nullable(),
            updateCheck: z.enum(['asked', 'daily', 'off']),
          }),
        },
      },
    },
    async () => ({ ...config.build, updateCheck: config.updateCheck }),
  );
};
