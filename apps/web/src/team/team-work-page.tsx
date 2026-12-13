import { Send } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { type AgentSummary, useAgents } from '../agents/agents-data';
import { type ApiError, api, asApiError, timeAgo } from '../api';
import { useApprovals } from '../approvals/approvals-data';
import { WaitingHere } from '../approvals/waiting-here';
import { ApiErrorState } from '../session';
import { PageHeader } from '../shell/page-header';
import { EmptyState, LoadingState } from '../shell/states';
import { NewTaskDialog } from '../tasks/new-task-dialog';
import { needLabel, needOf, stateOf, taskStateLabel, waitingByTask } from '../tasks/task-groups';
import { acceptTask, runTask, TaskPanel } from '../tasks/task-panel';
import { TaskStatusMark } from '../tasks/task-status';
import type { TaskPage, TaskSummary } from '../tasks/tasks-data';
import type { TeamSummary } from '../teams/teams-data';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { FormError } from '../ui/field';
import { FilterSelect } from '../ui/filter-select';
import { matches } from '../ui/search';
import { Highlight, SearchField } from '../ui/search-field';
import { StatusMarker, statusLabel } from '../ui/status';
import { AgentTile } from '../ui/tint';

// Team: the person's agents as colleagues. The list on the left says who needs them and who is
// at work; the feed on the right is one agent's work, where the person answers, approves,
// accepts and gives it the next task as a message.

const lists = ['open', 'review', 'done'] as const;
const pageOf = (status: (typeof lists)[number]) =>
  `/api/tasks?status=${status}&limit=${status === 'done' ? 50 : 100}`;

type Show = 'all' | 'waiting' | 'working';
type FeedShow = 'all' | 'open';

export function TeamWorkPage() {
  const [params, setParams] = useSearchParams();
  const { agents, reload: reloadAgents } = useAgents();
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
    api<{ teams: TeamSummary[] }>('/api/teams').then(
      (data) => setTeams(data.teams),
      // Without teams the agents are listed as one group.
      () => undefined,
    );
  }, []);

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

  const teamOf = useMemo(() => {
    const byAgent = new Map<string, string>();
    for (const team of teams) {
      for (const member of [team.lead, ...team.members]) {
        if (!byAgent.has(member.id)) byAgent.set(member.id, team.name);
      }
    }
    return byAgent;
  }, [teams]);

  const working = (agent: AgentSummary) =>
    agent.lastRun?.status === 'running' || agent.lastRun?.status === 'queued';
  const shown = agents.filter(
    (agent) =>
      matches(query, agent.name, agent.roleTitle, teamOf.get(agent.id)) &&
      (show === 'all' ||
        (show === 'waiting' && (needs.get(agent.id) ?? 0) > 0) ||
        (show === 'working' && working(agent))),
  );
  const groups = useMemo(() => {
    const byTeam = new Map<string, AgentSummary[]>();
    for (const agent of shown) {
      const team = teamOf.get(agent.id) ?? '';
      byTeam.set(team, [...(byTeam.get(team) ?? []), agent]);
    }
    // Teams by name, the agents on none last.
    return [...byTeam].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
  }, [shown, teamOf]);

  // The agent picked, or the first that needs the person, or the first.
  const picked =
    agents.find((agent) => agent.id === params.get('agent')) ??
    agents.find((agent) => (needs.get(agent.id) ?? 0) > 0) ??
    agents[0];

  const total = [...needs.values()].reduce((sum, count) => sum + count, 0);

  return (
    <>
      <PageHeader
        title="Team"
        actions={
          <>
            <Button asChild variant="quiet">
              <Link to="/dashboard">Dashboard</Link>
            </Button>
            <Button asChild>
              <Link to="/agents">Manage agents</Link>
            </Button>
          </>
        }
      />
      {agents.length === 0 ? (
        <div className="px-4 pt-4 lg:px-6">
          <EmptyState title="No agents yet">
            Create an agent from a role template on{' '}
            <Link to="/agents" className="underline">
              Agents
            </Link>
            , then give it a task here as you would a colleague.
          </EmptyState>
        </div>
      ) : (
        <div className="mx-auto grid w-full max-w-360 grid-cols-[minmax(0,1fr)] md:h-[calc(100dvh-53px)] md:grid-cols-[minmax(260px,320px)_minmax(0,1fr)] md:px-4 lg:px-6 3xl:max-w-420">
          <section
            aria-label="Agents"
            className="min-w-0 border-line px-4 pt-4 pb-6 md:-ml-4 md:overflow-y-auto md:border-r"
          >
            <div role="search" className="grid gap-2">
              <SearchField label="Search agents" value={query} onChange={setQuery} />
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
            {shown.length === 0 ? (
              <p className="mt-6 text-ink-3">No agents match.</p>
            ) : (
              groups.map(([team, members]) => (
                <div key={team || 'none'} className="mt-4">
                  {(teams.length > 0 || team) && (
                    <h2 className="mb-1 px-2 text-small font-medium text-ink-3">
                      {team || 'No team'}
                    </h2>
                  )}
                  <ul className="grid gap-px">
                    {members.map((agent) => {
                      const count = needs.get(agent.id) ?? 0;
                      return (
                        <li key={agent.id}>
                          <button
                            type="button"
                            aria-current={agent.id === picked?.id ? 'true' : undefined}
                            aria-label={
                              count > 0 ? `${agent.name}, ${count} waiting on you` : agent.name
                            }
                            onClick={() => {
                              setParam({ agent: agent.id, task: '' });
                            }}
                            className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-hover aria-[current]:bg-selected"
                          >
                            <AgentTile id={agent.id} name={agent.name} className="size-7" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate font-medium">
                                <Highlight text={agent.name} query={query} />
                              </span>
                              <span className="flex items-center gap-1.5 text-small text-ink-3">
                                {agent.lastRun && working(agent) ? (
                                  <>
                                    <StatusMarker status={agent.lastRun.status} />
                                    <span className="truncate">
                                      {agent.lastRun.task?.title ??
                                        statusLabel[agent.lastRun.status]}
                                    </span>
                                  </>
                                ) : (
                                  <span className="truncate">
                                    <Highlight text={agent.roleTitle || 'Idle'} query={query} />
                                  </span>
                                )}
                              </span>
                            </span>
                            {count > 0 && (
                              <span
                                aria-hidden="true"
                                className="rounded-full bg-waiting px-1.5 text-small font-medium text-ink-inverse"
                              >
                                {count}
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))
            )}
          </section>
          {picked && (
            <Feed
              key={picked.id}
              agent={picked}
              tasks={tasks}
              error={error}
              show={feedShow}
              onShow={setFeedShow}
              onRetry={() => setAttempt((n) => n + 1)}
              onOpen={(id) => setParam({ task: id })}
              onChanged={async () => {
                await load();
                void reloadAgents();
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

/** One agent's work, newest first, with what waits on the person on top and a composer below. */
function Feed(props: {
  agent: AgentSummary;
  tasks: TaskSummary[] | undefined;
  error: ApiError | undefined;
  show: FeedShow;
  onShow: (show: FeedShow) => void;
  onRetry: () => void;
  onOpen: (id: string) => void;
  onChanged: () => Promise<void>;
}) {
  const { agent, tasks } = props;
  const { approvals } = useApprovals();
  const waiting = useMemo(() => waitingByTask(approvals), [approvals]);
  const [draft, setDraft] = useState('');
  const [composing, setComposing] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [pending, setPending] = useState<string>();
  const own = (tasks ?? [])
    .filter((task) => task.agent.id === agent.id)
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

  const give = (event: FormEvent) => {
    event.preventDefault();
    setComposing(true);
  };

  return (
    <section aria-label={`${agent.name}'s work`} className="flex min-w-0 flex-col md:min-h-0">
      <div className="flex items-center gap-3 border-b border-line px-4 py-3 md:px-6">
        <AgentTile id={agent.id} name={agent.name} className="size-8" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold">{agent.name}</h2>
          {agent.roleTitle && <p className="truncate text-small text-ink-3">{agent.roleTitle}</p>}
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
        <Button asChild size="sm" variant="quiet">
          <Link to={`/agents/${agent.id}`}>Settings</Link>
        </Button>
      </div>
      <div className="min-h-0 flex-1 px-4 py-4 md:overflow-y-auto md:px-6">
        <WaitingHere which={(call) => call.agent.id === agent.id} withTask className="mb-6" />
        {failure && (
          <div className="mb-4">
            <FormError>{failure}</FormError>
          </div>
        )}
        {props.error ? (
          <ApiErrorState title="Couldn't load tasks" error={props.error} onRetry={props.onRetry} />
        ) : !tasks ? (
          <LoadingState label="Loading tasks" />
        ) : own.length === 0 ? (
          <p className="text-ink-3">
            {props.show === 'open'
              ? `${agent.name} has nothing open.`
              : `${agent.name} has no tasks yet. Give it one below.`}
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
                        <TaskStatusMark status={task.status} run={task.latestRun} />
                        <span>{taskStateLabel[stateOf(task, waiting.get(task.id))]}</span>
                        {need && <span className="text-waiting">{needLabel[need]}</span>}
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
      {agent.status === 'active' && (
        <form
          onSubmit={give}
          className="flex items-center gap-2 border-t border-line px-4 py-3 md:px-6"
        >
          <input
            aria-label={`Give ${agent.name} a task`}
            placeholder={`Give ${agent.name} a task…`}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            className="h-9 min-w-0 flex-1 rounded-md border border-line-control bg-raised px-3 text-ink placeholder:text-ink-3 focus-visible:border-ink focus-visible:outline-1 focus-visible:outline-offset-0"
          />
          <NewTaskDialog
            open={composing}
            onOpenChange={(open) => {
              setComposing(open);
              if (!open) setDraft('');
            }}
            agentId={agent.id}
            title={draft.trim()}
            trigger={
              <Button variant="primary" aria-label="Give task">
                <Send />
                <span className="max-md:hidden">Give task</span>
              </Button>
            }
          />
        </form>
      )}
    </section>
  );
}
