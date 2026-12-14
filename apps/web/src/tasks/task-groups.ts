import type { Approval } from '../approvals/approvals-data';
import type { TaskSummary } from './tasks-data';

// Where a task stands for the person, as Team and Tasks group it: what needs them first, then
// what the agents are doing, what waits its turn, and what is done.

export type TaskState = 'needs' | 'working' | 'queue' | 'done';

export const taskStates: TaskState[] = ['needs', 'working', 'queue', 'done'];

export const taskStateLabel: Record<TaskState, string> = {
  needs: 'Needs you',
  working: 'Working',
  queue: 'Queue',
  done: 'Done',
};

/** What the person is asked for on a task that needs them, in a few words. */
export type NeedReason = 'approve' | 'answer' | 'review' | 'failed';

export const needLabel: Record<NeedReason, string> = {
  approve: 'Approve a step',
  answer: 'Answer a question',
  review: 'Review the result',
  failed: 'Run failed',
};

/** The calls waiting for the person, by the task they are on. */
export function waitingByTask(approvals: Approval[] | undefined): Map<string, Approval[]> {
  const byTask = new Map<string, Approval[]>();
  for (const call of approvals ?? []) {
    if (!call.task) continue;
    byTask.set(call.task.id, [...(byTask.get(call.task.id) ?? []), call]);
  }
  return byTask;
}

/** Why the task needs the person, if it does. */
export function needOf(task: TaskSummary, waiting: Approval[] = []): NeedReason | undefined {
  if (task.status === 'done') return undefined;
  if (waiting.some((call) => call.tool === 'ask_owner')) return 'answer';
  if (waiting.length > 0 || task.latestRun?.status === 'waiting_approval') return 'approve';
  if (task.latestRun?.status === 'failed') return 'failed';
  if (task.status === 'review') return 'review';
  return undefined;
}

export function stateOf(task: TaskSummary, waiting: Approval[] = []): TaskState {
  if (task.status === 'done') return 'done';
  if (needOf(task, waiting)) return 'needs';
  if (task.latestRun?.status === 'running') return 'working';
  return 'queue';
}
