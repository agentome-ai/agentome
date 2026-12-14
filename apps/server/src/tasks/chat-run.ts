import {
  agents,
  aliasedTable,
  and,
  asc,
  chatMessages,
  type Db,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  runs,
  type SQL,
  sql,
  type SQLWrapper,
  tasks,
  teams,
  users,
} from '@agentome/db';
import { chatLeadSection } from '../agents/team.js';
import { AppError } from '../errors.js';
import { refusesRun } from '../license/service.js';
import { enqueueChatRun } from '../runs/service.js';

// The team chat's runs (beta): a run of a team's lead with no task reads the chat's new
// messages, in its CLAUDE.md as it is claimed and with chat_read while it goes, and answers
// there. A person's message no run read wakes the next. The page's side is chat.ts.

/** A chat run that still reads the chat: queued (in its CLAUDE.md) or going (by chat_read). */
// Written out, as in thread.ts: runs/service.ts imports this module.
export const GOING = ['queued', 'running', 'waiting_approval'] as const;
export const chatRunsOf = (leadId: string) =>
  and(eq(runs.agentId, leadId), isNull(runs.taskId), inArray(runs.status, GOING));

/** The CLAUDE.md gives the last messages, and every one still waiting however old. */
const IN_PROMPT = 30;
const IN_PROMPT_CHARS = 2_000;
const READ_AT_ONCE = 20;
const READ_CHARS = 4_000;

export const recipients = aliasedTable(agents, 'recipients');
// With microseconds, as the database keeps it: the page's cursor and chat_read's `next`.
export const atOf = (column: SQLWrapper) =>
  sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** The team whose chat a run is for: a run with no task, of a lead whose team's chat is on. */
export async function chatRunOf(db: Db, runId: string) {
  const [found] = await db
    .select({
      teamId: teams.id,
      teamName: teams.name,
      leadId: runs.agentId,
      record: runs.team,
      startedByUserId: runs.startedByUserId,
      startedAt: runs.startedAt,
      createdAt: runs.createdAt,
    })
    .from(runs)
    .innerJoin(teams, eq(teams.leadAgentId, runs.agentId))
    .where(and(eq(runs.id, runId), isNull(runs.taskId), eq(teams.chatEnabled, true)));
  return found ?? null;
}

/** An agent's message in the chat, written in a chat run. */
export async function postAsAgent(
  db: Db,
  input: {
    teamId: string;
    runId: string;
    agentId: string;
    body: string;
    toAgentId?: string | null;
    taskId?: string | null;
  },
) {
  const [made] = await db
    .insert(chatMessages)
    .values({
      teamId: input.teamId,
      runId: input.runId,
      authorAgentId: input.agentId,
      body: input.body,
      toAgentId: input.toAgentId ?? null,
      taskId: input.taskId ?? null,
    })
    .returning({ id: chatMessages.id });
  if (!made) throw new AppError('internal', 'The message was not saved');
  return made.id;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const cut = (body: string, limit: number) =>
  body.length > limit ? `${body.slice(0, limit)}\n(Cut here: the rest is in the chat.)` : body;
const quote = (body: string) =>
  body
    .trim()
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');

/** Who wrote a message, as an agent reads it: a person's never passes for an agent's. */
const fromOf = (row: { person: string | null; agent: string | null }) =>
  row.agent ? `${oneLine(row.agent)} (an agent)` : `${oneLine(row.person ?? 'Someone')} (a person)`;

const promptRows = (db: Db, where: SQL | undefined) =>
  db
    .select({
      id: chatMessages.id,
      body: chatMessages.body,
      createdAt: chatMessages.createdAt,
      at: atOf(chatMessages.createdAt),
      deliveredRunId: chatMessages.deliveredRunId,
      authorUserId: chatMessages.authorUserId,
      person: users.name,
      agent: agents.name,
      to: recipients.name,
      task: tasks.title,
      taskStatus: tasks.status,
    })
    .from(chatMessages)
    .leftJoin(users, eq(users.id, chatMessages.authorUserId))
    .leftJoin(agents, eq(agents.id, chatMessages.authorAgentId))
    .leftJoin(recipients, eq(recipients.id, chatMessages.toAgentId))
    .leftJoin(tasks, eq(tasks.id, chatMessages.taskId))
    .where(where)
    .orderBy(asc(chatMessages.createdAt), asc(chatMessages.id));

/** People's messages a run read: each is delivered once, to the first run that reads it. */
async function deliver(db: Db, runId: string, ids: string[]) {
  if (ids.length === 0) return;
  await db
    .update(chatMessages)
    .set({ deliveredRunId: runId })
    .where(and(inArray(chatMessages.id, ids), isNull(chatMessages.deliveredRunId)));
}

/**
 * A chat run's CLAUDE.md section and the words its worker starts it with; null for a run that is
 * no chat run. Making it is the run's read: the people's messages still waiting that it gives
 * are delivered to the run. Each message's words are quoted under who wrote it.
 */
export async function chatHistory(db: Db, runId: string) {
  const run = await chatRunOf(db, runId);
  if (!run) return null;
  const last = db
    .select({ id: chatMessages.id })
    .from(chatMessages)
    .where(eq(chatMessages.teamId, run.teamId))
    .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
    .limit(IN_PROMPT);
  const rows = await promptRows(
    db,
    and(
      eq(chatMessages.teamId, run.teamId),
      or(
        inArray(chatMessages.id, last),
        and(isNotNull(chatMessages.authorUserId), isNull(chatMessages.deliveredRunId)),
      ),
    ),
  );
  const fresh = rows.filter((row) => row.authorUserId !== null && row.deliveredRunId === null);
  await deliver(
    db,
    runId,
    fresh.map((row) => row.id),
  );
  const lines = rows.map((row) => {
    const who = fromOf(row) + (row.to ? ` to ${oneLine(row.to)}` : '');
    const when = row.createdAt.toISOString().slice(0, 16).replace('T', ' ');
    const about = row.task ? `, on the task "${oneLine(row.task)}" (${row.taskStatus})` : '';
    const isNew = fresh.includes(row) ? ', new' : '';
    return `### ${who}, ${when} UTC${about}${isNew}\n\n${quote(cut(row.body, IN_PROMPT_CHARS))}`;
  });
  return {
    section: `${chatLeadSection(run.teamName)}
### The chat so far

Oldest first, each message's words quoted under who wrote it; a heading inside a quote is part of the message. The ones marked new are for this run.

${lines.join('\n\n')}
`,
    prompt: {
      title: `${oneLine(run.teamName)}'s chat`,
      body: 'People wrote to your team in its chat. Read the new messages in The team chat in CLAUDE.md and answer them there with chat_reply; start the work they ask for with chat_create_task.',
    },
  };
}

/**
 * What came to the chat since the run started, or since `after` (the `next` of the last read),
 * oldest first, the run's own messages left out; the people's messages it gives are delivered
 * to the run. Null for a run that is no chat run.
 */
export async function readChat(db: Db, runId: string, after?: string) {
  const run = await chatRunOf(db, runId);
  if (!run) return null;
  const since = after ?? (run.startedAt ?? run.createdAt).toISOString();
  const rows = (
    await promptRows(
      db,
      and(
        eq(chatMessages.teamId, run.teamId),
        sql`${chatMessages.createdAt} > ${since}::timestamptz`,
        sql`${chatMessages.runId} is distinct from ${runId}`,
      ),
    )
  ).slice(0, READ_AT_ONCE);
  await deliver(
    db,
    runId,
    rows.filter((row) => row.authorUserId !== null).map((row) => row.id),
  );
  return {
    messages: rows.map((row) => ({
      from: fromOf(row),
      ...(row.to && { to: row.to }),
      ...(row.task && { task: row.task }),
      at: row.createdAt.toISOString(),
      body: cut(row.body, READ_CHARS),
    })),
    next: rows.at(-1)?.at ?? since,
    more: rows.length === READ_AT_ONCE,
  };
}

/**
 * People's messages no chat run read, of the last day, in a team whose chat is on, whose lead has
 * no chat run queued or going, and whose last chat run a person did not cancel.
 */
const unread = and(
  isNotNull(chatMessages.authorUserId),
  isNull(chatMessages.deliveredRunId),
  sql`${chatMessages.createdAt} > now() - interval '1 day'`,
  eq(teams.chatEnabled, true),
  sql`not exists (select 1 from ${runs} going where going.agent_id = ${teams.leadAgentId}
    and going.task_id is null and going.status in ('queued', 'running', 'waiting_approval'))`,
  sql`(select latest.status from ${runs} latest
    where latest.agent_id = ${teams.leadAgentId} and latest.task_id is null
    order by latest.created_at desc, latest.id desc limit 1) is distinct from 'cancelled'`,
);

/**
 * Runs the lead again for each team whose person wrote while a chat run went and that run ended
 * without reading it; pg-boss calls it once a minute, with the comments' wake. After a cancel
 * the messages wait for the person's next one, whose run reads them all. Answers the teams.
 */
export async function wakeForChat(db: Db): Promise<string[]> {
  const candidates = await db
    .selectDistinctOn([chatMessages.teamId], {
      teamId: chatMessages.teamId,
      userId: chatMessages.authorUserId,
    })
    .from(chatMessages)
    .innerJoin(teams, eq(teams.id, chatMessages.teamId))
    .where(unread)
    .orderBy(chatMessages.teamId, desc(chatMessages.createdAt));
  const woken: string[] = [];
  for (const { teamId, userId } of candidates) {
    if (!userId) continue;
    const ran = await db
      .transaction(async (tx) => {
        const [team] = await tx
          .select({ leadId: teams.leadAgentId })
          .from(teams)
          .where(eq(teams.id, teamId))
          .for('update');
        // Checked again under the lock: another server may have run it meanwhile.
        const [still] = await tx
          .select({ id: chatMessages.id })
          .from(chatMessages)
          .innerJoin(teams, eq(teams.id, chatMessages.teamId))
          .where(and(eq(chatMessages.teamId, teamId), unread))
          .limit(1);
        if (!team || !still) return false;
        // Started as the person's whose message is the latest: the run is for them.
        await enqueueChatRun(tx, team.leadId, userId);
        return true;
      })
      .catch((error: unknown) => {
        // A spent month waits for its owner; the next minute tries again.
        if (refusesRun(error)) return false;
        throw error;
      });
    if (ran) woken.push(teamId);
  }
  return woken;
}
