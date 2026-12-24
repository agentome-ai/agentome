import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { AgentFilter } from '../agents/agent-filter';
import { useAgents, useEveryonesAgents } from '../agents/agents-data';
import { type ApiError, api, asApiError, timeAgo } from '../api';
import { type Approval, useApprovals } from '../approvals/approvals-data';
import { ApiErrorState, useMe } from '../session';
import { EveryoneSwitch, useEveryone } from '../shell/everyone';
import { frame, PageHeader } from '../shell/page-header';
import { EmptyState, LoadingState } from '../shell/states';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { cn } from '../ui/cn';
import type { TeamSummary } from '../teams/teams-data';
import { FormError } from '../ui/field';
import { FilterSelect } from '../ui/filter-select';
import { matches } from '../ui/search';
import { FilterSummary, Highlight, SearchField } from '../ui/search-field';
import { AgentTile, Tint } from '../ui/tint';
import { NewTaskDialog } from './new-task-dialog';
import { SelectionBar } from './selection-bar';
import {
  needLabel,
  needOf,
  stateOf,
  type TaskState,
  taskStateLabel,
  taskStates,
  waitingByTask,
} from './task-groups';
import { acceptTask, runTask, TaskPanel } from './task-panel';
import { TaskStatusMark } from './task-status';
import type { TaskPage, TaskStatus, TaskSummary } from './tasks-data';

// The person's tasks in one list, grouped by where each stands for them (what needs them first),
// by agent or by project, searched and filtered in place. A task opens beside the list; its own
// page is one click further.

const statuses: TaskStatus[] = ['open', 'review', 'done'];
// The newest of each status; older ones come with Load older tasks.
const pageSize: Record<TaskStatus, number> = { open: 100, review: 100, done: 50 };
const pageOf = (status: TaskStatus, everyone: boolean, before?: string) =>
  `/api/tasks?status=${status}&limit=${pageSize[status]}${everyone ? '&all=true' : ''}${
    before ? `&before=${encodeURIComponent(before)}` : ''
  }`;

type Lists = Record<TaskStatus, TaskPage>;
type GroupBy = 'state' | 'agent' | 'project';
const groupLabels: Record<GroupBy, string> = {
  state: 'Group by status',
  agent: 'Group by agent',
  project: 'Group by project',
};

const legacyStates: Record<string, TaskState> = { review: 'needs', done: 'done' };

type Group = { key: string; title: string; tasks: TaskSummary[]; folded: boolean };

export function TasksPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const agent = params.get('agent') ?? '';
  const project = params.get('project') ?? '';
  const team = params.get('team') ?? '';
  // ?status= is how older links name a list: review waits on the person, done is done.
  const everyone = useEveryone();
  const stateParam = params.get('state') ?? legacyStates[params.get('status') ?? ''] ?? null;
  const known = taskStates.filter((one) => everyone || one !== 'owner');
  const state = known.includes(stateParam as TaskState) ? (stateParam as TaskState) : '';
  const groupParam = params.get('group');
  const groupBy: GroupBy =
    groupParam === 'agent' || groupParam === 'project' ? groupParam : 'state';
  const opened = params.get('task');
  // The query is in the address, so a reload or a shared link keeps it.
  const query = params.get('q') ?? '';
  // The switch takes room from the search, so that the filters keep to one row at 1280.
  const isAdmin = useMe().role === 'admin';
  const own = useAgents().agents;
  const everyones = useEveryonesAgents(everyone).agents;
  const theirsPicked =
    (everyones?.some((one) => one.id === agent) ?? false) && !own.some((one) => one.id === agent);
  const agents = everyones ?? own;
  const teams = useTeams(everyone);
  const { approvals } = useApprovals();
  // Run on an agent's sheet arrives here with the dialog open, once.
  const [dialogOpen, setDialogOpen] = useState(
    (location.state as { newTask?: boolean } | null)?.newTask === true,
  );
  useEffect(() => {
    if (location.state) void navigate(location, { replace: true, state: null });
  }, [location, navigate]);

  const setParam = useCallback(
    (key: string, value: string) =>
      setParams(
        (was) => {
          const next = new URLSearchParams(was);
          if (value) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const setQuery = (value: string) => setParam('q', value);

  const [lists, setLists] = useState<Lists>();
  const [error, setError] = useState<ApiError>();
  const [attempt, setAttempt] = useState(0);
  const [more, setMore] = useState<'loading' | ApiError>();
  // Only the newest answer lands: a slow one for the other choice of whose tasks is dropped.
  const latest = useRef(0);
  const load = useCallback(async () => {
    const ask = ++latest.current;
    try {
      const [open, review, done] = await Promise.all(
        statuses.map((status) => api<TaskPage>(pageOf(status, everyone))),
      );
      if (ask !== latest.current) return;
      if (open && review && done) setLists({ open, review, done });
      setError(undefined);
    } catch (caught) {
      if (ask === latest.current) setError(asApiError(caught));
    }
  }, [everyone]);
  useEffect(() => {
    setLists(undefined);
    setMore(undefined);
    setSelected(new Map());
    void load();
  }, [load, attempt]);

  async function loadMore() {
    if (!lists || more === 'loading') return;
    const asked = latest.current;
    setMore('loading');
    try {
      const next = { ...lists };
      for (const status of statuses) {
        const before = lists[status].nextBefore;
        if (!before) continue;
        const page = await api<TaskPage>(pageOf(status, everyone, before));
        next[status] = {
          tasks: [...lists[status].tasks, ...page.tasks],
          nextBefore: page.nextBefore,
        };
      }
      if (asked !== latest.current) return setMore(undefined);
      setLists(next);
      setMore(undefined);
    } catch (caught) {
      setMore(asked === latest.current ? asApiError(caught) : undefined);
    }
  }

  // Picked for an action at once; a task out of sight is never changed by it.
  const [selected, setSelected] = useState<ReadonlyMap<string, TaskSummary>>(new Map());
  const [failures, setFailures] = useState<string[]>([]);
  const [rowFailure, setRowFailure] = useState<string>();
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());

  const waiting = useMemo(() => waitingByTask(approvals), [approvals]);
  const all = useMemo(
    () => (lists ? statuses.flatMap((status) => lists[status].tasks) : []),
    [lists],
  );
  // A team's tasks are its lead's and its members'. A team the list lacks, such as a deleted
  // one, matches nothing rather than everything.
  const teamAgents = useMemo(() => {
    const picked = teams.find((item) => item.id === team);
    return new Set(picked ? [picked.lead.id, ...picked.members.map((member) => member.id)] : []);
  }, [teams, team]);
  const filtering = Boolean(query.trim() || agent || project || team || state);
  const shown = useMemo(
    () =>
      all.filter(
        (task) =>
          (!agent || task.agent.id === agent) &&
          (!project || (project === 'none' ? !task.project : task.project?.id === project)) &&
          (!team || teamAgents.has(task.agent.id)) &&
          (!state || stateOf(task, waiting.get(task.id)) === state) &&
          matches(
            query,
            task.title,
            task.agent.name,
            everyone ? task.owner.name : undefined,
            task.project?.name,
            task.repository,
          ),
      ),
    [all, agent, project, team, teamAgents, state, query, waiting, everyone],
  );
  useEffect(() => {
    // New filters pick nothing.
    setSelected(new Map());
    setFailures([]);
  }, [query, agent, project, team, state]);

  const projects = useMemo(() => {
    const byId = new Map<string, string>();
    for (const task of all) if (task.project) byId.set(task.project.id, task.project.name);
    return [...byId].sort((a, b) => a[1].localeCompare(b[1]));
  }, [all]);
  const agentOptions = agents.map(({ id, name }) => ({ id, name }));
  if (agent && !agents.some((item) => item.id === agent)) {
    const name = all.find((task) => task.agent.id === agent)?.agent.name;
    agentOptions.push({ id: agent, name: name ?? 'This agent' });
  }

  const groups: Group[] = useMemo(() => {
    // Done is folded until opened, or while the person searches: a match is never hidden.
    const isFolded = (key: string, byDefault: boolean) =>
      folded.has(key) || (byDefault && !filtering && !unfolded.has(key));
    if (groupBy === 'state') {
      return taskStates
        .map((key) => ({
          key,
          title: taskStateLabel[key],
          tasks: shown.filter((task) => stateOf(task, waiting.get(task.id)) === key),
          folded: isFolded(key, key === 'done'),
        }))
        .filter((group) => group.tasks.length > 0);
    }
    const byKey = new Map<string, Group>();
    for (const task of shown) {
      const key = groupBy === 'agent' ? task.agent.id : (task.project?.id ?? 'none');
      const title = groupBy === 'agent' ? task.agent.name : (task.project?.name ?? 'No project');
      const group = byKey.get(key) ?? { key, title, tasks: [], folded: isFolded(key, false) };
      group.tasks.push(task);
      byKey.set(key, group);
    }
    return [...byKey.values()].sort((a, b) => a.title.localeCompare(b.title));
  }, [groupBy, shown, waiting, folded, unfolded, filtering]);

  const toggleGroup = (group: Group) => {
    if (group.folded) {
      setFolded((was) => new Set([...was].filter((key) => key !== group.key)));
      setUnfolded((was) => new Set([...was, group.key]));
    } else {
      setUnfolded((was) => new Set([...was].filter((key) => key !== group.key)));
      setFolded((was) => new Set([...was, group.key]));
    }
  };

  const toggle = (task: TaskSummary) => {
    const next = new Map(selected);
    if (!next.delete(task.id)) next.set(task.id, task);
    setSelected(next);
    if (next.size === 0) setFailures([]);
  };

  async function rowAction(task: TaskSummary, kind: 'accept' | 'run') {
    setRowFailure(undefined);
    try {
      await (kind === 'accept' ? acceptTask(task.id) : runTask(task.id));
    } catch (caught) {
      setRowFailure(`${task.title}: ${asApiError(caught).message}`);
    }
    await load();
  }

  const clearFilters = () => {
    setParams(
      (was) => {
        const next = new URLSearchParams(was);
        for (const key of ['q', 'agent', 'project', 'team', 'state']) next.delete(key);
        return next;
      },
      { replace: true },
    );
  };
  const hasMore = lists !== undefined && statuses.some((status) => lists[status].nextBefore);

  return (
    <>
      <PageHeader
        title="Tasks"
        actions={
          <NewTaskDialog
            open={dialogOpen}
            onOpenChange={setDialogOpen}
            // Not someone else's agent the list is filtered to: a task goes to one's own.
            agentId={theirsPicked ? undefined : agent || undefined}
          />
        }
      />
      {/* From 1536 px the list makes room for the open task, so its agent, time and action stay
          in view beside it; below that the panel lies over the list. */}
      <div className={cn(frame.wide, 'pt-4 pb-24', opened && 'min-[1536px]:pr-[min(560px,48vw)]')}>
        {selected.size > 0 ? (
          <SelectionBar
            tasks={[...selected.values()]}
            failures={failures}
            onClear={() => {
              setSelected(new Map());
              setFailures([]);
            }}
            onDone={(failed) => {
              setSelected(new Map(failed.map(({ task }) => [task.id, task])));
              setFailures(failed.map(({ task, message }) => `${task.title}: ${message}`));
              void load();
            }}
          />
        ) : (
          <div role="search" className="flex flex-wrap items-center gap-2">
            <EveryoneSwitch />
            <SearchField
              label="Search tasks"
              value={query}
              onChange={setQuery}
              className={cn('w-full md:w-72', isAdmin && 'xl:max-2xl:w-44')}
            />
            <AgentFilter
              value={agent || 'all'}
              onChange={(value) => setParam('agent', value === 'all' ? '' : value)}
              options={agentOptions}
            />
            <FilterSelect
              label="Project"
              value={project || 'all'}
              onChange={(value) => setParam('project', value === 'all' ? '' : value)}
              options={[
                { value: 'all', label: 'All projects' },
                ...projects.map(([id, name]) => ({ value: id, label: name })),
                { value: 'none', label: 'No project' },
              ]}
            />
            {(teams.length > 0 || team) && (
              <FilterSelect
                label="Team"
                value={team || 'all'}
                onChange={(value) => setParam('team', value === 'all' ? '' : value)}
                options={[
                  { value: 'all', label: 'All teams' },
                  ...teams.map(({ id, name }) => ({ value: id, label: name })),
                  ...(team && !teams.some((item) => item.id === team)
                    ? [{ value: team, label: 'This team' }]
                    : []),
                ]}
              />
            )}
            <FilterSelect
              label="Status"
              value={state || 'all'}
              onChange={(value) => setParam('state', value === 'all' ? '' : value)}
              options={[
                { value: 'all', label: 'Any status' },
                ...taskStates
                  .filter((key) => everyone || key !== 'owner')
                  .map((key) => ({ value: key, label: taskStateLabel[key] })),
              ]}
            />
            <div className="md:ml-auto">
              <FilterSelect
                label="Group"
                value={groupBy}
                onChange={(value) => setParam('group', value === 'state' ? '' : value)}
                options={Object.entries(groupLabels).map(([value, label]) => ({ value, label }))}
              />
            </div>
          </div>
        )}
        <div className="mt-3 empty:hidden">
          <FilterSummary
            shown={shown.length}
            total={all.length}
            noun="tasks"
            active={filtering && lists !== undefined}
            onClear={clearFilters}
          />
        </div>
        {rowFailure && (
          <div className="mt-3">
            <FormError>{rowFailure}</FormError>
          </div>
        )}
        <div className="mt-4">
          {error ? (
            <ApiErrorState
              title="Couldn't load tasks"
              error={error}
              onRetry={() => setAttempt((n) => n + 1)}
            />
          ) : !lists ? (
            <LoadingState label="Loading tasks" />
          ) : all.length === 0 ? (
            <EmptyState title="No tasks yet" preview="rows">
              Give an agent something to do: create a task, then run it on a connected computer.
            </EmptyState>
          ) : shown.length === 0 ? (
            <EmptyState title="No tasks match">
              Try other words, or clear the filters to see every task.
            </EmptyState>
          ) : (
            <div className="grid gap-6">
              {groups.map((group) => (
                <section key={group.key} aria-labelledby={`group-${group.key}`}>
                  <h2 id={`group-${group.key}`} className="mb-1">
                    <button
                      type="button"
                      aria-expanded={!group.folded}
                      onClick={() => toggleGroup(group)}
                      className="flex items-center gap-1.5 font-semibold text-ink hover:text-ink-2"
                    >
                      <ChevronRight
                        aria-hidden="true"
                        className={cn('transition-transform', !group.folded && 'rotate-90')}
                      />
                      {group.title}
                      <span className="font-normal text-ink-3">{group.tasks.length}</span>
                    </button>
                  </h2>
                  {!group.folded && (
                    <ul className="grid divide-y divide-line border-y border-line">
                      {group.tasks.map((task) => (
                        <TaskRow
                          key={task.id}
                          task={task}
                          waiting={waiting.get(task.id)}
                          query={query}
                          groupBy={groupBy}
                          showOwner={everyone}
                          picked={selected.has(task.id)}
                          opened={opened === task.id}
                          onPick={() => toggle(task)}
                          onOpen={() => setParam('task', task.id)}
                          onAction={(kind) => rowAction(task, kind)}
                        />
                      ))}
                    </ul>
                  )}
                </section>
              ))}
            </div>
          )}
          {hasMore && (
            <div className="mt-4 flex items-center gap-3">
              {/* Not disabled while it loads: focus would drop out of the page. */}
              <Button onClick={() => void loadMore()}>Load older tasks</Button>
              {more && more !== 'loading' && <FormError>{more.message}</FormError>}
            </div>
          )}
        </div>
      </div>
      {opened && (
        <TaskPanel id={opened} onClose={() => setParam('task', '')} onChanged={() => void load()} />
      )}
    </>
  );
}

function TaskRow(props: {
  task: TaskSummary;
  waiting: Approval[] | undefined;
  query: string;
  groupBy: GroupBy;
  showOwner: boolean;
  picked: boolean;
  opened: boolean;
  onPick: () => void;
  onOpen: () => void;
  onAction: (kind: 'accept' | 'run') => Promise<void>;
}) {
  const { task, query } = props;
  // Someone else's task is read, not picked for an action.
  const mine = task.canEdit !== false;
  const owner = props.showOwner ? task.owner.name : undefined;
  const need = needOf(task, props.waiting);
  const [pending, setPending] = useState(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const act = async (kind: 'accept' | 'run') => {
    setPending(true);
    await props.onAction(kind);
    if (mounted.current) setPending(false);
  };
  return (
    <li
      className={cn(
        'relative flex min-h-11 items-center gap-3 px-2 py-1.5 hover:bg-hover',
        (props.picked || props.opened) && 'bg-selected',
      )}
      onKeyDown={(event) => {
        if (!mine || event.key !== 'x' || event.metaKey || event.ctrlKey || event.altKey) return;
        event.preventDefault();
        props.onPick();
      }}
    >
      {/* Above the link's cover, so a click on the box picks instead of opening. */}
      <span className="relative z-10 flex max-md:hidden">
        {mine ? (
          <Checkbox
            aria-label={`Select ${task.title}`}
            checked={props.picked}
            onCheckedChange={props.onPick}
          />
        ) : (
          <span className="size-4" />
        )}
      </span>
      <TaskStatusMark
        status={task.status}
        run={task.latestRun}
        theirs={!mine}
        className={cn(
          'shrink-0 max-md:w-auto max-md:[&>span:last-child]:sr-only',
          props.showOwner ? 'w-36' : 'w-32',
        )}
      />
      <span className="min-w-0 flex-1">
        {/* The title opens the task beside the list; with a modifier key, its own page. */}
        <Link
          to={`/tasks/${task.id}`}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
            event.preventDefault();
            props.onOpen();
          }}
          className="block truncate font-medium after:absolute after:inset-0"
        >
          <Highlight text={task.title} query={query} />
        </Link>
        {need && <span className="block text-small text-waiting">{needLabel[need]}</span>}
        {/* Narrower than the agent's column: who works on it, under the title. */}
        {props.groupBy !== 'agent' && (
          <span className="block truncate text-small text-ink-3 lg:hidden">
            <Highlight text={task.agent.name} query={query} />
            {owner && (
              <>
                , <Highlight text={owner} query={query} />
              </>
            )}
          </span>
        )}
      </span>
      {props.groupBy !== 'agent' && (
        <span className="flex w-44 shrink-0 items-center gap-2 text-ink-2 max-lg:hidden">
          <AgentTile id={task.agent.id} name={task.agent.name} />
          <span className="min-w-0 truncate">
            <Highlight text={task.agent.name} query={query} />
            {owner && (
              <span className="block truncate text-small text-ink-3">
                <Highlight text={owner} query={query} />
              </span>
            )}
          </span>
        </span>
      )}
      {props.groupBy !== 'project' && (
        <span className="flex w-36 shrink-0 items-center gap-1.5 text-ink-2 max-xl:hidden">
          {task.project && (
            <>
              <Tint id={task.project.id} kind="project" />
              <span className="truncate">
                <Highlight text={task.project.name} query={query} />
              </span>
            </>
          )}
        </span>
      )}
      <span className="w-24 shrink-0 text-right text-small text-ink-3 max-md:hidden">
        {timeAgo(task.latestRun?.at ?? task.createdAt)}
      </span>
      <span className="relative z-10 flex w-20 shrink-0 justify-end">
        {need === 'review' && (
          <Button
            size="sm"
            variant="decision"
            disabled={pending}
            onClick={() => void act('accept')}
          >
            Accept
          </Button>
        )}
        {need === 'failed' && (
          <Button size="sm" disabled={pending} onClick={() => void act('run')}>
            Retry
          </Button>
        )}
        {(need === 'approve' || need === 'answer') && (
          <Button size="sm" variant="decision" onClick={props.onOpen}>
            {need === 'answer' ? 'Answer' : 'Review'}
          </Button>
        )}
      </span>
    </li>
  );
}

/**
 * The teams to filter by, A to Z. A failure leaves the filter out: the tasks still load, and a
 * team in the address still applies.
 */
function useTeams(everyone: boolean) {
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  useEffect(() => {
    let current = true;
    api<{ teams: TeamSummary[] }>(everyone ? '/api/teams?all=true' : '/api/teams').then(
      (data) => current && setTeams(data.teams.toSorted((a, b) => a.name.localeCompare(b.name))),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [everyone]);
  return teams;
}
