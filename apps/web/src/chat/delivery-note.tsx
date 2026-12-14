import { CheckCheck, Clock3 } from 'lucide-react';
import type { TaskComment } from '../tasks/tasks-data';
import { cn } from '../ui/cn';

/**
 * Under a person's message written while an agent worked: it waits until the agent reads it, so
 * a message during the work does not look lost, then says it was read. A task's thread says who
 * reads it after the current step; the chat says so in its own words (`waiting`, `read`).
 */
export function DeliveryNote(props: {
  delivery: TaskComment['delivery'];
  by: string;
  waiting?: string;
  read?: string;
  className?: string;
}) {
  if (props.delivery === 'waiting') {
    return (
      <span
        role="status"
        className={cn('mt-1 flex items-center gap-1.5 text-small text-waiting', props.className)}
      >
        <Clock3 aria-hidden="true" className="size-3.5 shrink-0" />
        {props.waiting ?? `${props.by} is working and reads this after the current step.`}
      </span>
    );
  }
  if (props.delivery === 'delivered') {
    return (
      <span
        role="status"
        className={cn('mt-1 flex items-center gap-1.5 text-small text-ink-3', props.className)}
      >
        <CheckCheck aria-hidden="true" className="size-3.5 shrink-0" />
        {props.read ?? `Read by ${props.by === 'The team' ? 'the team' : props.by}`}
      </span>
    );
  }
  return null;
}
