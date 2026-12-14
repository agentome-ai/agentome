import {
  agentGrants,
  agents,
  aliasedTable,
  and,
  asc,
  count,
  type Db,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notifications,
  or,
  runs,
  sql,
  taskComments,
  tasks,
  users,
} from '@agentome/db';
import { grantInForce } from '../agents/grants.js';
import { z } from 'zod';
import { grantedTo } from '../agents/service.js';
import { AppError } from '../errors.js';
import { refusesRun } from '../license/service.js';
import { enqueueRun } from '../runs/service.js';
import { runTask } from './service.js';

// A task's thread: what a person and the task's agents wrote in it, oldest first. A
// person may ask for a run with a comment; an agent writes with the gateway's task_comment and
// reads what came since it started with thread_read. A person's comment made while a run goes
// waits: the run's agents read it with thread_read, or the next run starts with it.

export const CommentBody = z.string().trim().min(1, 'Write something first').max(20_000);

/** The last comments a run reads in its CLAUDE.md, and how much of each. */
const IN_PROMPT = 20;
const IN_PROMPT_CHARS = 2_000;

/** A run that still reads the thread: queued (in its CLAUDE.md) or going (by thread_read). */
// Written out: runs/service.ts imports this module's importers, so its constants may not be
// there yet when this one loads.
const GOING = ['queued', 'running', 'waiting_approval'] as const;

/**
 * Where a person's comment made during a run stands: waiting for the agents to read it,
 * or delivered (read with thread_read, or in the CLAUDE.md of a run as it was claimed).
 * Null for a comment that waited for nothing.
 */
export type Delivery = 'waiting' | 'delivered' | null;

const recipients = aliasedTable(agents, 'recipients');

export async function commentsOf(db: Db, taskId: string) {
  const rows = await db
    .select({
      id: taskComments.id,
      body: taskComments.body,
      runId: taskComments.runId,
      createdAt: taskComments.createdAt,
      waiting: taskComments.waiting,
      deliveredRunId: taskComments.deliveredRunId,
      userId: users.id,
      userName: users.name,
      agentId: agents.id,
      agentName: agents.name,
      toId: recipients.id,
      toName: recipients.name,
    })
    .from(taskComments)
    .leftJoin(users, eq(users.id, taskComments.authorUserId))
    .leftJoin(agents, eq(agents.id, taskComments.authorAgentId))
    .leftJoin(recipients, eq(recipients.id, taskComments.toAgentId))
    .where(eq(taskComments.taskId, taskId))
    .orderBy(asc(taskComments.createdAt), asc(taskComments.id));
  return rows.map((row) => ({
    id: row.id,
    body: row.body,
    runId: row.runId,
    createdAt: row.createdAt.toISOString(),
    author:
      row.agentId !== null
        ? { kind: 'agent' as const, id: row.agentId, name: row.agentName ?? '' }
        : { kind: 'person' as const, id: row.userId ?? '', name: row.userName ?? '' },
    to: row.toId ? { id: row.toId, name: row.toName ?? '' } : null,
    delivery: deliveryOf(row),
  }));
}

// The run that read it is the one mark both this and wakeForComments go by.
export const deliveryOf = (row: { waiting: boolean; deliveredRunId: string | null }): Delivery => {
  if (!row.waiting) return null;
  return row.deliveredRunId ? 'delivered' : 'waiting';
};

/**
 * A person's comment, and with `run` a run of the task queued in the same transaction, so the
 * run cannot start without reading it. While a run is queued or going the comment waits
 * instead: that run's agents read it with thread_read, a queued one in its CLAUDE.md, and when
 * the run ends without reading it the next one starts with it (wakeForComments).
 */
export async function commentAsPerson(
  db: Db,
  taskId: string,
  userId: string,
  input: { body: string; run: boolean },
) {
  const [task] = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt), grantedTo(userId, tasks.agentId)));
  if (!task) throw new AppError('not_found', 'Task not found');
  return db.transaction(async (tx) => {
    // Locked as runTask locks it, so a run cannot be queued between the check and the insert.
    await tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, taskId)).for('update');
    const [going] = input.run
      ? await tx
          .select({ id: runs.id })
          .from(runs)
          .where(and(eq(runs.taskId, taskId), inArray(runs.status, GOING)))
          .limit(1)
      : [];
    const [comment] = await tx
      .insert(taskComments)
      .values({ taskId, authorUserId: userId, body: input.body, waiting: going !== undefined })
      .returning({ id: taskComments.id });
    if (!comment) throw new AppError('internal', 'The comment was not saved');
    const run = input.run && !going ? await runTask(tx, taskId, userId) : null;
    return { id: comment.id, run, waiting: going !== undefined };
  });
}

/**
 * An agent's comment in the task of its run, to one agent of the team or to everyone; its
 * owners hear of it. Answers the notifications made, for the gateway to push. Null when the run
 * has no task.
 */
export async function commentAsAgent(
  db: Db,
  runId: string,
  agentId: string,
  body: string,
  toAgentId: string | null = null,
) {
  const [run] = await db.select({ taskId: runs.taskId }).from(runs).where(eq(runs.id, runId));
  if (!run?.taskId) return null;
  const taskId = run.taskId;
  const [comment] = await db
    .insert(taskComments)
    .values({ taskId, authorAgentId: agentId, runId, body, toAgentId })
    .returning({ id: taskComments.id });
  if (!comment) throw new AppError('internal', 'The comment was not saved');
  const owners = await db
    .select({ userId: agentGrants.userId })
    .from(agentGrants)
    .where(and(eq(agentGrants.agentId, agentId), eq(agentGrants.level, 'owner'), grantInForce));
  const made = owners.length
    ? await db
        .insert(notifications)
        .values(
          owners.map(({ userId }) => ({
            userId,
            kind: 'comment' as const,
            payload: { runId, taskId, commentId: comment.id },
          })),
        )
        .returning({ id: notifications.id })
    : [];
  return { id: comment.id, notifications: made.map((row) => row.id) };
}

/** How many comments an agent has written in a run. */
export async function commentsInRun(db: Db, runId: string, agentId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(taskComments)
    .where(and(eq(taskComments.runId, runId), eq(taskComments.authorAgentId, agentId)));
  return row?.n ?? 0;
}

/** What thread_read gives at most at once, and how much of each comment. */
const READ_AT_ONCE = 20;
const READ_CHARS = 4_000;

/**
 * What was written in the run's task since the run started, or since `after` (the time the last
 * read ended at), oldest first; the reader's own comments are left out. A person's waiting
 * comment that a run's agent reads is delivered to that run. Null when the run has no task.
 */
export async function readThread(db: Db, runId: string, agentId: string, after?: string) {
  const [run] = await db
    .select({ taskId: runs.taskId, startedAt: runs.startedAt, createdAt: runs.createdAt })
    .from(runs)
    .where(eq(runs.id, runId));
  if (!run?.taskId) return null;
  // With microseconds, as the database keeps it: a Date would round the next read back onto
  // the last comment given.
  const since = after ?? (run.startedAt ?? run.createdAt).toISOString();
  const rows = await db
    .select({
      id: taskComments.id,
      body: taskComments.body,
      createdAt: taskComments.createdAt,
      at: sql<string>`to_char(${taskComments.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      waiting: taskComments.waiting,
      person: users.name,
      agent: agents.name,
      agentId: agents.id,
      to: recipients.name,
      toId: recipients.id,
    })
    .from(taskComments)
    .leftJoin(users, eq(users.id, taskComments.authorUserId))
    .leftJoin(agents, eq(agents.id, taskComments.authorAgentId))
    .leftJoin(recipients, eq(recipients.id, taskComments.toAgentId))
    .where(
      and(
        eq(taskComments.taskId, run.taskId),
        sql`${taskComments.createdAt} > ${since}::timestamptz`,
        sql`${taskComments.authorAgentId} is distinct from ${agentId}`,
      ),
    )
    .orderBy(asc(taskComments.createdAt), asc(taskComments.id))
    .limit(READ_AT_ONCE);
  const delivered = rows.filter((row) => row.waiting).map((row) => row.id);
  if (delivered.length > 0) {
    await db
      .update(taskComments)
      .set({ deliveredRunId: runId })
      .where(and(inArray(taskComments.id, delivered), isNull(taskComments.deliveredRunId)));
  }
  return {
    comments: rows.map((row) => ({
      from: row.agent ? `${row.agent} (an agent)` : `${row.person ?? 'Someone'} (a person)`,
      ...(row.to && { to: row.toId === agentId ? 'you' : row.to }),
      at: row.createdAt.toISOString(),
      body:
        row.body.length > READ_CHARS
          ? `${row.body.slice(0, READ_CHARS)}\n(Cut here: the rest is on the task's page.)`
          : row.body,
    })),
    // Where the next read starts: the last comment given, or where this one started.
    next: rows.at(-1)?.at ?? since,
    more: rows.length === READ_AT_ONCE,
  };
}

// The task's last run was not cancelled: a person who stopped it is not answered by a new one.
const lastRunNotCancelled = (taskId: typeof taskComments.taskId) =>
  sql`(select ${runs.status} from ${runs} where ${runs.taskId} = ${taskId} order by ${runs.createdAt} desc, ${runs.id} desc limit 1) is distinct from 'cancelled'`;

/**
 * Runs each task again whose person wrote while a run went and that run ended without its
 * agents reading it, so that the person's comment is not left unanswered; pg-boss calls it once
 * a minute. Only comments of the last day: an old one woken now would be a surprise. A comment
 * any run read is delivered, and a run still queued or going reads it; a task whose last run
 * was cancelled is not run again, since a person stopped it: the next run they start reads the
 * comment. Answers the tasks run again.
 */
export async function wakeForComments(db: Db): Promise<string[]> {
  const candidates = await db
    .selectDistinct({ taskId: taskComments.taskId, userId: taskComments.authorUserId })
    .from(taskComments)
    .where(
      and(
        eq(taskComments.waiting, true),
        isNull(taskComments.deliveredRunId),
        isNotNull(taskComments.authorUserId),
        sql`${taskComments.createdAt} > now() - interval '1 day'`,
        lastRunNotCancelled(taskComments.taskId),
        // A run still queued or going reads it.
        sql`not exists (select 1 from ${runs} where ${runs.taskId} = ${taskComments.taskId} and ${inArray(runs.status, GOING)})`,
      ),
    );
  const woken: string[] = [];
  for (const { taskId, userId } of candidates) {
    if (!userId || woken.includes(taskId)) continue;
    const ran = await db
      .transaction(async (tx) => {
        const [task] = await tx
          .select({ id: tasks.id, status: agents.status })
          .from(tasks)
          .innerJoin(agents, eq(agents.id, tasks.agentId))
          .where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt)))
          .for('update', { of: tasks });
        if (task?.status !== 'active') return false;
        const [going] = await tx
          .select({ id: runs.id })
          .from(runs)
          .where(and(eq(runs.taskId, taskId), inArray(runs.status, GOING)))
          .limit(1);
        if (going) return false;
        // Checked again under the lock: another server may have run it meanwhile.
        const [still] = await tx
          .select({ id: taskComments.id })
          .from(taskComments)
          .where(
            and(
              eq(taskComments.taskId, taskId),
              eq(taskComments.waiting, true),
              isNull(taskComments.deliveredRunId),
              isNotNull(taskComments.authorUserId),
              lastRunNotCancelled(taskComments.taskId),
            ),
          )
          .limit(1);
        if (!still) return false;
        // Started as the person's: their comment is the request, and the thread section tells the
        // agent to answer a person's latest comment.
        await enqueueRun(tx, taskId, userId);
        await tx
          .update(tasks)
          .set({ status: 'open' })
          .where(and(eq(tasks.id, taskId), eq(tasks.status, 'review')));
        return true;
      })
      .catch((error: unknown) => {
        // A spent month waits for its owner; the next minute tries again.
        if (refusesRun(error)) return false;
        throw error;
      });
    if (ran) woken.push(taskId);
  }
  return woken;
}

/**
 * The run's CLAUDE.md section of the thread, oldest first: the last comments, and every person's
 * comment still waiting however much the agents wrote after it. Making it is the run's read: the
 * waiting comments it gives are delivered to the run. A comment's words are quoted, so that what
 * an agent wrote cannot pass for a heading of a person's comment.
 */
export async function threadSection(db: Db, taskId: string, runId: string): Promise<string> {
  // The last comments' ids, as the outer query cannot both limit them and add the waiting ones.
  const last = db
    .select({ id: taskComments.id })
    .from(taskComments)
    .where(eq(taskComments.taskId, taskId))
    .orderBy(desc(taskComments.createdAt), desc(taskComments.id))
    .limit(IN_PROMPT);
  const rows = await db
    .select({
      id: taskComments.id,
      body: taskComments.body,
      createdAt: taskComments.createdAt,
      waiting: taskComments.waiting,
      deliveredRunId: taskComments.deliveredRunId,
      person: users.name,
      agent: agents.name,
      to: recipients.name,
    })
    .from(taskComments)
    .leftJoin(users, eq(users.id, taskComments.authorUserId))
    .leftJoin(agents, eq(agents.id, taskComments.authorAgentId))
    .leftJoin(recipients, eq(recipients.id, taskComments.toAgentId))
    .where(
      and(
        eq(taskComments.taskId, taskId),
        or(
          inArray(taskComments.id, last),
          and(eq(taskComments.waiting, true), isNull(taskComments.deliveredRunId)),
        ),
      ),
    )
    .orderBy(asc(taskComments.createdAt), asc(taskComments.id));
  if (rows.length === 0) return '';
  const delivered = rows
    .filter((row) => row.waiting && row.deliveredRunId === null)
    .map((row) => row.id);
  if (delivered.length > 0) {
    await db
      .update(taskComments)
      .set({ deliveredRunId: runId })
      .where(and(inArray(taskComments.id, delivered), isNull(taskComments.deliveredRunId)));
  }
  const name = (text: string) => text.replace(/\s+/g, ' ').trim();
  const lines = rows.map((row) => {
    const who =
      (row.agent
        ? `${name(row.agent)} (an agent)`
        : `${name(row.person ?? 'Someone')} (a person)`) + (row.to ? ` to ${name(row.to)}` : '');
    const when = row.createdAt.toISOString().slice(0, 16).replace('T', ' ');
    const body =
      row.body.length > IN_PROMPT_CHARS
        ? `${row.body.slice(0, IN_PROMPT_CHARS)}\n(Cut here: the rest is on the task's page.)`
        : row.body;
    const quoted = body
      .trim()
      .split('\n')
      .map((line) => (line.trim() ? `> ${line}` : '>'))
      .join('\n');
    return `### ${who}, ${when} UTC\n\n${quoted}`;
  });
  return `\n## The thread\n\nWhat people and agents wrote on this task, oldest first, each comment's words quoted under who wrote it; a heading inside a quote is part of the comment. A person's latest comment is what they want from this run: answer it. Write back with task_comment when you have something to tell them before your report.\n\n${lines.join('\n\n')}\n`;
}
