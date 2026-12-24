import type { Db } from '@agentome/db';
import { PROPOSE_INSTRUCTIONS } from '@agentome/shared';
import { z } from 'zod';
import { agentFor } from '../agents/service.js';
import { TeamBody } from '../agents/team.js';
import { AgentFileV2, checkSkills, exportAgent, importAgent } from '../agents/transfer.js';
import { AppError } from '../errors.js';
import { requireEnterprise, requireRoomFor } from '../license/service.js';
import { createTeam, teamFor, TeamSummary, updateTeam } from './service.js';

// A team as a file: its agents as agent files do them, the lead first, and the team around them.
// Ids belong to the install a team was made in, so a step names its members by their place in
// `agents`. Unlike an agent's file, a team's import keeps the tool policies: the owner decided
// that a team arrives working as it was set, its lead's `team_step` gate included.

const Note = TeamBody.shape.steps.element.shape.note;

export const TeamFile = z.object({
  format: z.literal('agentome/team@1'),
  team: z.object({
    name: z.string().trim().min(1).max(100),
    mode: z.enum(['auto', 'manual']),
    chatEnabled: z.boolean().default(false),
    /** Members by their index in `agents`: 1 is the first member, as 0 is the lead. */
    steps: z
      .array(z.object({ agents: z.array(z.int().min(1).max(10)).min(1).max(10), note: Note }))
      .max(10),
  }),
  /** The lead, then the members in the team's order. */
  agents: z.array(AgentFileV2.shape.agent).min(1).max(11),
  source: AgentFileV2.shape.source,
});
type TeamFile = z.infer<typeof TeamFile>;

export const TeamImportResult = z.object({
  team: TeamSummary,
  skills: z.array(z.object({ name: z.string(), version: z.int(), added: z.boolean() })),
  missingServers: z.array(z.string()),
  /** The tools the file allows without asking, by agent: what the importer takes on. */
  allowed: z.array(z.object({ agent: z.string(), tool: z.string() })),
});

/** The team as a file: its lead and active members, with the steps by their places. */
export async function exportTeam(db: Db, id: string, userId: string): Promise<TeamFile> {
  const team = await teamFor(db, id, userId);
  // An archived member stays behind, as Duplicate leaves it; its steps go on without it.
  const members = team.members.filter((member) => member.status === 'active');
  const order = [team.lead, ...members].map((agent) => agent.id);
  const agents = [];
  for (const agentId of order) {
    agents.push((await exportAgent(db, await agentFor(db, agentId, userId))).agent);
  }
  return {
    format: 'agentome/team@1',
    team: {
      name: team.name,
      mode: team.mode,
      chatEnabled: team.chatEnabled,
      steps: team.steps
        .map((step) => ({
          note: step.note,
          agents: step.agents.map((agentId) => order.indexOf(agentId)).filter((at) => at > 0),
        }))
        .filter((step) => step.agents.length > 0),
    },
    agents,
  };
}

/**
 * New agents of the person from a team file and the team they make. Everything that can refuse is
 * checked before the first agent is made: room on Free, budgets, the steps and every skill.
 */
export async function importTeam(db: Db, userId: string, file: TeamFile) {
  const { team, agents } = file;
  if (team.steps.some((step) => step.agents.some((at) => at >= agents.length))) {
    throw new AppError('validation_failed', 'A step names an agent the file does not have');
  }
  await requireRoomFor(db, 'agents', agents.length);
  await requireRoomFor(db, 'teams');
  if (agents.some((agent) => agent.budget?.usdPerMonth != null)) {
    await requireEnterprise(db, 'budgets');
  }
  for (const agent of agents) checkSkills(agent);

  const made = [];
  for (const agent of agents) {
    made.push(
      await importAgent(db, userId, { format: 'agentome/agent@2', agent }, { policies: true }),
    );
  }
  const ids = made.map((result) => result.agent.id);
  const created = await createTeam(db, userId, {
    name: team.name,
    leadId: ids[0] ?? '',
    mode: team.mode,
    members: ids.slice(1),
    steps: team.steps.map((step) => ({
      note: step.note,
      agents: step.agents.map((at) => ids[at] ?? ''),
    })),
  });
  // createTeam leaves the chat off, as a new team starts.
  const summary = team.chatEnabled
    ? await updateTeam(db, created.id, userId, { chatEnabled: true })
    : created;

  const skills = new Map<string, { name: string; version: number; added: boolean }>();
  for (const skill of made.flatMap((result) => result.skills)) {
    const key = `${skill.name}@${skill.version}`;
    skills.set(key, { ...skill, added: skill.added || (skills.get(key)?.added ?? false) });
  }
  return {
    team: summary,
    skills: [...skills.values()],
    missingServers: [...new Set(made.flatMap((result) => result.missingServers))],
    allowed: agents.flatMap((agent) =>
      agent.tools
        // New instructions are asked about whatever a policy says (mcp/policy.ts).
        .filter((tool) => tool.policy === 'allow' && tool.name !== PROPOSE_INSTRUCTIONS)
        .map((tool) => ({ agent: agent.name, tool: tool.name })),
    ),
  };
}
