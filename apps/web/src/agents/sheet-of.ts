import { isOnline } from '../admin/seats-data';
import type { AgentSheetProps } from '../agent-sheet/agent-sheet';
import { formatDate, timeAgo } from '../api';
import type { Agent } from './agents-data';

/** The agent as saved, as its sheet shows it; the editor lays its draft over this. */
export function sheetOf(agent: Agent): AgentSheetProps {
  const { seat } = agent;
  return {
    id: agent.id.slice(0, 8),
    name: agent.name,
    roleTitle: agent.roleTitle,
    owner: agent.owner.name,
    since: formatDate(agent.createdAt),
    template: agent.template,
    lastRun: agent.lastRun && { status: agent.lastRun.status, when: timeAgo(agent.lastRun.at) },
    // A server agent runs on the server seat, whatever its owner's computer is doing.
    seat:
      agent.runsOn === 'server'
        ? {
            name: `Server, ${agent.modelConnection?.name ?? 'no model connection'}`,
            state: agent.modelConnection ? 'ready' : 'offline',
          }
        : seat && {
            name: seat.name,
            state: seat.busy
              ? 'busy'
              : isOnline({ status: 'active', lastSeenAt: seat.lastSeenAt })
                ? 'ready'
                : 'offline',
          },
    projects: agent.projects.map((project) => ({
      name: project.name,
      host: project.hosts[0],
      repository: project.name,
    })),
    connectors: [...new Set(agent.tools.map((tool) => tool.connector))].map((name) => ({
      name,
      tools: agent.tools
        .filter((tool) => tool.connector === name)
        .map((tool) => ({ action: tool.title, policy: tool.policy })),
    })),
    people: agent.people.map(({ name, level, validFrom, validUntil }) => ({
      name,
      level,
      ...(validFrom && { from: formatDate(validFrom) }),
      ...(validUntil && { until: formatDate(validUntil) }),
    })),
    budget: agent.budget?.usdPerMonth ?? null,
    spend: agent.spend.usdThisMonth > 0 ? { month: agent.spend.usdThisMonth, perTask: null } : null,
    skills: agent.skills,
    memoryDocuments: agent.memoryDocuments,
    archived: agent.status === 'archived',
  };
}
