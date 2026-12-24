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
  teamMembers,
  teams,
  users,
} from '@agentome/db';
import { chatLeadSection, chatMemberSection } from '../agents/team.js';
import { AppError } from '../errors.js';
import { refusesRun } from '../license/service.js';
import { enqueueChatRun } from '../runs/service.js';

// How agents answer in the team chat (beta): the agent a message is for, or the team's lead when
// it names nobody, reads it in a chat run, a run with no task that shows nowhere but in the chat:
// in its CLAUDE.md as it is claimed, and with chat_read while it goes. A person's message no run
// read wakes the next. The page's side is chat.ts.

/** A chat run that still reads the chat: queued (in its CLAUDE.md) or going (by chat_read). */
// Written out, as in thread.ts: runs/service.ts imports this module.
export const GOING = ['queued', 'running', 'waiting_approval'] as const;
export const chatRunsOf = (teamId: string, agentId: string) =>
  and(eq(runs.chatTeamId, teamId), eq(runs.agentId, agentId), inArray(runs.status, GOING));

/**
 * Who answers a message of the chat: the active member it is to, when who wrote it has a grant on
 * that agent, as for a task of its own; else the team's lead. `message`
 * is the query's name for chat_messages; the columns are written out, as drizzle leaves the table
 * off a column in a query of one table.
 */
export const answeredBy = (message: 'chat_messages' | 'asked') =>
  sql.raw(`(case when exists (select 1 from team_members tm join agents ta on ta.id = tm.agent_id
      where tm.team_id = ${message}.team_id and tm.agent_id = ${message}.to_agent_id
        and ta.status = 'active'
        and exists (select 1 from agent_grants ag where ag.agent_id = ta.id
          and ag.user_id = ${message}.author_user_id
          and (ag.valid_from is null or ag.valid_from <= now())
          and (ag.valid_until is null or ag.valid_until > now())))
    then ${message}.to_agent_id
    else (select t.lead_agent_id from teams t where t.id = ${message}.team_id) end)`) as SQL<string>;

/** The CLAUDE.md gives the last messages, and every one still waiting however old. */
const IN_PROMPT = 30;
const IN_PROMPT_CHARS = 2_000;
const READ_AT_ONCE = 20;
const READ_CHARS = 4_000;

export const recipients = aliasedTable(agents, 'recipients');
// With microseconds, as the database keeps it: the page's cursor and chat_read's `next`.
export const atOf = (column: SQLWrapper) =>
  sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/**
 * The team whose chat a run answers in, while that chat is on and the run's agent is still its
 * lead or a member.
 */
export async function chatRunOf(db: Db, runId: string) {
  const [found] = await db
    .select({
      teamId: teams.id,
      teamName: teams.name,
      leadId: teams.leadAgentId,
      agentId: runs.agentId,
      record: runs.team,
      startedByUserId: runs.startedByUserId,
      startedAt: runs.startedAt,
      createdAt: runs.createdAt,
    })
    .from(runs)
    .innerJoin(teams, eq(teams.id, runs.chatTeamId))
    .where(
      and(
        eq(runs.id, runId),
        eq(teams.chatEnabled, true),
        sql`(${teams.leadAgentId} = ${runs.agentId} or exists (select 1 from ${teamMembers}
          where ${teamMembers.teamId} = ${teams.id} and ${teamMembers.agentId} = ${runs.agentId}))`,
      ),
    );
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
      answers: answeredBy('chat_messages'),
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

/**
 * Puts a chat run back in the queue whose seat hung up before it got it, with the messages it was
 * given: a server seat leaves after its task, also while it asks for the next answer.
 */
export async function returnChatRun(db: Db, runId: string) {
  await db.transaction(async (tx) => {
    const [back] = await tx
      .update(runs)
      .set({
        status: 'queued',
        seatId: null,
        startedAt: null,
        lastHeartbeatAt: null,
        tokenHash: null,
        limits: null,
        team: null,
      })
      .where(and(eq(runs.id, runId), eq(runs.status, 'running'), isNull(runs.taskId)))
      .returning({ id: runs.id });
    if (!back) return;
    await tx
      .update(chatMessages)
      .set({ deliveredRunId: null })
      .where(eq(chatMessages.deliveredRunId, runId));
  });
}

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
 * no chat run. Making it is the run's read: the people's messages still waiting for
 * this agent are delivered to the run. Each message's words are quoted under who wrote it.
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
        and(
          isNotNull(chatMessages.authorUserId),
          isNull(chatMessages.deliveredRunId),
          sql`${answeredBy('chat_messages')} = ${run.agentId}`,
        ),
      ),
    ),
  );
  const fresh = rows.filter(
    (row) =>
      row.authorUserId !== null && row.deliveredRunId === null && row.answers === run.agentId,
  );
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
  const lead = run.agentId === run.leadId;
  return {
    /** Whether the team's lead answers: its run has the team along, a member's has not. */
    lead,
    section: `${lead ? chatLeadSection(run.teamName) : chatMemberSection(run.teamName)}
### The chat so far

Oldest first, each message's words quoted under who wrote it; a heading inside a quote is part of the message. The ones marked new are for this run.

${lines.join('\n\n')}
`,
    prompt: {
      title: `${oneLine(run.teamName)}'s chat`,
      body: `People wrote to ${lead ? 'your team in its' : "you in your team's"} chat. Read the new messages in The team chat in CLAUDE.md and answer them there with chat_reply; start the work they ask for with chat_create_task.`,
    },
  };
}

/**
 * What came to the chat since the run started, or since `after` (the `next` of the last read),
 * oldest first, the run's own messages left out; the people's messages this
 * agent answers are delivered to the run. Null for a run that is no chat run.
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
    rows
      .filter((row) => row.authorUserId !== null && row.answers === run.agentId)
      .map((row) => row.id),
  );
  return {
    messages: rows.map((row) => ({
      from: fromOf(row),
      ...(row.to && { to: row.to }),
      ...(row.authorUserId !== null && row.answers === run.agentId && { forYou: true }),
      ...(row.task && { task: row.task }),
      at: row.createdAt.toISOString(),
      body: cut(row.body, READ_CHARS),
    })),
    next: rows.at(-1)?.at ?? since,
    more: rows.length === READ_AT_ONCE,
  };
}

/**
 * People's messages no chat run read, of the last day, in a team whose chat is on, whose agent to
 * answer has no chat run queued or going there, and whose last one a person did not cancel.
 */
const unread = and(
  isNotNull(chatMessages.authorUserId),
  isNull(chatMessages.deliveredRunId),
  sql`${chatMessages.createdAt} > now() - interval '1 day'`,
  eq(teams.chatEnabled, true),
  sql`not exists (select 1 from ${runs} going where going.chat_team_id = ${chatMessages.teamId}
    and going.agent_id = ${answeredBy('chat_messages')}
    and going.status in ('queued', 'running', 'waiting_approval'))`,
  sql`(select latest.status from ${runs} latest
    where latest.chat_team_id = ${chatMessages.teamId}
      and latest.agent_id = ${answeredBy('chat_messages')}
    order by latest.created_at desc, latest.id desc limit 1) is distinct from 'cancelled'`,
);

/**
 * Runs an agent again for each chat whose person wrote to it while its chat run went and that run
 * ended without reading it; pg-boss calls it once a minute, with the comments' wake. After a
 * cancel the messages wait for the person's next one, whose run reads them all. Answers the teams.
 */
export async function wakeForChat(db: Db): Promise<string[]> {
  const waiting = await db
    .select({
      teamId: chatMessages.teamId,
      agentId: answeredBy('chat_messages'),
      userId: chatMessages.authorUserId,
    })
    .from(chatMessages)
    .innerJoin(teams, eq(teams.id, chatMessages.teamId))
    .where(unread)
    .orderBy(asc(chatMessages.createdAt));
  // One of each agent's: started as the person whose message is the latest, as it is for them.
  const candidates = new Map(waiting.map((one) => [`${one.teamId} ${one.agentId}`, one]));
  const woken: string[] = [];
  for (const { teamId, agentId, userId } of candidates.values()) {
    if (!userId) continue;
    const ran = await db
      .transaction(async (tx) => {
        await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId)).for('update');
        // Checked again under the lock: another server may have run it meanwhile.
        const [still] = await tx
          .select({ id: chatMessages.id })
          .from(chatMessages)
          .innerJoin(teams, eq(teams.id, chatMessages.teamId))
          .where(
            and(
              eq(chatMessages.teamId, teamId),
              sql`${answeredBy('chat_messages')} = ${agentId}`,
              unread,
            ),
          )
          .limit(1);
        if (!still) return false;
        await enqueueChatRun(tx, { teamId, agentId, userId });
        return true;
      })
      .catch((error: unknown) => {
        // A spent month waits for its owner; the next minute tries again.
        if (refusesRun(error)) return false;
        throw error;
      });
    if (ran && !woken.includes(teamId)) woken.push(teamId);
  }
  return woken;
}
