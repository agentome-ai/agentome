import {
  agents,
  and,
  chatMessages,
  type Db,
  desc,
  eq,
  inArray,
  runs,
  type SQL,
  sql,
  type SQLWrapper,
  taskComments,
  tasks,
  teams,
  users,
} from '@agentome/db';
import { z } from 'zod';
import { keysOf } from '../agents/team.js';
import { AppError } from '../errors.js';
import { enqueueChatRun } from '../runs/service.js';
import { teamFor } from '../teams/service.js';
import { atOf, chatRunsOf, GOING, recipients } from './chat-run.js';
import { deliveryOf } from './thread.js';

// Team chat (beta): people write to a team, and its lead reads every message in a run of its
// own with no task, a chat run (chat-run.ts). The lead answers there, and starts a task only for
// work; the page shows the chat's messages and the threads of the tasks it started, by time.

export const ChatPost = z.object({
  body: z.string().trim().min(1, 'Write something first').max(20_000),
  // An agent of the team, by id or key, that a person picked with @.
  to: z.string().trim().min(1).max(60).optional(),
});

/** The tasks a team's chat started: the lead's messages link them. */
const chatTasksOf = (teamId: string) =>
  sql`(select linked.task_id from ${chatMessages} linked where linked.team_id = ${teamId} and linked.task_id is not null)`;

export type ChatMessageView = {
  id: string;
  kind: 'chat' | 'comment';
  author: { kind: 'person' | 'agent'; id: string; name: string };
  to: { id: string; name: string } | null;
  body: string;
  createdAt: string;
  task: { id: string; title: string; status: string } | null;
  delivery: 'waiting' | 'delivered' | null;
};

/** Messages of the chat, newest first, as the feed shows them. */
async function chatRows(db: Db, where: SQL | undefined, limit: number) {
  const rows = await db
    .select({
      id: chatMessages.id,
      at: atOf(chatMessages.createdAt),
      body: chatMessages.body,
      deliveredRunId: chatMessages.deliveredRunId,
      userId: users.id,
      userName: users.name,
      agentId: agents.id,
      agentName: agents.name,
      toId: recipients.id,
      toName: recipients.name,
      taskId: tasks.id,
      taskTitle: tasks.title,
      taskStatus: tasks.status,
    })
    .from(chatMessages)
    .leftJoin(users, eq(users.id, chatMessages.authorUserId))
    .leftJoin(agents, eq(agents.id, chatMessages.authorAgentId))
    .leftJoin(recipients, eq(recipients.id, chatMessages.toAgentId))
    .leftJoin(tasks, eq(tasks.id, chatMessages.taskId))
    .where(where)
    .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
    .limit(limit);
  return rows.map((row): ChatMessageView => ({
    ...view('chat', row),
    // A person's message waits until a chat run reads it.
    delivery: row.agentId ? null : row.deliveredRunId ? 'delivered' : 'waiting',
  }));
}

/** Comments in the threads of the tasks the chat started, newest first. */
async function commentRows(db: Db, where: SQL | undefined, limit: number) {
  const rows = await db
    .select({
      id: taskComments.id,
      at: atOf(taskComments.createdAt),
      body: taskComments.body,
      waiting: taskComments.waiting,
      deliveredRunId: taskComments.deliveredRunId,
      userId: users.id,
      userName: users.name,
      agentId: agents.id,
      agentName: agents.name,
      toId: recipients.id,
      toName: recipients.name,
      taskId: tasks.id,
      taskTitle: tasks.title,
      taskStatus: tasks.status,
    })
    .from(taskComments)
    .innerJoin(tasks, eq(tasks.id, taskComments.taskId))
    .leftJoin(users, eq(users.id, taskComments.authorUserId))
    .leftJoin(agents, eq(agents.id, taskComments.authorAgentId))
    .leftJoin(recipients, eq(recipients.id, taskComments.toAgentId))
    .where(where)
    .orderBy(desc(taskComments.createdAt), desc(taskComments.id))
    .limit(limit);
  return rows.map((row): ChatMessageView => ({
    ...view('comment', row),
    delivery: deliveryOf(row),
  }));
}

function view(
  kind: 'chat' | 'comment',
  row: {
    id: string;
    at: string;
    body: string;
    userId: string | null;
    userName: string | null;
    agentId: string | null;
    agentName: string | null;
    toId: string | null;
    toName: string | null;
    taskId: string | null;
    taskTitle: string | null;
    taskStatus: string | null;
  },
): Omit<ChatMessageView, 'delivery'> {
  return {
    id: row.id,
    kind,
    author: row.agentId
      ? { kind: 'agent', id: row.agentId, name: row.agentName ?? '' }
      : { kind: 'person', id: row.userId ?? '', name: row.userName ?? '' },
    to: row.toId ? { id: row.toId, name: row.toName ?? '' } : null,
    body: row.body,
    createdAt: row.at,
    task: row.taskId
      ? { id: row.taskId, title: row.taskTitle ?? '', status: row.taskStatus ?? '' }
      : null,
  };
}

/** The team as the chat names it: the lead, and each member with the key the lead calls it by. */
function cast(team: Awaited<ReturnType<typeof teamFor>>) {
  const keys = keysOf(team.members.map((member) => member.name));
  return {
    id: team.id,
    name: team.name,
    lead: { id: team.lead.id, key: 'lead', name: team.lead.name },
    members: team.members.map((member, index) => ({
      id: member.id,
      key: keys[index] ?? 'agent',
      name: member.name,
    })),
  };
}

/**
 * Who is writing now: the lead while a chat run is queued or going and has not posted since the
 * chat's latest message of a person, and the agent of each task from the chat with a run going.
 */
async function typingIn(db: Db, team: ReturnType<typeof cast>) {
  // "runs"."id" written out: in a query of one table drizzle leaves the table off a column.
  const [lead] = await db
    .select({ id: runs.id })
    .from(runs)
    .where(
      and(
        chatRunsOf(team.lead.id),
        sql`not exists (select 1 from ${chatMessages} said where said.run_id = "runs"."id"
          and said.created_at >= coalesce((select max(asked.created_at) from ${chatMessages} asked
            where asked.team_id = ${team.id} and asked.author_user_id is not null), '-infinity'))`,
      ),
    )
    .limit(1);
  const working = await db
    .selectDistinct({ agentId: agents.id, name: agents.name })
    .from(runs)
    .innerJoin(tasks, eq(tasks.id, runs.taskId))
    .innerJoin(agents, eq(agents.id, tasks.agentId))
    .where(and(sql`${runs.taskId} in ${chatTasksOf(team.id)}`, inArray(runs.status, GOING)));
  const typing = lead ? [{ agentId: team.lead.id, name: team.lead.name }] : [];
  for (const one of working) {
    if (!typing.some((each) => each.agentId === one.agentId)) typing.push(one);
  }
  return typing;
}

// As Postgres orders the same values: the times are of one width, and uuids in lower case.
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A page of a team's chat, newest page first and oldest first within it: its messages and the
 * comments in the tasks it started, by time. 404 without a grant on the lead.
 */
export async function chatOf(
  db: Db,
  teamId: string,
  userId: string,
  query: { limit: number; before?: { at: string; id: string } },
) {
  const team = cast(await teamFor(db, teamId, userId));
  const { before } = query;
  const older = (at: SQLWrapper, id: SQLWrapper) =>
    before && sql`(${at}, ${id}) < (${before.at}::timestamptz, ${before.id}::uuid)`;
  // Each kind one more than the page: the page is the newest of both, and the one more says
  // whether a next page exists.
  const [said, commented] = await Promise.all([
    chatRows(
      db,
      and(eq(chatMessages.teamId, teamId), older(chatMessages.createdAt, chatMessages.id)),
      query.limit + 1,
    ),
    commentRows(
      db,
      and(
        sql`${taskComments.taskId} in ${chatTasksOf(teamId)}`,
        older(taskComments.createdAt, taskComments.id),
      ),
      query.limit + 1,
    ),
  ]);
  const newest = [...said, ...commented]
    .sort((a, b) => cmp(b.createdAt, a.createdAt) || cmp(b.id, a.id))
    .slice(0, query.limit + 1);
  const page = newest.slice(0, query.limit);
  const last = page.at(-1);
  return {
    team,
    messages: page.reverse(),
    nextBefore: newest.length > query.limit && last ? `${last.createdAt}_${last.id}` : null,
    typing: await typingIn(db, team),
  };
}

/**
 * A person's message to the team, and a chat run of its lead to read it, unless one is queued or
 * going: then that run reads it, or the next one when it ends without (wakeForChat). Refused
 * while the team's chat is off.
 */
export async function postToChat(
  db: Db,
  teamId: string,
  userId: string,
  input: z.infer<typeof ChatPost>,
) {
  const team = await teamFor(db, teamId, userId);
  if (!team.chatEnabled) {
    throw new AppError('chat_off', `${team.name}'s chat is off. Turn it on on the team's page.`);
  }
  const named = cast(team);
  const wanted = input.to?.toLowerCase();
  const to = wanted
    ? [named.lead, ...named.members].find((one) => one.id === wanted || one.key === wanted)
    : undefined;
  if (input.to && !to) {
    const message = `${team.name} has no agent ${input.to}.`;
    throw new AppError('validation_failed', message, [{ path: 'body/to', message }]);
  }
  const id = await db.transaction(async (tx) => {
    // Locked, so that two messages at once queue one run between them.
    await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId)).for('update');
    const [going] = await tx.select({ id: runs.id }).from(runs).where(chatRunsOf(team.lead.id));
    const [made] = await tx
      .insert(chatMessages)
      .values({ teamId, authorUserId: userId, body: input.body, toAgentId: to?.id ?? null })
      .returning({ id: chatMessages.id });
    if (!made) throw new AppError('internal', 'The message was not saved');
    if (!going) await enqueueChatRun(tx, team.lead.id, userId);
    return made.id;
  });
  const [message] = await chatRows(db, eq(chatMessages.id, id), 1);
  if (!message) throw new AppError('internal', 'The message was not saved');
  return message;
}
