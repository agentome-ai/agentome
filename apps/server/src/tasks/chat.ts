import {
  agentGrants,
  agents,
  and,
  chatMessages,
  costEvents,
  type Db,
  desc,
  eq,
  gte,
  inArray,
  isNull,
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
import { grantInForce } from '../agents/grants.js';
import { grantedTo } from '../agents/service.js';
import { keysOf } from '../agents/team.js';
import { monthStart } from '../budgets/service.js';
import { AppError } from '../errors.js';
import { enqueueChatRun } from '../runs/service.js';
import { teamFor } from '../teams/service.js';
import { answeredBy, atOf, chatRunsOf, GOING, recipients } from './chat-run.js';
import { deliveryOf } from './thread.js';

// Team chat (beta): people write to a team, and the agent they name, or its lead, answers in a
// run of its own with no task, a chat run (chat-run.ts), also while it works on a task. It starts
// a task only for work; the page shows the chat's messages and the threads of the tasks it started, by time.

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
  /** The lead reads it, also when it names a member: one that is archived, or not the writer's. */
  forLead: boolean;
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
      forLead: sql<boolean>`${answeredBy('chat_messages')} is distinct from ${chatMessages.toAgentId}`,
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
    forLead: row.forLead,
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
    forLead: false,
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
): Omit<ChatMessageView, 'delivery' | 'forLead'> {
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
 * Who is writing now: each agent with a chat run queued or going that has not posted since the
 * latest message a person wrote it, and the agent of each task from the chat with a run going.
 */
async function typingIn(db: Db, team: ReturnType<typeof cast>) {
  const answering = await db
    .selectDistinct({ agentId: agents.id, name: agents.name })
    .from(runs)
    .innerJoin(agents, eq(agents.id, runs.agentId))
    .where(
      and(
        eq(runs.chatTeamId, team.id),
        inArray(runs.status, GOING),
        sql`not exists (select 1 from ${chatMessages} said where said.run_id = ${runs.id}
          and said.created_at >= coalesce((select max(asked.created_at) from ${chatMessages} asked
            where asked.team_id = ${team.id} and asked.author_user_id is not null
              and ${answeredBy('asked')} = ${runs.agentId}), '-infinity'))`,
      ),
    );
  const working = await db
    .selectDistinct({ agentId: agents.id, name: agents.name })
    .from(runs)
    .innerJoin(tasks, eq(tasks.id, runs.taskId))
    .innerJoin(agents, eq(agents.id, tasks.agentId))
    .where(and(sql`${runs.taskId} in ${chatTasksOf(team.id)}`, inArray(runs.status, GOING)));
  // The lead first, as the page names them.
  const typing = answering.sort(
    (a, b) => Number(b.agentId === team.lead.id) - Number(a.agentId === team.lead.id),
  );
  for (const one of working) {
    if (!typing.some((each) => each.agentId === one.agentId)) typing.push(one);
  }
  return typing;
}

/**
 * The chat runs going now that this person may cancel, as their agent's owner: no other page
 * shows one, and it keeps its agent from being transferred.
 */
async function stoppableIn(db: Db, teamId: string, userId: string) {
  return db
    .select({ agentId: agents.id, name: agents.name, runId: runs.id })
    .from(runs)
    .innerJoin(agents, eq(agents.id, runs.agentId))
    .innerJoin(
      agentGrants,
      and(
        eq(agentGrants.agentId, agents.id),
        eq(agentGrants.userId, userId),
        eq(agentGrants.level, 'owner'),
        grantInForce,
      ),
    )
    .where(
      and(eq(runs.chatTeamId, teamId), inArray(runs.status, GOING), isNull(runs.cancelRequestedAt)),
    )
    .orderBy(runs.createdAt);
}

/**
 * The agents of the team that could not answer: the last chat run of each failed, or its worker
 * stopped, and it has posted nothing since the last message it read. One a person cancelled is
 * no news to them. The chat is the only place that shows a chat run, so it has to say so.
 */
async function failedIn(db: Db, team: ReturnType<typeof cast>, userId: string, all: boolean) {
  const last = db
    .selectDistinctOn([runs.agentId], {
      runId: runs.id,
      agentId: runs.agentId,
      // Under names of their own: the query below reads them beside the agents' columns.
      status: sql<string>`${runs.status}`.as('last_status'),
      asked: sql<string | null>`${runs.cancelRequestedAt}`.as('last_cancel_asked'),
    })
    .from(runs)
    .where(eq(runs.chatTeamId, team.id))
    .orderBy(runs.agentId, desc(runs.createdAt), desc(runs.id))
    .as('last_chat_run');
  return db
    .select({
      agentId: agents.id,
      name: agents.name,
      // The run's page is for who has a grant on its agent, and for an admin.
      runId: sql<
        string | null
      >`case when ${all ? sql`true` : grantedTo(userId)} then ${last.runId} end`,
    })
    .from(last)
    .innerJoin(agents, eq(agents.id, last.agentId))
    .where(
      and(
        eq(agents.status, 'active'),
        inArray(
          agents.id,
          [team.lead, ...team.members].map((one) => one.id),
        ),
        sql`(${last.status} = 'failed' or (${last.status} = 'cancelled' and ${last.asked} is null))`,
        sql`not exists (select 1 from ${chatMessages} said where said.run_id = ${last.runId}
          and said.created_at >= coalesce((select max(got.created_at) from ${chatMessages} got
            where got.delivered_run_id = ${last.runId}), '-infinity'))`,
      ),
    );
}

/** What the chat's answers cost this month, in dollars: apart from what its agents' tasks did. */
async function chatSpend(db: Db, teamId: string): Promise<number> {
  const [row] = await db
    .select({ usd: sql<string>`coalesce(sum(${costEvents.usd}), 0)` })
    .from(costEvents)
    .innerJoin(runs, eq(runs.id, costEvents.runId))
    .where(and(eq(runs.chatTeamId, teamId), gte(costEvents.createdAt, monthStart)));
  return Number(row?.usd ?? 0);
}

// As Postgres orders the same values: the times are of one width, and uuids in lower case.
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A page of a team's chat, newest page first and oldest first within it: its messages and the
 * comments in the tasks it started, by time. 404 without a grant on the lead, unless `all`.
 */
export async function chatOf(
  db: Db,
  teamId: string,
  userId: string,
  query: { limit: number; before?: { at: string; id: string } },
  all = false,
) {
  const found = await teamFor(db, teamId, userId, all);
  const team = { ...cast(found), owner: found.owner, canEdit: found.canEdit };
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
    failed: await failedIn(db, team, userId, all),
    stoppable: await stoppableIn(db, teamId, userId),
    spentThisMonth: await chatSpend(db, teamId),
  };
}

/**
 * A person's message to the team, and a chat run of the agent it is to, or of the lead, to read
 * it, unless one is queued or going: then that run reads it, or the next one when it ends without (wakeForChat). Refused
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
    const [made] = await tx
      .insert(chatMessages)
      .values({ teamId, authorUserId: userId, body: input.body, toAgentId: to?.id ?? null })
      .returning({ id: chatMessages.id, agentId: answeredBy('chat_messages') });
    if (!made) throw new AppError('internal', 'The message was not saved');
    const { agentId } = made;
    const [going] = await tx.select({ id: runs.id }).from(runs).where(chatRunsOf(teamId, agentId));
    if (!going) await enqueueChatRun(tx, { teamId, agentId, userId });
    return made.id;
  });
  const [message] = await chatRows(db, eq(chatMessages.id, id), 1);
  if (!message) throw new AppError('internal', 'The message was not saved');
  return message;
}
