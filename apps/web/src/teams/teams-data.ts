// The teams API as the pages read it.

export type AgentRef = {
  id: string;
  name: string;
  roleTitle: string;
  status: 'active' | 'archived';
};

export type TeamMode = 'auto' | 'manual';
export type TeamStep = { agents: string[]; note: string };

export type TeamSummary = {
  id: string;
  name: string;
  mode: TeamMode;
  lead: AgentRef;
  /** Whose team it is: its lead's owner. */
  owner: { id: string; name: string };
  /** False for an admin reading someone else's team; absent from an older server. */
  canEdit?: boolean;
  members: AgentRef[];
  steps: TeamStep[];
  /** Team chat (beta): people write requests to the team in its chat. */
  chatEnabled: boolean;
};

/** A platform team template: its lead and members are role template names. */
export type TeamTemplate = {
  name: string;
  description: string;
  lead: string;
  members: string[];
  steps: { members: string[]; note: string }[];
};

export type TeamChanges = Partial<{
  name: string;
  leadId: string;
  mode: TeamMode;
  members: string[];
  steps: TeamStep[];
  chatEnabled: boolean;
}>;

export const modeLabel: Record<TeamMode, string> = {
  auto: 'The lead decides',
  manual: 'Steps',
};

/** An agent in a picker: its name, and its role when that says something more. */
export function agentLabel(agent: { name: string; roleTitle: string }): string {
  const role = agent.roleTitle.trim();
  return role && role.toLowerCase() !== agent.name.trim().toLowerCase()
    ? `${agent.name}, ${role}`
    : agent.name;
}

/** One agent of a team's tree: how far under the team's lead it is. */
export type TreeRow = { agent: AgentRef; depth: number };

/**
 * The teams people see: a team whose lead is a member of another team is not one of them but
 * part of that team, its members under its lead. Such a team is what the chart makes when an
 * agent is put under a member, so the member can hand its own people work in a run; it is not
 * a team of its own in a list. Each top team comes with everyone in it, top-down. The server
 * keeps the chart free of circles; a team only a circle reaches still shows, at the top.
 */
export function teamTrees(teams: TeamSummary[]) {
  const led = new Map(teams.map((team) => [team.lead.id, team]));
  const inATeam = new Set(teams.flatMap((team) => team.members.map((member) => member.id)));
  const reached = new Set<string>();
  const treeOf = (top: TeamSummary) => {
    const rows: TreeRow[] = [{ agent: top.lead, depth: 0 }];
    const parts: TeamSummary[] = [];
    const visit = (team: TeamSummary, depth: number) => {
      reached.add(team.id);
      parts.push(team);
      for (const member of team.members) {
        rows.push({ agent: member, depth });
        const own = led.get(member.id);
        if (own && !parts.includes(own)) visit(own, depth + 1);
      }
    };
    visit(top, 1);
    /** Everyone in the tree once, the lead first. */
    const agents = [...new Map(rows.map((row) => [row.agent.id, row.agent])).values()];
    return { team: top, rows, parts, agents };
  };
  const trees = teams.filter((team) => !inATeam.has(team.lead.id)).map(treeOf);
  for (const team of teams) if (!reached.has(team.id)) trees.push(treeOf(team));
  return trees;
}
