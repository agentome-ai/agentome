import { describe, expect, it } from 'vitest';
import { sidebarStatus, type LastRun } from './agents-data';

const now = Date.parse('2026-12-08T12:00:00Z');
const run = (status: NonNullable<LastRun>['status'], hoursAgo: number): LastRun => ({
  id: 'run-1',
  taskId: null,
  status,
  at: new Date(now - hoursAgo * 3_600_000).toISOString(),
});

describe('sidebarStatus', () => {
  it('shows a live run however old', () => {
    expect(sidebarStatus(run('running', 72), [], now)).toBe('running');
    expect(sidebarStatus(run('waiting_approval', 72), ['run-1'], now)).toBe('waiting_approval');
  });

  it('shows a failed run for a day until it is opened', () => {
    expect(sidebarStatus(run('failed', 2), [], now)).toBe('failed');
    expect(sidebarStatus(run('failed', 2), ['run-1'], now)).toBeUndefined();
    expect(sidebarStatus(run('failed', 25), [], now)).toBeUndefined();
  });

  it('leaves out finished runs and agents that never ran', () => {
    expect(sidebarStatus(run('done', 1), [], now)).toBeUndefined();
    expect(sidebarStatus(null, [], now)).toBeUndefined();
  });
});
