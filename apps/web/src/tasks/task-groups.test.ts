import { describe, expect, it } from 'vitest';
import type { Approval } from '../approvals/approvals-data';
import type { TaskSummary } from './tasks-data';
import { needOf, stateOf, waitingByTask } from './task-groups';

const task = (status: TaskSummary['status'], run: string | null): TaskSummary => ({
  id: 't1',
  title: 'Task',
  agent: { id: 'a1', name: 'Agent' },
  owner: { id: 'u1', name: 'Ann' },
  status,
  source: 'manual',
  repository: null,
  createdBy: { id: 'u1', name: 'Ann' },
  createdAt: '2026-12-01T10:00:00Z',
  latestRun: run ? { id: 'r1', status: run as 'running', at: '2026-12-01T10:00:00Z' } : null,
  changeRequest: null,
  repositoryFromProject: false,
  project: null,
});
const call = (tool: string): Approval => ({
  id: 'c1',
  tool,
  input: {},
  runId: 'r1',
  agent: { id: 'a1', name: 'Agent' },
  task: { id: 't1', title: 'Task', repository: null },
  createdAt: '2026-12-01T10:00:00Z',
});

describe('where a task stands', () => {
  it('needs the person for a question, a step to approve, a failed run or a result', () => {
    expect(needOf(task('open', 'running'), [call('ask_owner')])).toBe('answer');
    expect(needOf(task('open', 'waiting_approval'))).toBe('approve');
    expect(needOf(task('open', 'failed'))).toBe('failed');
    expect(needOf(task('review', 'done'))).toBe('review');
    expect(needOf(task('done', 'failed'))).toBeUndefined();
  });

  it('is working while its run goes, in the queue until then, and done when marked so', () => {
    expect(stateOf(task('open', 'running'))).toBe('working');
    expect(stateOf(task('open', 'queued'))).toBe('queue');
    expect(stateOf(task('open', null))).toBe('queue');
    expect(stateOf(task('review', 'done'))).toBe('needs');
    expect(stateOf(task('done', 'done'))).toBe('done');
    // Someone else's, as an admin reads it: its owner's to review, not theirs.
    const theirs = { ...task('review', 'done'), canEdit: false };
    expect(needOf(theirs)).toBeUndefined();
    expect(stateOf(theirs)).toBe('owner');
  });

  it('files the waiting calls under their tasks', () => {
    const byTask = waitingByTask([call('ask_owner'), { ...call('Bash'), task: null }]);
    expect([...byTask.keys()]).toEqual(['t1']);
  });
});
