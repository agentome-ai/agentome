import { useState } from 'react';
import { Link } from 'react-router';
import { timeAgo } from '../api';
import { cn } from '../ui/cn';
import { Status, statusLabel } from '../ui/status';
import { Prose } from './prose';
import type { Task } from './tasks-data';

/** The newest run that ended with a report: what the agent says it did. */
export const resultOf = (task: Pick<Task, 'runs'>) =>
  [...task.runs]
    .filter((run) => run.endedAt && run.summary)
    .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))[0];

/**
 * A task's result first, as the person comes to a task to see what came of it: the report of
 * its newest run that has one, with that run's outcome. Nothing before any run has reported.
 */
export function TaskResult({ task, className }: { task: Task; className?: string }) {
  const run = resultOf(task);
  const [whole, setWhole] = useState(false);
  if (!run?.summary) return null;
  const long = run.summary.length > 1200;
  return (
    <section aria-labelledby={`result-${task.id}`} className={cn('mb-8', className)}>
      <div className="mb-2 flex items-baseline gap-3">
        <h2 id={`result-${task.id}`} className="text-section">
          Result
        </h2>
        <Link to={`/runs/${run.id}`} className="text-small text-ink-3 hover:text-ink">
          <Status status={run.status}>
            <span>
              {statusLabel(run.status)}, {timeAgo(run.endedAt ?? run.createdAt)}
            </span>
          </Status>
        </Link>
      </div>
      <div className="rounded-xl border border-line bg-raised px-4 py-3 text-ink">
        <div className={cn(long && !whole && 'max-h-60 overflow-hidden')}>
          <Prose>{run.summary}</Prose>
        </div>
        {long && (
          <button
            type="button"
            onClick={() => setWhole(!whole)}
            className="mt-1.5 text-small text-ink-2 underline underline-offset-2"
          >
            {whole ? 'Show less' : 'Show all'}
          </button>
        )}
      </div>
    </section>
  );
}
