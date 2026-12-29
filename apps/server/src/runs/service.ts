import { placeReadyFor, type ShapeTarget } from '../places/shape.js';
import type { ServiceSpec } from '../projects/devcontainer.js';
import { priceUsage } from '@agentome/costs';
import {
  agentGrants,
  agents,
  costEvents,
  type Db,
  installation,
  modelConnections,
  projectAgents,
  projects,
  runArtifacts,
  runEvents,
  runs,
  seats,
  tasks,
  toolCalls,
  users,
  getTableColumns,
} from '@agentome/db';
import { grantInForce } from '../agents/grants.js';
import type { RunEventDraft } from '@agentome/shared';
import { and, asc, eq, inArray, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { gitAccess } from '../git/credential.js';
import { connectionFor } from '../connections/service.js';
import { launchSkill, skillsOf } from '../library/skills.js';
import { currentMemory } from '../memory/service.js';
import type { EventsBody, FinishBody, LaunchPackage } from '../protocol.js';
import { newToken } from '../tokens.js';
import { memberServer, RunTeam, teamForRun } from '../agents/team.js';
import {
  buildLaunchPackage,
  type LimitDefaults,
  projectMd,
  RELAY_PATH,
  runLimits,
  skillsSection,
} from './launch.js';
import { taskRepository } from '../tasks/repository.js';
import { taskHistory } from './history.js';
import { chatHistory } from '../tasks/chat-run.js';
import { requireAgentBudget, requireBudget } from '../budgets/service.js';
import { licenseState, requireWritable } from '../license/service.js';

/**
 * A run that has a seat and has not ended: running, or waiting for its owner to decide a tool
 * call. Heartbeats, events, finish, Cancel, the reaper and "this seat is busy" treat
 * both alike; otherwise a run waiting for approval would look ended to its own seat.
 */
export const LIVE_RUN_STATUSES = ['running', 'waiting_approval'] as const;
export const isLive = () => inArray(runs.status, [...LIVE_RUN_STATUSES]);

/** The seats whose runs keep their agent's folders in its own volume. */
const VOLUME_SEATS = ['api-server', 'subscription-server'] as const;

/**
 * Whether the run's agent has a live run of a task on a seat with agents' volumes: one at a time
 * there, since they share its folders. An answer in the chat uses none, and waits for no task. Over `agentId`, the agent of the row being read.
 */
const agentBusy = (agentId: SQL | typeof runs.agentId) =>
  sql`exists (select 1 from ${runs} as other join ${seats} as other_seat on other_seat.id = other.seat_id
    where other.agent_id = ${agentId}
      and other.task_id is not null
      and other.status in (${sql.join(
        LIVE_RUN_STATUSES.map((status) => sql`${status}`),
        sql`, `,
      )})
      and other_seat.kind in (${sql.join(
        VOLUME_SEATS.map((kind) => sql`${kind}`),
        sql`, `,
      )}))`;

/**
 * How long a run has stood waiting for a person, in seconds: its calls that had to be decided,
 * each from when it was asked to when it was decided, or to now while it still waits. Calls that
 * waited at the same time, as a team's members do, count once (`range_agg`). A call its policy
 * refused at once never waited: it has no `decided_at`.
 */
export const waitedSeconds = () =>
  // Written out with its own names: in a query of one table drizzle leaves the table off a
  // column, and `id` inside the subquery would then be the call's, not the run's.
  sql<number>`coalesce((
    select extract(epoch from sum(upper(wait) - lower(wait)))
    from unnest((
      select range_agg(tstzrange(tc.created_at, coalesce(tc.decided_at, now())))
      from tool_calls tc
      where tc.run_id = "runs"."id"
        and (tc.decision = 'pending'
          or (tc.decision in ('approved', 'denied') and tc.decided_at is not null))
    )) as wait
  ), 0)::float8`;

/**
 * When a running run's own time limit is up. The limit is for an agent that works too long, not
 * for a person who answers late: the time it waited is not its own.
 */
export const runDeadline = () =>
  sql<Date>`${runs.startedAt} + make_interval(mins => (${runs.limits}->>'maxMinutes')::int, secs => ${waitedSeconds()})`;

/**
 * A live run that may still act: not asked to stop and within its time. The gateway and the
 * git proxy open only these, so Cancel, a revoked seat, a disabled person or the time limit
 * close the run's tokens at once, whatever its computer does; heartbeats, events and finish
 * still pass, for the seat to hear it and report. `graceMinutes` past the time limit is for the
 * git proxy: the seat pushes a done run's commits after its CLI has ended.
 */
export const isWorking = (graceMinutes = 0) =>
  and(
    isLive(),
    isNull(runs.cancelRequestedAt),
    sql`${runDeadline()} + make_interval(mins => ${graceMinutes}) > now()`,
  );

/** Which runs a seat's claim is for: answers in team chats, or tasks. */
export type Lane = 'chat' | 'tasks';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// Every change of runs.status lives in this file: claim, finish, cancel and the reaper.
// Events never change it.

/**
 * Puts a task's run in the queue, for the first seat of the agent's owner to claim. In the
 * caller's transaction, when the task is created in it.
 */
export async function enqueueRun(
  db: Db | Tx,
  taskId: string,
  startedByUserId: string | null,
  // A webhook's run: nobody started it, and the agent is told why it runs.
  by?: { startedBy: 'webhook' | 'cron' | 'agent'; reason: string },
) {
  // A month spent refuses the run before anything is written, and so does a license
  // that has ended.
  await requireWritable(db);
  await requireBudget(db, taskId);
  const [task] = await db
    .select({ agentId: tasks.agentId })
    .from(tasks)
    .where(eq(tasks.id, taskId));
  if (!task) throw new AppError('not_found', 'Task not found');
  const [run] = await db
    .insert(runs)
    .values({
      agentId: task.agentId,
      taskId,
      startedBy: by?.startedBy ?? 'user',
      startedByUserId,
      reason: by?.reason ?? null,
    })
    .returning();
  if (!run) throw new Error('The run was not inserted');
  return run;
}

/**
 * Puts an agent's answer in its team's chat (beta) in the queue: a run with no task, that reads
 * the chat's new messages in its CLAUDE.md and answers there. The person whose message it is for
 * started it.
 */
export async function enqueueChatRun(
  db: Db | Tx,
  chat: { teamId: string; agentId: string; userId: string },
) {
  await requireWritable(db);
  const [agent] = await db.select().from(agents).where(eq(agents.id, chat.agentId));
  if (!agent) throw new AppError('not_found', 'Agent not found');
  await requireAgentBudget(db, agent);
  const [run] = await db
    .insert(runs)
    .values({
      agentId: chat.agentId,
      chatTeamId: chat.teamId,
      startedBy: 'user',
      startedByUserId: chat.userId,
    })
    .returning();
  if (!run) throw new Error('The run was not inserted');
  return run;
}

/**
 * Hands the oldest run this seat may take to it, or null. The queue is read with skip locked,
 * so two seats cannot take one run; the seat row is locked only once there is a run to take,
 * so a waiting seat costs one plain read a second, and two claims of one seat queue up there:
 * the second finds the first one's run and takes nothing.
 */
export async function claimRun(
  db: Db,
  seat: Pick<typeof seats.$inferSelect, 'id' | 'ownerUserId' | 'engines' | 'kind' | 'idleMinutes'>,
  options: {
    limits: LimitDefaults;
    publicUrl: string;
    secretKey: string;
    /**
     * What the seat asks for: a worker that answers in chats beside its task asks for each apart,
     * and is busy with each apart. One that names neither takes one run at a time, of either.
     */
    lane?: Lane;
    /** Starts getting a person's place ready for its next run's services, after the claim. */
    shape?: (target: ShapeTarget) => void;
  },
): Promise<LaunchPackage | null> {
  // Runs queued before the license ended do not start after it either.
  if ((await licenseState(db)).status === 'read_only') return null;
  const onServer = seat.kind === 'api-server';
  const withVolumes = (VOLUME_SEATS as readonly string[]).includes(seat.kind);
  // Which runs this claim is about: the queue's, and those the seat is busy with.
  const inLane =
    options.lane === 'chat'
      ? isNull(runs.taskId)
      : options.lane === 'tasks'
        ? isNotNull(runs.taskId)
        : undefined;
  let shaping: ShapeTarget | undefined;
  let services: ServiceSpec[] | undefined;
  const launch = await db.transaction(async (tx) => {
    // A computer, and a person's own place on the server, take their owner's computer agents; a
    // server seat takes the server agents of anyone that have a model connection.
    const whose = onServer
      ? and(eq(agents.runsOn, 'server'), isNotNull(agents.modelConnectionId))
      : and(eq(agents.ownerUserId, seat.ownerUserId), eq(agents.runsOn, 'laptop'));
    const [next] = await tx
      .select({ id: runs.id, taskId: runs.taskId, agent: agents })
      .from(runs)
      .innerJoin(agents, eq(agents.id, runs.agentId))
      .where(
        and(
          eq(runs.status, 'queued'),
          inLane,
          eq(agents.status, 'active'),
          whose,
          inArray(agents.engine, seat.engines),
          // The second task of an agent waits for its first, where they share its volume.
          ...(withVolumes ? [or(isNull(runs.taskId), sql`not ${agentBusy(runs.agentId)}`)] : []),
        ),
      )
      .orderBy(asc(runs.createdAt), asc(runs.id))
      .limit(1)
      .for('update', { of: runs, skipLocked: true });
    if (!next) return null;
    // Read under the seat's lock, which taking back a Windows computer's waiver takes too: a
    // claim that was already waiting gets nothing once the admin has taken it back.
    const [active] = await tx
      .select({
        id: seats.id,
        kind: seats.kind,
        platform: sql<string | null>`${seats.capabilities}->>'platform'`,
        sandboxWaivedAt: seats.sandboxWaivedAt,
      })
      .from(seats)
      .where(and(eq(seats.id, seat.id), eq(seats.status, 'active')))
      .for('update');
    const [busy] = await tx
      .select({ id: runs.id })
      .from(runs)
      .where(and(eq(runs.seatId, seat.id), isLive(), inLane))
      .limit(1);
    if (!active || busy) return null;
    if (withVolumes && next.taskId) {
      // Under the agent's lock, so two seats do not start two of its runs at once. Not waited
      // for: whoever holds it (another claim, an archive cancelling the agent's runs, which locks
      // the agent before its runs) is let finish, and this claim takes nothing now.
      const [locked] = await tx
        .select({ id: agents.id })
        .from(agents)
        .where(eq(agents.id, next.agent.id))
        .for('update', { skipLocked: true });
      if (!locked) return null;
      const [other] = await tx.execute<{ busy: boolean }>(
        sql`select ${agentBusy(sql`${next.agent.id}`)} as busy`,
      );
      if (other?.busy) return null;
    }
    // A place on the server runs its owner's subscription only while the owner is there, or when
    // they let it work without them: read under the seat's lock, so a claim that was waiting gets
    // nothing once they have gone.
    if (active.kind === 'subscription-server' && !(await placeMayRun(tx, seat))) return null;
    // A place runs a project's services beside the agent: the run waits until they are up.
    if (active.kind === 'subscription-server') {
      const place = await placeReadyFor(tx, seat, next.taskId);
      if (!place.ready) {
        shaping = place.start;
        return null;
      }
      services = place.services;
    }
    const unsandboxed = active.kind === 'subscription-laptop' && active.platform === 'win32';
    if (unsandboxed && active.sandboxWaivedAt === null) return null;

    const { token, hash } = newToken();
    const limits = runLimits(options.limits, next.agent.budget);
    await tx
      .update(runs)
      .set({
        status: 'running',
        seatId: seat.id,
        startedAt: sql`now()`,
        lastHeartbeatAt: sql`now()`,
        tokenHash: hash,
        limits,
      })
      .where(eq(runs.id, next.id));
    const [task] = next.taskId
      ? await tx
          .select({ ...getTableColumns(tasks), repository: taskRepository })
          .from(tasks)
          .where(eq(tasks.id, next.taskId))
      : [];
    return buildLaunchPackage({
      run: { id: next.id, limits },
      token,
      agent: next.agent,
      task: task ?? null,
      publicUrl: options.publicUrl,
      onServer,
      inPlace: seat.kind === 'subscription-server',
    });
  });
  if (shaping) options.shape?.(shaping);
  if (!launch) return launch;
  // After the claim's transaction: the memory is read as it is now, by the run that got it.
  const memoryDocuments = (await currentMemory(db, launch.agent.id)).map(
    ({ path, version, content }) => ({ path, version, content }),
  );
  const project = await projectOf(db, launch.agent.id, launch.task);
  const [agent] = await db
    .select({ skills: agents.skills })
    .from(agents)
    .where(eq(agents.id, launch.agent.id));
  const skills = (await skillsOf(db, agent?.skills)).map(launchSkill);
  // A run with no task answers in a team's chat (beta): it reads the chat's new messages.
  const chat = launch.task ? null : await chatHistory(db, launch.run.id);
  // A team runs as Claude Code's subagents: a Codex agent leads none. A member that answers in
  // the chat is there by itself, also when it leads a team of its own.
  const team =
    launch.agent.engine === 'claude-code' && chat?.lead !== false
      ? await teamForRun(db, launch.agent.id, { chatRun: chat !== null })
      : null;
  const history = launch.task
    ? await taskHistory(db, launch.task.id, launch.run.id)
    : (chat?.section ?? '');
  // The member tokens open the gateway once the run holds their hashes.
  if (team?.record) {
    await db.update(runs).set({ team: team.record }).where(eq(runs.id, launch.run.id));
  }
  const { settings } = launch.workspace.profile;
  const profile = {
    ...launch.workspace.profile,
    claudeMd:
      launch.workspace.profile.claudeMd + skillsSection(skills) + (team?.section ?? '') + history,
    ...(project && { projectMd: projectMd(project) }),
    settings: team?.launch
      ? {
          ...settings,
          allowedTools: [
            ...settings.allowedTools,
            'Agent',
            ...team.launch.members.map((member) => `mcp__${memberServer(member.key)}`),
          ],
        }
      : settings,
  };
  // The relay's address and the run's own token: the connection's key stays on the server.
  const kind = onServer ? await modelKindOf(db, launch.agent.id) : undefined;
  const model = kind && {
    kind,
    baseUrl: `${options.publicUrl.replace(/\/+$/, '')}${RELAY_PATH}`,
    key: launch.run.token,
  };
  const withContext: LaunchPackage = {
    ...launch,
    ...(model && { model }),
    agent: { ...launch.agent, memoryDocuments, skills },
    ...(team?.launch && { team: team.launch }),
    workspace: {
      ...launch.workspace,
      ...(services?.length && { services: services.map((service) => service.name) }),
      profile: services?.length
        ? { ...profile, claudeMd: profile.claudeMd + servicesSection(services) }
        : profile,
    },
  };
  const ready = await withGit(db, withContext, options);
  // The worker runs a task's words; a chat run's tell it to read the chat. Its id is the run's.
  return chat ? { ...ready, task: { id: launch.run.id, ...chat.prompt, repository: null } } : ready;
}

/**
 * Whether a person's place on the server may take a run now: its owner is at work by the web app
 * (they said so within the seat's idle time, POST /api/me/presence), or they let it work while
 * they are away and the installation allows that. A disabled person's place never may.
 */
export async function placeMayRun(db: Pick<Db, 'select'>, seat: { id: string }): Promise<boolean> {
  const [found] = await db
    .select({ id: seats.id })
    .from(seats)
    .innerJoin(users, eq(users.id, seats.ownerUserId))
    // One row, made at setup; a database without it allows, as the column's default does.
    .leftJoin(installation, sql`true`)
    .where(
      and(
        eq(seats.id, seat.id),
        isNull(users.disabledAt),
        or(
          sql`${users.presentAt} > now() - make_interval(mins => ${seats.idleMinutes})`,
          and(
            eq(seats.worksWhileAway, true),
            sql`coalesce(${installation.placesAwayAllowed}, true)`,
          ),
        ),
      ),
    );
  return found !== undefined;
}

/**
 * The kind of a server run's model connection, which tells the engine the format to speak; the
 * relay looks up the rest on each call. A connection deleted after the claim leaves the run
 * without one, and the worker fails it with that reason.
 */
async function modelKindOf(db: Db, agentId: string) {
  const [row] = await db
    .select({ kind: modelConnections.kind })
    .from(agents)
    .innerJoin(modelConnections, eq(modelConnections.id, agents.modelConnectionId))
    .where(eq(agents.id, agentId));
  return row?.kind;
}

/**
 * The project of a run's task: the one it was filed in, else the one whose connection covers its
 * repository, else the agent's only project. Filed first: a folder on the computer is no
 * connection's, and the task is still its project's. An agent on several projects with nothing
 * to tell them apart gets none.
 */
async function projectOf(
  db: Db,
  agentId: string,
  task: { id: string; repository: string | null } | null,
) {
  const fields = {
    name: projects.name,
    description: projects.description,
    goals: projects.goals,
    repositories: projects.repositories,
  };
  if (task) {
    // Only while the agent is still on it: one taken off its project no longer reads it.
    const [filed] = await db
      .select(fields)
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .innerJoin(
        projectAgents,
        and(eq(projectAgents.projectId, projects.id), eq(projectAgents.agentId, agentId)),
      )
      .where(eq(tasks.id, task.id));
    if (filed) return filed;
  }
  const connection = await connectionFor(db, agentId, task?.repository ?? null);
  if (connection) {
    const [project] = await db
      .select(fields)
      .from(projects)
      .where(eq(projects.id, connection.project.id));
    return project;
  }
  const mine = await db
    .select(fields)
    .from(projects)
    .innerJoin(projectAgents, eq(projectAgents.projectId, projects.id))
    .where(eq(projectAgents.agentId, agentId))
    .limit(2);
  return mine.length === 1 ? mine[0] : undefined;
}

async function withGit(
  db: Db,
  launch: LaunchPackage,
  options: { publicUrl: string; secretKey: string },
): Promise<LaunchPackage> {
  if (!launch.task) return launch;
  const git = await gitAccess(db, {
    runId: launch.run.id,
    agentId: launch.agent.id,
    repository: launch.task.repository,
    publicUrl: options.publicUrl,
    secretKey: options.secretKey,
  });
  return git ? { ...launch, workspace: { ...launch.workspace, git } } : launch;
}

/**
 * Who reports a run: its own token on a person's computer, or, for a run in a person's place or on
 * a server seat, the seat. An agent there holds its run's token, for the gateway, the model's
 * relay and the way out; it does not hold the seat's, so it cannot write the run's transcript
 * or end it.
 */
export type RunReporter = { tokenHash: string } | { seatId: string };

/** The seats that report their runs by their own token: places, and server seats. */
export const SEAT_REPORTED = ['subscription-server', 'api-server'] as const;

const bySeat = sql`(select ${seats.id} from ${seats} where ${inArray(seats.kind, [...SEAT_REPORTED])})`;

const live = (runId: string, by: RunReporter) =>
  'seatId' in by
    ? and(eq(runs.id, runId), eq(runs.seatId, by.seatId), isLive())
    : and(
        eq(runs.id, runId),
        eq(runs.tokenHash, by.tokenHash),
        isLive(),
        // A run in a place or on a server seat is reported by the seat: its token is the
        // agent's, and opens the gateway, the model's relay and the way out only.
        sql`(${runs.seatId} is null or ${runs.seatId} not in ${bySeat})`,
      );

/**
 * Whether a run token opens a live run that its seat reports: such a run goes on, and only
 * its seat's token reports it. Lets the refusal say so instead of saying the run has ended.
 */
export async function reportedBySeat(db: Db, runId: string, by: RunReporter) {
  if ('seatId' in by) return false;
  const [run] = await db
    .select({ id: runs.id })
    .from(runs)
    .where(
      and(
        eq(runs.id, runId),
        eq(runs.tokenHash, by.tokenHash),
        isLive(),
        sql`${runs.seatId} in ${bySeat}`,
      ),
    );
  return run !== undefined;
}

/**
 * A sign of life from a running run: locks its row, so the reaper and finish wait for the
 * batch instead of racing it. Undefined when the token does not open the run (any more).
 */
async function touchRun(tx: Db | Tx, runId: string, by: RunReporter) {
  const [run] = await tx
    .update(runs)
    .set({ lastHeartbeatAt: sql`now()` })
    .where(live(runId, by))
    .returning({ seatId: runs.seatId, cancelRequestedAt: runs.cancelRequestedAt });
  return run;
}

/**
 * The skill versions whose files a live run may fetch: those of its agent and of its team's
 * members. Null when the run is not live or not the reporter's.
 */
export async function runSkills(db: Db, runId: string, by: RunReporter) {
  const [run] = await db
    .select({ agentId: runs.agentId, team: runs.team })
    .from(runs)
    .where(live(runId, by));
  if (!run) return null;
  const members = RunTeam.safeParse(run.team).data?.members ?? [];
  const holders = [run.agentId, ...members.map((member) => member.agentId)];
  const rows = await db
    .select({ skills: agents.skills })
    .from(agents)
    .where(inArray(agents.id, holders));
  const Refs = z.array(z.object({ id: z.string() })).catch([]);
  return new Set(rows.flatMap((row) => Refs.parse(row.skills).map((ref) => ref.id)));
}

export async function recordEvents(
  db: Db,
  runId: string,
  by: RunReporter,
  events: z.infer<typeof EventsBody>,
) {
  return db.transaction(async (tx) => {
    const run = await touchRun(tx, runId, by);
    if (!run) return null;
    // A batch sent again, whole or in part, adds nothing: seq is unique within a run.
    const inserted = events.length
      ? await tx
          .insert(runEvents)
          .values(
            events.map((event) => ({
              runId,
              seq: event.seq,
              type: event.type,
              payload: event.payload,
              createdAt: new Date(event.at),
            })),
          )
          .onConflictDoNothing({ target: [runEvents.runId, runEvents.seq] })
          .returning({ id: runEvents.id })
      : [];
    return { accepted: inserted.length, cancelRequested: run.cancelRequestedAt !== null };
  });
}

export async function heartbeat(db: Db, runId: string, by: RunReporter) {
  const run = await touchRun(db, runId, by);
  if (!run) return null;
  // A seat busy with a long run claims nothing, so its heartbeat is what keeps it "seen".
  // Not in one transaction with the run: revoking a seat locks the seat before its run.
  if (run.seatId) {
    await db
      .update(seats)
      .set({ lastSeenAt: sql`now()` })
      .where(eq(seats.id, run.seatId));
  }
  // What the worker's own timer moves by: it stops the CLI at the limit whatever the server says.
  const [waited] = await db
    .select({ seconds: waitedSeconds() })
    .from(runs)
    .where(eq(runs.id, runId));
  return {
    cancelRequested: run.cancelRequestedAt !== null,
    waitedMs: Math.round((waited?.seconds ?? 0) * 1000),
  };
}

/** Ends a running run with what the seat reports; the run token dies with it. */
export async function finishRun(
  db: Db,
  runId: string,
  by: RunReporter,
  body: z.infer<typeof FinishBody>,
) {
  return db.transaction(async (tx) => {
    const [run] = await tx
      .update(runs)
      .set({
        status: body.status,
        endedAt: sql`now()`,
        summary: body.summary ?? null,
        errorCode: body.errorCode ?? null,
        tokenHash: null,
      })
      .where(live(runId, by))
      .returning({
        agentId: runs.agentId,
        status: runs.status,
        taskId: runs.taskId,
        relayUsage: runs.relayUsage,
      });
    if (!run) return null;
    if (body.artifacts.length) {
      await tx.insert(runArtifacts).values(body.artifacts.map((item) => ({ runId, ...item })));
    }
    // A run that is done hands its work over: the task waits for a person to review it, who marks
    // it done or runs it again. One closed or reopened by hand stays as it is.
    if (run.status === 'done' && run.taskId) {
      await tx
        .update(tasks)
        .set({ status: 'review' })
        .where(and(eq(tasks.id, run.taskId), eq(tasks.status, 'open')));
    }
    // The seat reports tokens, never dollars: the server prices them from LiteLLM's table, and a
    // model the table does not know stays unpriced (usd null) rather than guessed. priceUsage
    // throws only for counts the finish schema already refuses, so pricing cannot veto a finish.
    // A server run that called its model through the relay is priced by what the relay counted
    // from the provider's answers: a run with a shell holds its token and could call more than it
    // reports. Otherwise, what the seat counted.
    const relayed = relayRows(run.relayUsage);
    const usageRows = relayed.length ? relayed : body.usage;
    if (usageRows.length) {
      await tx.insert(costEvents).values(
        usageRows.map((usage) => ({
          runId,
          agentId: run.agentId,
          ...usage,
          usd: priceUsage(usage).usd,
        })),
      );
    }
    return { status: run.status, taskId: run.taskId };
  });
}

/**
 * A queued run is cancelled at once; a running one is asked to stop, and its seat finishes
 * it as cancelled after the next heartbeat. Only the agent's owner may cancel.
 */
export async function cancelRun(db: Db, runId: string, userId: string) {
  const owner = and(
    eq(agentGrants.agentId, runs.agentId),
    eq(agentGrants.userId, userId),
    eq(agentGrants.level, 'owner'),
    grantInForce,
  );
  const state = { status: runs.status, cancelRequestedAt: runs.cancelRequestedAt };
  const [owned] = await db
    .select(state)
    .from(runs)
    .innerJoin(agentGrants, owner)
    .where(eq(runs.id, runId));
  if (!owned) throw new AppError('not_found', 'Run not found');
  // Two guarded updates: a claim that takes the run in between turns the first into a no-op
  // and the second into the stop request. A finished run stays as it is.
  await db
    .update(runs)
    .set({ status: 'cancelled', cancelRequestedAt: sql`now()`, endedAt: sql`now()` })
    .where(and(eq(runs.id, runId), eq(runs.status, 'queued')));
  await requestStop(db, eq(runs.id, runId));
  // A call waiting for approval would hold the run until its time ran out: Cancel answers it.
  await db
    .update(toolCalls)
    .set({
      decision: 'denied',
      reason: 'The run was cancelled.',
      decidedBy: userId,
      decidedAt: sql`now()`,
    })
    .where(and(eq(toolCalls.runId, runId), eq(toolCalls.decision, 'pending')));
  const [run = owned] = await db.select(state).from(runs).where(eq(runs.id, runId));
  return { status: run.status, cancelRequested: run.cancelRequestedAt !== null };
}

/**
 * Cancels the queued runs of an agent that is archived: claim skips an archived agent, so a
 * run left waiting would start whenever the agent came back. A run already going finishes.
 */
export async function cancelQueuedRuns(db: Db | Tx, agentId: string) {
  await db
    .update(runs)
    .set({ status: 'cancelled', cancelRequestedAt: sql`now()`, endedAt: sql`now()` })
    .where(and(eq(runs.agentId, agentId), eq(runs.status, 'queued')));
}

/** What the relay counted of a run's calls, as cost rows of each model. */
function relayRows(usage: (typeof runs.$inferSelect)['relayUsage']) {
  return Object.entries(usage ?? {}).map(([model, tokens]) => ({
    ...tokens,
    model,
    tokensCacheWrite1h: 0,
    source: 'relay' as const,
  }));
}

/**
 * Closes running runs whose seat fell silent, and those whose seat goes on sending heartbeats
 * the same minutes past a stop request or the run's time limit: a seat that ignores both would
 * otherwise keep its run open. pg-boss calls it once a minute.
 */
export async function reapOrphanedRuns(db: Db, orphanMinutes: number): Promise<string[]> {
  const grace = sql`make_interval(mins => ${orphanMinutes})`;
  return db.transaction(async (tx) => {
    const silent = await tx
      .update(runs)
      .set({ status: 'failed', endedAt: sql`now()`, errorCode: 'orphaned', tokenHash: null })
      .where(
        and(isLive(), sql`coalesce(${runs.lastHeartbeatAt}, ${runs.startedAt}) < now() - ${grace}`),
      )
      .returning({ id: runs.id, agentId: runs.agentId, relayUsage: runs.relayUsage });
    const asked = sql`${runs.cancelRequestedAt} is not null`;
    const overstayed = await tx
      .update(runs)
      .set({
        status: sql`case when ${asked} then 'cancelled' else 'failed' end::run_status`,
        endedAt: sql`now()`,
        errorCode: sql`case when ${asked} then null else 'timeout' end`,
        tokenHash: null,
      })
      .where(
        and(
          isLive(),
          or(
            sql`${runs.cancelRequestedAt} < now() - ${grace}`,
            sql`${runDeadline()} < now() - ${grace}`,
          ),
        ),
      )
      .returning({
        id: runs.id,
        agentId: runs.agentId,
        relayUsage: runs.relayUsage,
        cancelled: sql<boolean>`${runs.status} = 'cancelled'`,
      });
    const closed = [
      ...silent.map((run) => ({ ...run, note: orphaned(orphanMinutes) })),
      ...overstayed.map((run) => ({ ...run, note: overstay(run.cancelled) })),
    ];
    await settleClosed(tx, closed);
    return closed.map((run) => run.id);
  });
}

/** Ends a run the server stops itself, with why in its transcript; false when it ended before. */
export async function closeRun(db: Db, id: string, code: string, message: string) {
  return db.transaction(async (tx) => {
    const closed = await tx
      .update(runs)
      .set({ status: 'failed', endedAt: sql`now()`, errorCode: code, tokenHash: null })
      .where(and(eq(runs.id, id), isLive()))
      .returning({ id: runs.id, agentId: runs.agentId, relayUsage: runs.relayUsage });
    await settleClosed(
      tx,
      closed.map((run) => ({ ...run, note: { code, message, fatal: true } })),
    );
    return closed.length > 0;
  });
}

/** What a run the server closed is owed: its cost, and why it ended as its last event. */
async function settleClosed(
  tx: Tx,
  closed: (Pick<typeof runs.$inferSelect, 'id' | 'agentId' | 'relayUsage'> & {
    note: ErrorFields;
  })[],
) {
  // A closed run's seat never finishes it, so what the relay counted is priced here: the
  // provider charged for those calls whether the run ended well or not.
  const costs = closed.flatMap((run) =>
    relayRows(run.relayUsage).map((usage) => ({
      runId: run.id,
      agentId: run.agentId,
      ...usage,
      usd: priceUsage(usage).usd,
    })),
  );
  if (costs.length) await tx.insert(costEvents).values(costs);
  for (const { id, note } of closed) {
    // After the run's last event: the row lock above made any batch in flight finish first.
    // A transcript already at the largest seq gets no note rather than stopping the reaper.
    const last = sql`(select coalesce(max(${runEvents.seq}), -1)::bigint from ${runEvents} where ${runEvents.runId} = ${id})`;
    await tx
      .insert(runEvents)
      .values({
        runId: id,
        seq: sql`least(${last} + 1, 2147483647)::int`,
        type: 'error',
        payload: note,
      })
      .onConflictDoNothing();
  }
}

// The fields of the shared `error` event: the run page folds the server's events with the
// seat's, so this one has to read as a fatal error like any other.
type ErrorFields = Omit<Extract<RunEventDraft, { type: 'error' }>, 'type'>;
const orphaned = (minutes: number): ErrorFields => ({
  code: 'orphaned',
  message: `The computer sent no heartbeat for ${minutes} minutes.`,
  fatal: true,
});
const overstay = (cancelled: boolean): ErrorFields =>
  cancelled
    ? {
        code: 'cancelled',
        message: 'The run was asked to stop, and its computer did not stop it.',
        fatal: true,
      }
    : {
        code: 'timeout',
        message: 'The run went past its time limit, and its computer did not stop it.',
        fatal: true,
      };

/**
 * Asks the running runs that `which` picks to stop: Cancel picks one run, revoking a seat its
 * run. The seat hears it in its next heartbeat; an earlier request keeps its time.
 */
export async function requestStop(db: Db | Tx, which: SQL) {
  await db
    .update(runs)
    .set({ cancelRequestedAt: sql`coalesce(${runs.cancelRequestedAt}, now())` })
    .where(and(which, isLive()));
}

/** What runs beside the agent in its place, for its CLAUDE.md. */
function servicesSection(services: ServiceSpec[]): string {
  const lines = services.map((service) => `- \`${service.name}\`: ${service.image}`);
  return [
    '',
    '',
    '## Services beside you',
    '',
    "This project's devcontainer services run next to you, reachable by these names, as in its compose file:",
    '',
    ...lines,
    '',
  ].join('\n');
}
