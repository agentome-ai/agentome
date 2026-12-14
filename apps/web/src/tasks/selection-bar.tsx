import { useEffect, useState } from 'react';
import { api, asApiError } from '../api';
import { Button } from '../ui/button';
import * as D from '../ui/dialog';
import { FormError } from '../ui/field';
import type { TaskStatus, TaskSummary } from './tasks-data';

// What a picked task can be moved to; each is the status a person sets on the task's own page.
const moves: [TaskStatus, string][] = [
  ['done', 'Mark as done'],
  ['review', 'Move to review'],
  ['open', 'Reopen'],
];

/**
 * The picked tasks' actions, in place of the filters. One request per task: a task that is
 * refused, such as one whose run goes, stays picked and is named with the reason.
 */
export function SelectionBar(props: {
  tasks: TaskSummary[];
  failures: string[];
  onClear: () => void;
  onDone: (failed: { task: TaskSummary; message: string }[]) => void;
}) {
  const { tasks, failures } = props;
  const [pending, setPending] = useState(false);
  const [asking, setAsking] = useState(false);

  // Esc lets go of the picked tasks, unless the delete dialog takes it first.
  const { onClear } = props;
  useEffect(() => {
    if (asking) return;
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClear();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [asking, onClear]);

  async function each(request: (task: TaskSummary) => Promise<unknown>) {
    setPending(true);
    const results = await Promise.allSettled(tasks.map(request));
    const failed = tasks.flatMap((task, i) => {
      const result = results[i];
      return result?.status === 'rejected'
        ? [{ task, message: asApiError(result.reason).message }]
        : [];
    });
    setPending(false);
    setAsking(false);
    props.onDone(failed);
  }

  const move = (status: TaskStatus) =>
    each((task) => api(`/api/tasks/${task.id}`, { method: 'PATCH', body: { status } }));
  const remove = () => each((task) => api(`/api/tasks/${task.id}`, { method: 'DELETE' }));
  const count = tasks.length === 1 ? '1 task' : `${tasks.length} tasks`;

  return (
    <div className="flex flex-col gap-2">
      <div role="toolbar" aria-label="Selected tasks" className="flex flex-wrap items-center gap-2">
        <span className="mr-2 text-ink-2" aria-live="polite">
          {tasks.length} selected
        </span>
        {moves.map(([status, label]) => (
          <Button key={status} disabled={pending} onClick={() => void move(status)}>
            {label}
          </Button>
        ))}
        <D.Dialog open={asking} onOpenChange={setAsking}>
          <D.DialogTrigger asChild>
            <Button variant="quiet" className="hover:text-failed" disabled={pending}>
              Delete
            </Button>
          </D.DialogTrigger>
          <D.DialogContent>
            <D.DialogTitle>Delete {count}?</D.DialogTitle>
            <D.DialogDescription>
              They leave the task lists and take no more runs. Their runs and what they cost stay in
              the agents&apos; and the projects&apos; history. A task whose run goes is not deleted.
            </D.DialogDescription>
            <D.DialogFooter>
              <D.DialogClose asChild>
                <Button variant="secondary">Cancel</Button>
              </D.DialogClose>
              <Button variant="danger" disabled={pending} onClick={() => void remove()}>
                Delete {count}
              </Button>
            </D.DialogFooter>
          </D.DialogContent>
        </D.Dialog>
        <Button variant="quiet" onClick={onClear}>
          Clear
        </Button>
      </div>
      {failures.length > 0 && (
        <FormError>
          {failures.length === 1 ? 'Not changed: ' : `${failures.length} not changed: `}
          {failures.join('; ')}
        </FormError>
      )}
    </div>
  );
}
