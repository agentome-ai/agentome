import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

// Which of the person's agents use which skill and which MCP server (GET /api/library/usage),
// for the "Used by" of the Skills and Tools lists and their filter.

export type LibraryUsage = {
  agents: {
    id: string;
    name: string;
    skills: { name: string; ownerId: string | null }[];
    servers: string[];
  }[];
};

/** The usage, or undefined until it is read or if it cannot be: the lists then show none. */
export function useLibraryUsage(): { usage: LibraryUsage | undefined; reload: () => void } {
  const [usage, setUsage] = useState<LibraryUsage>();
  const reload = useCallback(() => {
    api<LibraryUsage>('/api/library/usage').then(setUsage, () => undefined);
  }, []);
  useEffect(reload, [reload]);
  return { usage, reload };
}

/** The agents that have a skill, at any version of it: a skill is its name and its author. */
export const skillHolders = (
  usage: LibraryUsage | undefined,
  skill: { name: string; owner: { id: string } | null },
) =>
  usage?.agents.filter((agent) =>
    agent.skills.some(
      (held) => held.name === skill.name && held.ownerId === (skill.owner?.id ?? null),
    ),
  );

export const serverHolders = (usage: LibraryUsage | undefined, id: string) =>
  usage?.agents.filter((agent) => agent.servers.includes(id));

/** "Used by 2 agents", "Used by no agent", or nothing before the usage is known. */
export function usedByNote(holders: { name: string }[] | undefined): string | undefined {
  if (!holders) return undefined;
  if (holders.length === 0) return 'Used by no agent';
  if (holders.length === 1) return `Used by ${holders[0]?.name}`;
  return `Used by ${holders.length} agents`;
}

/** The value of the Used by filter: any, none, or an agent's id. */
export function usedByMatches(filter: string, holders: { id: string }[] | undefined): boolean {
  if (filter === 'any' || !holders) return true;
  if (filter === 'none') return holders.length === 0;
  return holders.some((agent) => agent.id === filter);
}

/** The options of the Used by filter. */
export const usedByOptions = (usage: LibraryUsage) => [
  { value: 'any', label: 'Any agent' },
  { value: 'none', label: 'Not used by any agent' },
  ...usage.agents.map((agent) => ({ value: agent.id, label: `Used by ${agent.name}` })),
];
