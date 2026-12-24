import { ExternalLink, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { type ApiError, api, asApiError, timeAgo } from '../api';
import { WaitingHere } from '../approvals/waiting-here';
import { ApiErrorState } from '../session';
import { ViewOnly } from '../shell/everyone';
import { LoadingState } from '../shell/states';
import { cn } from '../ui/cn';
import { Button } from '../ui/button';
import { FormError } from '../ui/field';
import { Status, statusLabel } from '../ui/status';
import { AgentTile, Tint } from '../ui/tint';
import { Prose } from './prose';
import { TaskChangesSection } from './task-changes';
import { TaskResult } from './task-result';
import { TaskStatusMark } from './task-status';
import { isInWork, type Task } from './tasks-data';

/** Mark as done: the person accepts what the agent did. */
export const acceptTask = (id: string) =>
  api<Task>(`/api/tasks/${id}`, { method: 'PATCH', body: { status: 'done' } });

/** Run the task again, after a failure or with what was said since. */
export const runTask = (id: string) => api(`/api/tasks/${id}/run`, { method: 'POST' });

/**
 * A task beside the list it was picked from, as an inbox opens a message: its result first, the
 * changes it made, what it was asked and its runs, with what the person can do about it. Open
 * full page leads to the task's own page, where it is edited.
 */
export function TaskPanel(props: {
  id: string;
  onClose: () => void;
  /** After the person changed the task here: the list loads it again. */
  onChanged: () => void;
}) {
  const { id, onClose, onChanged } = props;
  const [task, setTask] = useState<Task>();
  const [error, setError] = useState<ApiError>();
  const [pending, setPending] = useState<'accept' | 'run'>();
  const [failure, setFailure] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  const load = useCallback(
    () =>
      api<Task>(`/api/tasks/${id}`).then(
        (loaded) => {
          setTask(loaded);
          setError(undefined);
        },
        (caught: unknown) => setError(asApiError(caught)),
      ),
    [id],
  );
  useEffect(() => {
    setTask(undefined);
    setFailure(undefined);
    void load();
  }, [load, attempt]);

  // Opening a task takes the focus into the panel, so the keyboard need not cross the list;
  // closing gives it back to what opened it.
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !panel.current?.contains(active)
    )
      opener.current = active;
    panel.current?.focus({ preventScroll: true });
  }, [id]);
  useEffect(
    () => () => {
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
    },
    [],
  );

  // Esc closes the panel, unless a dialog or a field takes it first.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('[role=dialog], input, textarea')) {
        return;
      }
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function act(kind: 'accept' | 'run') {
    setPending(kind);
    setFailure(undefined);
    try {
      await (kind === 'accept' ? acceptTask(id) : runTask(id));
      await load();
      onChanged();
    } catch (caught) {
      setFailure(asApiError(caught).message);
    } finally {
      setPending(undefined);
    }
  }

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Task"
      className="fixed inset-y-0 right-0 z-30 flex w-full flex-col border-l border-line bg-paper shadow-overlay outline-none md:w-[min(560px,48vw)]"
    >
      <div className="flex h-13 shrink-0 items-center gap-2 border-b border-line px-4">
        <Button asChild size="sm" variant="quiet" className="-ml-2">
          <Link to={`/tasks/${id}`}>
            <ExternalLink />
            Open full page
          </Link>
        </Button>
        <Button
          size="icon-sm"
          variant="quiet"
          aria-label="Close"
          onClick={onClose}
          className="ml-auto"
        >
          <X />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-16">
        {error ? (
          <ApiErrorState
            title="Couldn't load the task"
            error={error}
            onRetry={() => setAttempt((n) => n + 1)}
          />
        ) : !task ? (
          <LoadingState label="Loading the task" />
        ) : (
          <>
            <h2 className="mb-2 text-section font-semibold">{task.title}</h2>
            <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-small text-ink-2">
              <TaskStatusMark
                status={task.status}
                run={task.latestRun}
                theirs={task.canEdit === false}
              />
              <span className="inline-flex items-center gap-1.5">
                <AgentTile id={task.agent.id} name={task.agent.name} />
                {task.agent.name}
              </span>
              {task.project && (
                <span className="inline-flex items-center gap-1.5">
                  <Tint id={task.project.id} kind="project" />
                  {task.project.name}
                </span>
              )}
            </div>
            {task.canEdit === false && <ViewOnly owner={task.owner} className="mb-6" />}
            <div className={cn('mb-6 flex flex-wrap gap-2', task.canEdit === false && 'hidden')}>
              {task.status !== 'done' && (
                <Button
                  variant={task.status === 'review' ? 'primary' : 'secondary'}
                  disabled={pending !== undefined || isInWork(task)}
                  onClick={() => void act('accept')}
                >
                  {task.status === 'review' ? 'Accept' : 'Mark as done'}
                </Button>
              )}
              {task.agent.status !== 'archived' && !isInWork(task) && (
                <Button disabled={pending !== undefined} onClick={() => void act('run')}>
                  {task.latestRun ? 'Run again' : 'Run'}
                </Button>
              )}
            </div>
            {failure && (
              <div className="mb-4">
                <FormError>{failure}</FormError>
              </div>
            )}
            <WaitingHere which={(call) => call.task?.id === task.id} className="mb-6" />
            <TaskResult task={task} />
            <TaskChangesSection task={task} />
            {task.body.trim() && (
              <section aria-labelledby={`panel-description-${task.id}`} className="mb-8">
                <h3 id={`panel-description-${task.id}`} className="mb-2 text-section">
                  Description
                </h3>
                <Prose className="text-ink-2">{task.body}</Prose>
              </section>
            )}
            {task.runs.length > 0 && (
              <section aria-labelledby={`panel-runs-${task.id}`}>
                <h3 id={`panel-runs-${task.id}`} className="mb-2 text-section">
                  Runs
                </h3>
                <ul className="grid divide-y divide-line rounded-xl border border-line">
                  {task.runs.map((run) => (
                    <li key={run.id}>
                      <Link
                        to={`/runs/${run.id}`}
                        className="flex items-center gap-3 px-3 py-2 hover:bg-hover"
                      >
                        <Status status={run.status}>
                          <span>{statusLabel(run.status)}</span>
                        </Status>
                        <span className="ml-auto text-small text-ink-3">
                          {run.usd ? `$${run.usd} · ` : ''}
                          {timeAgo(run.endedAt ?? run.startedAt ?? run.createdAt)}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
