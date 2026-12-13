import { agents, and, catalogItems, type Db, eq, inArray } from '@agentome/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { grantedTo } from '../agents/service.js';

// Which of the person's agents use which skill and which MCP server, in one call: the Skills and
// Tools pages show it beside each item and filter by it. The page of one item asks the same of
// that item alone (/api/library/skills/:id/agents, /api/library/mcp/:id/agents).

const Usage = z.object({
  agents: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      /**
       * A skill by its name and author, not its row: an agent keeps the version it was given,
       * and every version of one author's skill is the same skill on the Skills page.
       */
      skills: z.array(z.object({ name: z.string(), ownerId: z.uuid().nullable() })),
      /** The MCP servers the agent has, by id. */
      servers: z.array(z.uuid()),
    }),
  ),
});

const idOf = (held: unknown, key: 'id' | 'server'): string | null => {
  if (typeof held !== 'object' || held === null) return null;
  const value = (held as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
};

export async function libraryUsage(db: Db, userId: string): Promise<z.infer<typeof Usage>> {
  const rows = await db
    .select({ id: agents.id, name: agents.name, skills: agents.skills, tools: agents.tools })
    .from(agents)
    .where(and(grantedTo(userId), eq(agents.status, 'active')))
    .orderBy(agents.name);
  const skillIds = [
    ...new Set(rows.flatMap((row) => row.skills.map((held) => idOf(held, 'id')))),
  ].filter((id): id is string => id !== null && z.uuid().safeParse(id).success);
  const skills =
    skillIds.length === 0
      ? []
      : await db
          .select({
            id: catalogItems.id,
            name: catalogItems.name,
            ownerId: catalogItems.ownerUserId,
          })
          .from(catalogItems)
          .where(and(eq(catalogItems.kind, 'skill'), inArray(catalogItems.id, skillIds)));
  const skillById = new Map(skills.map((skill) => [skill.id, skill]));
  return {
    agents: rows.map((row) => {
      const held = row.skills
        .map((item) => skillById.get(idOf(item, 'id') ?? ''))
        .filter((skill) => skill !== undefined);
      const servers = (Array.isArray(row.tools) ? row.tools : [])
        .map((item) => idOf(item, 'server'))
        .filter((id): id is string => id !== null && z.uuid().safeParse(id).success);
      return {
        id: row.id,
        name: row.name,
        skills: held.map((skill) => ({ name: skill.name, ownerId: skill.ownerId })),
        servers: [...new Set(servers)],
      };
    }),
  };
}

export const libraryUsageRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.addHook('onRequest', app.requireSession);

  app.get(
    '/api/library/usage',
    {
      schema: {
        summary: "Which of the person's agents have which skill and which MCP server",
        response: { 200: Usage },
      },
    },
    async (request) => libraryUsage(db, request.user.id),
  );
};
