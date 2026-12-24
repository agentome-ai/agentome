import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { type AgentSummary, useAgents, useEveryonesAgents } from '../agents/agents-data';
import { type ApiError, api, asApiError, timeAgo } from '../api';
import { useApprovals } from '../approvals/approvals-data';
import { WaitingHere } from '../approvals/waiting-here';
import { ApiErrorState, useMe } from '../session';
import { EveryoneSwitch, useEveryone, ViewOnly } from '../shell/everyone';
import { PageHeader } from '../shell/page-header';
import { EmptyState, LoadingState } from '../shell/states';
import { needLabel, needOf, waitingByTask } from '../tasks/task-groups';
import { acceptTask, runTask, TaskPanel } from '../tasks/task-panel';
import { TaskStatusMark } from '../tasks/task-status';
import type { TaskPage, TaskSummary } from '../tasks/tasks-data';
import { type TeamSummary, type TreeRow, teamTrees } from '../teams/teams-data';
import { NewTeamDialog } from '../teams/teams-page';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { FormError } from '../ui/field';
import { FilterSelect } from '../ui/filter-select';
import { matches } from '../ui/search';
import { Highlight, SearchField } from '../ui/search-field';
import { StatusMarker, statusLabel } from '../ui/status';
import { AgentTile, Tint } from '../ui/tint';

// Team: the person's agents as colleagues. The list on the left says who needs them and who is
// at work, team by team: each team folds, its lead first; the feed on the right is one agent's
// work, or a whole team's, where the person answers, approves and accepts. A new task
// starts on Tasks.

const lists = ['open', 'review', 'done'] as const;
const pageOf = (status: (typeof lists)[number]) =>
  `/api/tasks?status=${status}&limit=${status === 'done' ? 50 : 100}`;

type Show = 'all' | 'waiting' | 'working';
/** A team on the left, or the agents in none (no team). */
type Group = {
  key: string;
  team?: TeamSummary;
  /** The teams it is made of: the top team and those its members lead inside it. */
  parts: TeamSummary[];
  all: AgentSummary[];
  /** The agents shown, each as deep under the lead as the team has it. */
  shown: { agent: AgentSummary; depth: number }[];
  waiting: number;
};
/** Whose work the feed shows: one agent's, or a team's, which a task given to it goes to the lead. */
type Scope = { agent: AgentSummary } | { team: TeamSummary; agents: AgentSummary[] };
type FeedShow = 'all' | 'open';

export function TeamWorkPage() {
  const [params, setParams] = useSearchParams();
  const everyone = useEveryone();
  const { agents: own, reload: reloadAgents } = useAgents();
  const everyones = useEveryonesAgents(everyone);
  const agents = everyones.agents ?? own;
  const { approvals } = useApprovals();
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  const [tasks, setTasks] = useState<TaskSummary[]>();
  const [error, setError] = useState<ApiError>();
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [feedShow, setFeedShow] = useState<FeedShow>('all');
  const opened = params.get('task');

  // One update for all keys: two updates in the same tick overwrite each other.
  const setParam = useCallback(
    (changes: Record<string, string>) =>
      setParams(
        (was) => {
          const next = new URLSearchParams(was);
          for (const [key, value] of Object.entries(changes)) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  const load = useCallback(async () => {
    try {
      const pages = await Promise.all(lists.map((status) => api<TaskPage>(pageOf(status))));
      setTasks(pages.flatMap((page) => page.tasks));
      setError(undefined);
    } catch (caught) {
      setError(asApiError(caught));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, attempt]);
  useEffect(() => {
    let current = true;
    api<{ teams: TeamSummary[] }>(everyone ? '/api/teams?all=true' : '/api/teams').then(
      (data) => current && setTeams(data.teams),
      // Without teams the agents are listed as one group.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [everyone]);

  const waiting = useMemo(() => waitingByTask(approvals), [approvals]);
  /** What waits on the person for each agent: its calls, and its tasks to review or retry. */
  const needs = useMemo(() => {
    const byAgent = new Map<string, number>();
    const add = (id: string) => byAgent.set(id, (byAgent.get(id) ?? 0) + 1);
    const counted = new Set<string>();
    for (const task of tasks ?? []) {
      if (needOf(task, waiting.get(task.id))) {
        add(task.agent.id);
        counted.add(task.id);
      }
    }
    // A call on no task listed here (a task out of the pages read, or none) counts on its own.
    for (const call of approvals ?? []) {
      if (!call.task || !counted.has(call.task.id)) add(call.agent.id);
    }
    return byAgent;
  }, [tasks, waiting, approvals]);

  /** Every team an agent is in, as lead or member: the search finds it by any of them. */
  const teamsOf = useMemo(() => {
    const byAgent = new Map<string, string[]>();
    for (const team of teams) {
      for (const member of [team.lead, ...team.members]) {
        byAgent.set(member.id, [...(byAgent.get(member.id) ?? []), team.name]);
      }
    }
    return byAgent;
  }, [teams]);

  const working = (agent: AgentSummary) =>
    agent.lastRun?.status === 'running' || agent.lastRun?.status === 'queued';
  const byId = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const fits = (agent: AgentSummary) =>
    show === 'all' ||
    (show === 'waiting' && (needs.get(agent.id) ?? 0) > 0) ||
    (show === 'working' && working(agent));
  const found = (agent: AgentSummary) =>
    matches(query, agent.name, agent.roleTitle, ...(teamsOf.get(agent.id) ?? []));

  /**
   * One group a top team, everyone in it top-down: the lead, its members, and under a member
   * the agents it leads. An agent in two teams is in both; the agents in none last.
   */
  const groups = useMemo(() => {
    const known = (row: TreeRow) => {
      const agent = byId.get(row.agent.id);
      return agent ? [{ agent, depth: row.depth }] : [];
    };
    const rows: Group[] = teamTrees(teams).map(({ team, rows: tree, parts, agents: inIt }) => {
      const all = inIt
        .map((member) => byId.get(member.id))
        .filter((agent): agent is AgentSummary => agent !== undefined);
      return {
        key: team.id,
        team,
        parts,
        all,
        waiting: all.reduce((sum, agent) => sum + (needs.get(agent.id) ?? 0), 0),
        shown: tree
          .flatMap(known)
          .filter(({ agent }) => fits(agent) && (found(agent) || matches(query, team.name))),
      };
    });
    const inTeams = new Set(rows.flatMap((row) => row.all.map((agent) => agent.id)));
    const alone = agents.filter((agent) => !inTeams.has(agent.id));
    if (alone.length > 0) {
      rows.push({
        key: 'none',
        parts: [],
        all: alone,
        waiting: alone.reduce((sum, agent) => sum + (needs.get(agent.id) ?? 0), 0),
        shown: alone
          .filter((agent) => fits(agent) && found(agent))
          .map((agent) => ({ agent, depth: 0 })),
      });
    }
    return rows.filter((row) => row.shown.length > 0);
    // fits and found read show, query, needs and teamsOf, listed here.
  }, [teams, agents, byId, needs, show, query, teamsOf]);

  const pickedTeam = teams.find((team) => team.id === params.get('team'));
  // The agent picked, or the first that needs the person, or the first.
  const picked = pickedTeam
    ? undefined
    : (agents.find((agent) => agent.id === params.get('agent')) ??
      agents.find((agent) => (needs.get(agent.id) ?? 0) > 0) ??
      agents[0]);

  // Every team starts folded: one opens when the person opens it, or when the address names it
  // or an agent in it (a link, ⌘K). The agent the feed falls back to opens nothing. A search
  // opens every team it finds.
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const named = params.get('agent');
  const isOpen = (group: Group) =>
    query !== '' ||
    (folds[group.key] ??
      (group.parts.some((part) => part.id === pickedTeam?.id) ||
        (named !== null && group.all.some((agent) => agent.id === named))));
  const allOpen = groups.every(isOpen);
  const foldAll = (open: boolean) =>
    setFolds(Object.fromEntries(groups.map((group) => [group.key, open])));
  const grouped = teams.length > 0;

  const total = [...needs.values()].reduce((sum, count) => sum + count, 0);

  return (
    <>
      <PageHeader
        title="Teams"
        actions={
          <>
            <Button asChild variant="quiet">
              <Link to="/dashboard">Dashboard</Link>
            </Button>
            {teams.length > 0 && (
              <Button asChild variant="quiet" className="max-md:hidden">
                <Link to="/teams/chart">Teams chart</Link>
              </Button>
            )}
            {/* The chart is off the menu, so a team is started here, even before the first one.
                A phone's header holds two buttons; a team is rarely started on one. */}
            <NewTeamDialog
              trigger={
                <Button variant="quiet" className="max-md:hidden">
                  New team
                </Button>
              }
            />
            {/* On a phone the whole label put the button past the screen's edge. */}
            <Button asChild>
              <Link to="/agents" aria-label="Manage agents">
                <span className="md:hidden">Agents</span>
                <span className="max-md:hidden">Manage agents</span>
              </Link>
            </Button>
          </>
        }
      />
      {everyone && everyones.error ? (
        <div className="grid justify-items-start gap-4 px-4 pt-4 lg:px-6">
          <EveryoneSwitch />
          <ApiErrorState
            title="Couldn't load agents"
            error={everyones.error}
            onRetry={() => void everyones.reload()}
          />
        </div>
      ) : agents.length === 0 ? (
        <div className="px-4 pt-4 lg:px-6">
          <EveryoneSwitch className="mb-4" />
          <EmptyState title="No agents yet">
            Create an agent from a role template on{' '}
            <Link to="/agents" className="underline">
              Agents
            </Link>
            , then give it a task on Tasks.
          </EmptyState>
        </div>
      ) : (
        <div className="mx-auto grid w-full max-w-360 grid-cols-[minmax(0,1fr)] md:h-[calc(100dvh-53px)] md:grid-cols-[minmax(260px,320px)_minmax(0,1fr)] md:px-4 lg:px-6 3xl:max-w-420">
          <section
            aria-label="Agents"
            className="min-w-0 border-line px-4 pt-4 pb-6 md:-ml-4 md:overflow-y-auto md:border-r"
          >
            <div role="search" className="grid gap-2">
              <EveryoneSwitch />
              <SearchField
                label={teams.length > 0 ? 'Search agents and teams' : 'Search agents'}
                value={query}
                onChange={setQuery}
              />
              <FilterSelect
                label="Show"
                value={show}
                onChange={(value) => setShow(value as Show)}
                options={[
                  { value: 'all', label: 'All agents' },
                  {
                    value: 'waiting',
                    label: total > 0 ? `Waiting on you (${total})` : 'Waiting on you',
                  },
                  { value: 'working', label: 'Working now' },
                ]}
              />
            </div>
            {grouped && groups.length > 0 && query === '' && (
              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  onClick={() => foldAll(!allOpen)}
                  className="rounded-sm px-1 text-small text-ink-3 hover:text-ink"
                >
                  {allOpen ? 'Fold all' : 'Unfold all'}
                </button>
              </div>
            )}
            {groups.length === 0 ? (
              <p className="mt-6 text-ink-3">No agents match.</p>
            ) : (
              groups.map((group) => {
                const open = !grouped || isOpen(group);
                const name = group.team?.name ?? 'No team';
                return (
                  <div key={group.key} className={grouped ? 'mt-1' : 'mt-4'}>
                    {grouped && (
                      <div
                        role="group"
                        aria-label={name}
                        className="flex items-center gap-1 rounded-md"
                      >
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-label={`${open ? 'Fold' : 'Unfold'} ${name}`}
                          onClick={() => setFolds({ ...folds, [group.key]: !open })}
                          className="grid size-6 shrink-0 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink"
                        >
                          <ChevronRight
                            aria-hidden="true"
                            className={cn('size-3.5 transition-transform', open && 'rotate-90')}
                          />
                        </button>
                        {group.team ? (
                          <button
                            type="button"
                            aria-current={group.team.id === pickedTeam?.id ? 'true' : undefined}
                            aria-label={
                              group.waiting > 0 ? `${name}, ${group.waiting} waiting on you` : name
                            }
                            onClick={() => {
                              // A click on the team opens it, even one the person folded.
                              setFolds({ ...folds, [group.key]: true });
                              setParam({ team: group.team?.id ?? '', agent: '', task: '' });
                            }}
                            className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-left hover:bg-hover aria-[current]:bg-selected"
                          >
                            <Tint id={group.team.id} kind="team" />
                            <span className="truncate font-medium">
                              <Highlight text={name} query={query} />
                            </span>
                            <span className="text-small text-ink-3">{group.all.length}</span>
                            <span className="flex-1" />
                            {group.team.canEdit === false && (
                              <span className="max-w-24 truncate text-small text-ink-3">
                                {group.team.owner.name}
                              </span>
                            )}
                            {group.waiting > 0 && <Count n={group.waiting} />}
                          </button>
                        ) : (
                          <h2 className="flex h-8 min-w-0 flex-1 items-center gap-2 px-1.5 font-medium text-ink-2">
                            {name}
                            <span className="text-small font-normal text-ink-3">
                              {group.all.length}
                            </span>
                            <span className="flex-1" />
                            {group.waiting > 0 && <Count n={group.waiting} />}
                          </h2>
                        )}
                      </div>
                    )}
                    {open && (
                      // One column that never grows past the panel: a long role is cut, not shown.
                      <ul
                        className={cn('grid grid-cols-[minmax(0,1fr)] gap-px', grouped && 'pl-4')}
                      >
                        {group.shown.map(({ agent, depth }, index) => {
                          const count = needs.get(agent.id) ?? 0;
                          const lead = group.team?.lead.id === agent.id;
                          return (
                            // The lead and its members stand level; an agent a member leads, under it.
                            <li
                              key={`${agent.id}-${index}`}
                              style={depth > 1 ? { paddingLeft: `${depth - 1}rem` } : undefined}
                            >
                              <button
                                type="button"
                                aria-current={agent.id === picked?.id ? 'true' : undefined}
                                aria-label={[
                                  agent.name,
                                  lead ? 'lead' : '',
                                  count > 0 ? `${count} waiting on you` : '',
                                ]
                                  .filter(Boolean)
                                  .join(', ')}
                                onClick={() => {
                                  setParam({ agent: agent.id, team: '', task: '' });
                                }}
                                className="flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-hover aria-[current]:bg-selected"
                              >
                                <AgentTile id={agent.id} name={agent.name} className="size-7" />
                                <span className="min-w-0 flex-1">
                                  <span className="flex min-w-0 items-center gap-1.5">
                                    <span className="truncate font-medium">
                                      <Highlight text={agent.name} query={query} />
                                    </span>
                                    {lead && (
                                      <span className="shrink-0 rounded-sm border border-line-strong px-1 text-small text-ink-2">
                                        Lead
                                      </span>
                                    )}
                                  </span>
                                  <span className="flex min-w-0 items-center gap-1.5 text-small text-ink-3">
                                    {agent.lastRun && working(agent) ? (
                                      <>
                                        <StatusMarker status={agent.lastRun.status} />
                                        <span className="truncate">
                                          {agent.lastRun.task?.title ??
                                            statusLabel(agent.lastRun.status)}
                                        </span>
                                      </>
                                    ) : (
                                      <span className="truncate">
                                        <Highlight text={agent.roleTitle || 'Idle'} query={query} />
                                      </span>
                                    )}
                                  </span>
                                </span>
                                {count > 0 && <Count n={count} />}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })
            )}
          </section>
          {(pickedTeam ?? picked) && (
            <Feed
              key={pickedTeam?.id ?? picked?.id}
              scope={
                pickedTeam
                  ? {
                      team: pickedTeam,
                      // A top team's work is everyone's in it, down to the agents its members lead.
                      agents:
                        groups.find((group) => group.team?.id === pickedTeam.id)?.all ??
                        [pickedTeam.lead, ...pickedTeam.members]
                          .map((member) => byId.get(member.id))
                          .filter((agent): agent is AgentSummary => agent !== undefined),
                    }
                  : { agent: picked as AgentSummary }
              }
              onPick={(id) => setParam({ agent: id, team: '', task: '' })}
              tasks={tasks}
              error={error}
              show={feedShow}
              onShow={setFeedShow}
              onRetry={() => setAttempt((n) => n + 1)}
              onOpen={(id) => setParam({ task: id })}
              onChanged={async () => {
                await load();
                void reloadAgents();
                void everyones.reload();
              }}
            />
          )}
        </div>
      )}
      {opened && (
        <TaskPanel
          id={opened}
          onClose={() => setParam({ task: '' })}
          onChanged={() => void load()}
        />
      )}
    </>
  );
}

/** A count of what waits on the person, in the waiting colour. */
function Count({ n }: { n: number }) {
  return (
    <span
      aria-hidden="true"
      className="shrink-0 rounded-full bg-waiting px-1.5 text-small font-medium text-ink-inverse"
    >
      {n}
    </span>
  );
}

/**
 * The newest tasks of someone else's agents, for an admin: asked for agent by agent, as a page
 * of everyone's tasks may hold none of theirs.
 */
function useTasksOf(agentIds: string[]) {
  const [tasks, setTasks] = useState<TaskSummary[]>();
  const [error, setError] = useState<ApiError>();
  const [attempt, setAttempt] = useState(0);
  const key = agentIds.join();
  useEffect(() => {
    if (!key) return;
    let current = true;
    setError(undefined);
    Promise.all(
      key.split(',').map((id) => api<TaskPage>(`/api/tasks?all=true&agent=${id}&limit=50`)),
    ).then(
      (pages) => current && setTasks(pages.flatMap((page) => page.tasks)),
      (caught: unknown) => current && setError(asApiError(caught)),
    );
    return () => {
      current = false;
    };
  }, [key, attempt]);
  return { tasks, error, retry: () => setAttempt((n) => n + 1) };
}

/**
 * One agent's work, or a whole team's, newest first, with what waits on the person on top and a
 * composer below. A team's task goes to its lead, who splits it between the members.
 */
function Feed(props: {
  scope: Scope;
  tasks: TaskSummary[] | undefined;
  error: ApiError | undefined;
  show: FeedShow;
  onShow: (show: FeedShow) => void;
  onRetry: () => void;
  onOpen: (id: string) => void;
  onPick: (agentId: string) => void;
  onChanged: () => Promise<void>;
}) {
  const { scope } = props;
  const me = useMe();
  const team = 'team' in scope ? scope.team : undefined;
  const members = 'team' in scope ? scope.agents : [scope.agent];
  const ids = new Set(members.map((agent) => agent.id));
  const name = team?.name ?? members[0]?.name ?? '';
  // Who the first task goes to: the agent, or the team's lead, while it is active.
  const lead = team ? members.find((agent) => agent.id === team.lead.id) : members[0];
  // An admin reads someone else's work here, whose tasks are not among the person's own.
  // The team says whose it is: its lead may be archived, and then is not among the agents.
  const owner = team ? team.canEdit === false && team.owner : members[0]?.owner;
  const theirs = owner && owner.id !== me.id ? owner : undefined;
  const giveTo = theirs ? undefined : lead;
  const read = useTasksOf(theirs ? members.map((agent) => agent.id) : []);
  const tasks = theirs ? read.tasks : props.tasks;
  const error = theirs ? read.error : props.error;
  const onRetry = theirs ? read.retry : props.onRetry;
  const { approvals } = useApprovals();
  const waiting = useMemo(() => waitingByTask(approvals), [approvals]);
  const [failure, setFailure] = useState<string>();
  const [pending, setPending] = useState<string>();
  const own = (tasks ?? [])
    .filter((task) => ids.has(task.agent.id))
    .filter((task) => props.show === 'all' || task.status !== 'done')
    .sort((a, b) => (b.latestRun?.at ?? b.createdAt).localeCompare(a.latestRun?.at ?? a.createdAt));

  async function act(task: TaskSummary, kind: 'accept' | 'run') {
    setPending(task.id);
    setFailure(undefined);
    try {
      await (kind === 'accept' ? acceptTask(task.id) : runTask(task.id));
    } catch (caught) {
      setFailure(`${task.title}: ${asApiError(caught).message}`);
    }
    await props.onChanged();
    setPending(undefined);
  }

  return (
    <section aria-label={`${name}'s work`} className="flex min-w-0 flex-col md:min-h-0">
      <div className="border-b border-line px-4 py-3 md:px-6">
        <div className="flex items-center gap-3">
          {team ? (
            <span
              aria-hidden="true"
              className="grid size-8 shrink-0 place-items-center rounded-lg bg-hover"
            >
              <Tint id={team.id} kind="team" className="size-4" />
            </span>
          ) : (
            <AgentTile id={members[0]?.id ?? ''} name={name} className="size-8" />
          )}
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-semibold">{name}</h2>
            {team ? (
              <p className="truncate text-small text-ink-3">
                Lead {team.lead.name}
                {/* Everyone under the lead, down to the agents its members lead. */}
                {members.length > 1 &&
                  ` · ${members.length - 1} ${members.length === 2 ? 'member' : 'members'}`}
              </p>
            ) : (
              members[0]?.roleTitle && (
                <p className="truncate text-small text-ink-3">{members[0].roleTitle}</p>
              )
            )}
          </div>
          <FilterSelect
            label="Tasks to show"
            value={props.show}
            onChange={(value) => props.onShow(value as FeedShow)}
            options={[
              { value: 'all', label: 'All tasks' },
              { value: 'open', label: 'Not done' },
            ]}
          />
          {team?.chatEnabled && (
            <Button asChild size="sm" variant="quiet">
              <Link to={`/chat/${team.id}`}>Team chat</Link>
            </Button>
          )}
          <Button asChild size="sm" variant="quiet">
            <Link to={team ? `/teams/${team.id}` : `/agents/${members[0]?.id ?? ''}`}>
              {theirs ? (team ? 'Open team' : 'Open agent') : team ? 'Team settings' : 'Settings'}
            </Link>
          </Button>
        </div>
        {team && members.length > 0 && (
          <ul aria-label={`Who is in ${team.name}`} className="mt-3 flex flex-wrap gap-1.5">
            {members.map((agent) => (
              <li key={agent.id}>
                <button
                  type="button"
                  onClick={() => props.onPick(agent.id)}
                  className="flex h-7 items-center gap-1.5 rounded-full border border-line bg-raised pr-2.5 pl-1 text-small hover:bg-hover"
                >
                  <AgentTile id={agent.id} name={agent.name} className="size-5" />
                  <span className="font-medium">{agent.name}</span>
                  {agent.id === team.lead.id && <span className="text-ink-3">· lead</span>}
                  {agent.lastRun &&
                    (agent.lastRun.status === 'running' || agent.lastRun.status === 'queued') && (
                      <StatusMarker status={agent.lastRun.status} />
                    )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="min-h-0 flex-1 px-4 py-4 md:overflow-y-auto md:px-6">
        {theirs && <ViewOnly owner={theirs} className="mb-6" />}
        <WaitingHere which={(call) => ids.has(call.agent.id)} withTask className="mb-6" />
        {failure && (
          <div className="mb-4">
            <FormError>{failure}</FormError>
          </div>
        )}
        {error ? (
          <ApiErrorState title="Couldn't load tasks" error={error} onRetry={onRetry} />
        ) : !tasks ? (
          <LoadingState label="Loading tasks" />
        ) : own.length === 0 ? (
          <p className="text-ink-3">
            {props.show === 'open' ? `${name} has nothing open.` : `${name} has no tasks yet.`}
            {props.show === 'all' && giveTo?.status === 'active' && (
              <>
                {' '}
                Give it one on{' '}
                <Link to={`/tasks?agent=${giveTo.id}`} className="underline">
                  Tasks
                </Link>
                .
              </>
            )}
          </p>
        ) : (
          <ol className="grid gap-2">
            {own.map((task) => {
              const need = needOf(task, waiting.get(task.id));
              return (
                <li
                  key={task.id}
                  className={cn(
                    'relative rounded-xl border border-line bg-raised px-4 py-3 hover:bg-hover',
                    need && 'border-l-2 border-l-waiting',
                  )}
                >
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => props.onOpen(task.id)}
                        className="block max-w-full truncate text-left font-medium after:absolute after:inset-0"
                      >
                        {task.title}
                      </button>
                      <p className="mt-1 flex flex-wrap items-center gap-x-3 text-small text-ink-3">
                        {/* Its status alone: its state beside it said Done twice. */}
                        <TaskStatusMark
                          status={task.status}
                          run={task.latestRun}
                          theirs={task.canEdit === false}
                        />
                        {need && <span className="text-waiting">{needLabel[need]}</span>}
                        {/* A team's feed says whose task each one is. */}
                        {team && (
                          <span className="flex items-center gap-1.5 text-ink-2">
                            <AgentTile
                              id={task.agent.id}
                              name={task.agent.name}
                              className="size-4"
                            />
                            {task.agent.name}
                          </span>
                        )}
                        <span>{timeAgo(task.latestRun?.at ?? task.createdAt)}</span>
                      </p>
                    </div>
                    <div className="relative z-10 flex shrink-0 gap-2">
                      {need === 'review' && (
                        <Button
                          size="sm"
                          variant="decision"
                          disabled={pending === task.id}
                          onClick={() => void act(task, 'accept')}
                        >
                          Accept
                        </Button>
                      )}
                      {need === 'failed' && (
                        <Button
                          size="sm"
                          disabled={pending === task.id}
                          onClick={() => void act(task, 'run')}
                        >
                          Retry
                        </Button>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}
