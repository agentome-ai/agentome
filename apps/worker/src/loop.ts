import { backoff, seatClient, sleep, Unauthorized } from './client.js';
import type { Lane, LaunchPackage } from './client.js';
import { alive, describe, readConnection, readState, writeState } from './config.js';
import type { Connection, Log, Settings, WorkerState } from './config.js';
import { claudeSignIn, probe } from './claude/launcher.js';
import { codexSignIn, probeCodex } from './codex/launcher.js';
import { asksConsent } from './platform.js';
import { idleMs } from './presence.js';
import { signedInPlans } from './coding-plans.js';
import { executeRun } from './run.js';
import type { RunDeps } from './run.js';
import { shippingLog } from './shipping.js';
import { removeRuns } from './workspace.js';
import { guardAt, seatContainers } from './seat-runs.js';

// The seat: ask the server for a run, execute it, ask again, one task at a time, and only while
// somebody is at the computer. Beside the task it answers in team chats, one answer at a time, so
// that nobody waits for an agent's work to end to hear from it. An outage is waited out; a refused seat token ends the
// loop, because no amount of waiting brings a revoked seat back.

/** The engines as people call them, and what signs each in. */
export const ENGINES: Record<string, { name: string; signIn: string }> = {
  'claude-code': { name: 'Claude Code', signIn: 'claude' },
  codex: { name: 'Codex', signIn: 'codex login' },
};

export const WAITS_FOR_SANDBOX =
  "Windows has no sandbox for the agent's commands: this computer takes runs once an admin allows it to run them without one, in Admin, Computers.";

export const WAITS_FOR_CONSENT =
  "Windows has no sandbox for the agent's commands: this computer takes no runs until you agree to that here: agentome-worker allow-without-sandbox";

export const WAITS_FOR_OWNER =
  "its owner is not at work in Agentome: this place takes their agents' runs while a tab of Agentome is open and in use.";

export const DISCONNECTED =
  'This computer was disconnected; connect it again with a new code from Admin, Computers: agentome-worker connect <code> --server <url>';

export interface WorkerOptions {
  readonly connection: Connection;
  readonly settings: Settings;
  /** Stops the loop; a run in progress is cancelled and finished first. */
  readonly signal: AbortSignal;
  readonly log: Log;
  /** Milliseconds since the last keyboard or mouse input; this computer's by default. */
  readonly idle?: () => Promise<number>;
  /** How long to wait before looking for somebody again. */
  readonly awayPauseMs?: number;
  /** How often the engines are asked whether they are signed in. */
  readonly signInEveryMs?: number;
  readonly backoff?: (attempt: number) => number;
  /** The SHA-256 of this worker's file, as the server names the bundle it hands out. */
  readonly build?: string;
  readonly run?: Pick<
    RunDeps,
    'cliPath' | 'codexPath' | 'env' | 'timing' | 'self' | 'containers' | 'volumes'
  >;
}

export async function runWorker(options: WorkerOptions): Promise<'stopped' | 'disconnected'> {
  const client = seatClient(options.connection);
  // Every line goes to the file and, a batch at a time, to the server.
  const shipping = shippingLog(options.log, (lines) => client.logs(lines));
  try {
    return await work({ ...options, log: shipping.log }, client);
  } finally {
    await shipping.stop();
  }
}

async function work(
  options: WorkerOptions,
  client: ReturnType<typeof seatClient>,
): Promise<'stopped' | 'disconnected'> {
  const { connection, settings, signal, log } = options;
  const { home, keepWorkspaces: keepWorkspace } = settings;
  // A server seat has no keyboard to wait for: it is always there. A person's place has none
  // either: the server gives it a run only while its owner is at work, by the web app.
  const idle =
    settings.server || settings.place ? async () => 0 : (options.idle ?? (() => idleMs()));
  const delay = options.backoff ?? backoff;
  // A worker that was killed leaves its run's folder behind; one still alive needs its.
  const previous = readState(home)?.pid;
  if (!keepWorkspace && (previous === undefined || !alive(previous))) {
    try {
      removeRuns(home, options.run?.env ?? process.env);
    } catch (error) {
      log('error', `the folders of earlier runs could not be removed (${describe(error)})`);
    }
  }
  let state: WorkerState = { pid: process.pid };
  const save = (change: Partial<WorkerState>) => {
    state = { ...state, ...change };
    writeState(home, state);
  };
  save({});
  log('info', `worker started for ${connection.serverUrl}, seat ${connection.seatId}`);
  if (settings.server) {
    log(
      settings.seatGuard ? 'info' : 'warn',
      settings.seatGuard
        ? "each run's CLI and commands run in containers of their own, made through the seat's docker guard"
        : "no docker guard for this seat (AGENTOME_SEAT_GUARD): agents with a shell fail here, since their commands would run beside the seat's token",
    );
  }

  // Claude Code is the worker's own engine; Codex counts when it is on this computer. A computer
  // with Codex alone, as a person with a ChatGPT subscription has it, takes Codex runs only.
  const codex = await probeCodex({ cliPath: options.run?.codexPath, env: options.run?.env });
  const claude = await probe({ cliPath: options.run?.cliPath, env: options.run?.env });
  const engines =
    codex.installed && !claude.installed
      ? ['codex']
      : codex.installed
        ? ['claude-code', 'codex']
        : ['claude-code'];
  // Said once, for whoever wonders why Codex agents do not run here: the Codex inside the
  // ChatGPT app is not on the PATH.
  if (!codex.installed)
    log('info', 'no `codex` on the PATH of this worker; taking Claude Code runs only');
  // A run of an engine that is signed out fails at its first request, and the next one after
  // it: the engines are asked first, and the server keeps their runs in the queue. A
  // server seat is not asked: it works with a model connection's key.
  let signedOut: string[] = [];
  // The plan each signed-in engine names, `claude-code:max`, for the person's page.
  let plans: string[] = [];
  let askedAt = 0;
  // The runs of both lanes now.
  const going = new Set<string>();
  // Both lanes wait for one question's answer, rather than claim before it is in.
  let asking = Promise.resolve();
  const askSignIn = () => {
    // In a place the CLIs that are asked read the folders a run writes to, beside the seat's
    // token: never while one goes. The last answer stands until it ends.
    if (settings.signInHome && going.size > 0) return asking.catch(() => undefined);
    if (!settings.server && Date.now() - askedAt >= (options.signInEveryMs ?? 60_000)) {
      askedAt = Date.now();
      asking = askEngines();
    }
    return asking;
  };
  const askEngines = async () => {
    const cli = { env: options.run?.env };
    const out: string[] = [];
    const named: string[] = [];
    const said = [
      engines.includes('claude-code') &&
        (['claude-code', await claudeSignIn({ ...cli, cliPath: options.run?.cliPath })] as const),
      codex.installed &&
        (['codex', await codexSignIn({ ...cli, cliPath: options.run?.codexPath })] as const),
    ];
    for (const answer of said) {
      if (!answer) continue;
      const [engine, signIn] = answer;
      if (signIn.signedOut) out.push(engine);
      else if (signIn.plan) named.push(`${engine}:${signIn.plan}`);
    }
    // The coding plans signed in in a place, which no CLI is asked about: they are files of ours.
    plans = settings.signInHome ? [...named, ...signedInPlans(settings.signInHome)] : named;
    for (const engine of out.filter((name) => !signedOut.includes(name))) {
      const { name, signIn } = ENGINES[engine] ?? { name: engine, signIn: engine };
      log(
        'warn',
        `${name} is not signed in on this computer; taking no runs for it. Run \`${signIn}\` and sign in.`,
      );
    }
    for (const engine of signedOut.filter((name) => !out.includes(name))) {
      log('info', `${ENGINES[engine]?.name ?? engine} is signed in again; taking its runs`);
    }
    if (out.join() !== signedOut.join()) save({ signedOut: out.length ? out : undefined });
    signedOut = out;
  };
  // The environment's value until the server names the owner's (with every claim answer).
  let idleMinutes = settings.idleMinutes;
  let waitingForOwner = false;
  let waitingForServices = false;
  // A server seat without its guard has no containers to keep two runs apart: one at a time.
  const lanes: (Lane | undefined)[] =
    settings.server && !settings.seatGuard ? [undefined] : ['tasks', 'chat'];
  // When one lane ends, the other claims nothing more, and the run it has goes on to its end.
  const ending = new AbortController();
  const claiming = AbortSignal.any([signal, ending.signal]);
  const take = async (lane: Lane | undefined): Promise<'stopped' | 'disconnected'> => {
    let failures = 0;
    while (!claiming.aborted) {
      // An idle time that cannot be read counts as somebody being there (presence.ts).
      const idleFor = await idle().catch(() => 0);
      if (idleFor > idleMinutes * 60_000) {
        if (state.awaySince === undefined) {
          log('info', `nobody at the computer for ${idleMinutes} min; taking no runs`);
          save({ awaySince: new Date().toISOString() });
        }
        await sleep(options.awayPauseMs ?? 60_000, claiming);
        continue;
      }
      if (state.awaySince !== undefined) {
        log('info', 'somebody is at the computer again; taking runs');
        save({ awaySince: undefined });
      }

      // Asked of the file each time: the person may agree, or take it back, while this runs.
      const waitsForConsent =
        asksConsent(settings) && readConnection(home)?.withoutSandbox !== true;
      if (waitsForConsent !== (state.waitsForConsent === true)) {
        if (waitsForConsent) log('warn', WAITS_FOR_CONSENT);
        save({ waitsForConsent: waitsForConsent || undefined });
      }

      let launch: LaunchPackage | undefined;
      try {
        await askSignIn();
        const answer = await client.claim(
          claiming,
          engines,
          options.build,
          signedOut,
          plans,
          lane,
          waitsForConsent,
        );
        launch = answer.launch;
        if ((answer.waitsForOwner === true) !== waitingForOwner) {
          waitingForOwner = answer.waitsForOwner === true;
          if (waitingForOwner) log('info', WAITS_FOR_OWNER);
          else log('info', 'its owner is at work again; taking runs');
        }
        // No answer in a chat waits for services: that lane knows nothing of them.
        if (lane !== 'chat' && (answer.waitsForServices === true) !== waitingForServices) {
          waitingForServices = answer.waitsForServices === true;
          if (waitingForServices) log('info', "the next run's services are starting beside it");
        }
        if ((answer.waitsForSandbox === true) !== (state.waitsForSandbox === true)) {
          if (answer.waitsForSandbox) log('warn', WAITS_FOR_SANDBOX);
          save({ waitsForSandbox: answer.waitsForSandbox });
        }
        if (answer.idleMinutes !== undefined && answer.idleMinutes !== idleMinutes) {
          log('info', `idle time is now ${answer.idleMinutes} min, as set on the platform`);
          idleMinutes = answer.idleMinutes;
        }
        failures = 0;
        save({ lastClaimAt: new Date().toISOString() });
      } catch (error) {
        if (claiming.aborted) break;
        if (error instanceof Unauthorized) {
          return 'disconnected';
        }
        log('warn', `the claim failed (${describe(error)}); trying again`);
        await sleep(delay(failures++), claiming);
        continue;
      }
      if (launch === undefined) continue;
      if (waitsForConsent) {
        log('error', `run ${launch.run.id} not started: ${WAITS_FOR_CONSENT}`);
        await sleep(delay(failures++), claiming);
        continue;
      }

      const { run, agent, task } = launch;
      log('info', `run ${run.id} claimed: ${agent.name}${task ? `, "${task.title}"` : ''}`);
      going.add(run.id);
      // The other lane may be asking about the sign-in: the run starts once that is over.
      if (settings.signInHome) await asking.catch(() => undefined);
      const startedAt = new Date().toISOString();
      // The task it works on, for the person at the computer: a chat shows its own answers.
      if (lane !== 'chat') {
        save({ activeRun: { id: run.id, agent: agent.name, task: task?.title, startedAt } });
      }
      const containers =
        settings.server && settings.seatGuard
          ? seatContainers({
              guard: guardAt(settings.seatGuard),
              serverUrl: client.serverUrl,
              egress: (options.run?.env ?? process.env).AGENTOME_PLACE_EGRESS,
              going: () => [...going],
            })
          : undefined;
      const deps = {
        client,
        log,
        signal,
        home,
        keepWorkspace,
        server: settings.server,
        place: settings.place,
        // In a person's place each run's CLI runs in a container of its own, with the
        // sign-in folders of the place's home.
        ...(settings.place && settings.signInHome && { signInHome: settings.signInHome }),
        chat: lane === 'chat',
        beside: () => going.size > 1,
        // On a server seat with its guard, each run's CLI and commands in containers of their own.
        ...(containers && { containers }),
        // Each agent's folders in a volume of its own: in a place through the server, which has
        // the launcher make the folder's container; on a server seat through its guard.
        ...(settings.agentVolumes && {
          volumes: {
            diskBytes: settings.agentVolumes.diskBytes,
            ...(containers?.startFolder && containers.endFolder
              ? { startFolder: containers.startFolder, endFolder: containers.endFolder }
              : {
                  startFolder: (runId: string, _agentId: string, stop?: AbortSignal) =>
                    client.startFolder(runId, stop),
                  endFolder: (runId: string) => client.endFolder(runId),
                }),
          },
        }),
        ...options.run,
      };
      const status = await executeRun(launch, deps).finally(() => going.delete(run.id));
      if (lane !== 'chat') save({ activeRun: undefined });
      log('info', `run ${run.id} finished: ${status}`);
      // A sign-in that ended during the run: asked before the next run is taken.
      if (status === 'failed') askedAt = 0;
      // A server seat works on one task per container: its compose service starts it again clean, so
      // nothing of this run, which may be another person's, is left for the next. An answer in a
      // chat ran in containers of its own, and does not wait for a new seat each time.
      if (settings.server && lane !== 'chat') break;
    }
    return 'stopped';
  };
  const ended = await Promise.all(lanes.map((lane) => take(lane).finally(() => ending.abort())));
  if (ended.includes('disconnected')) {
    log('error', DISCONNECTED);
    save({ pid: undefined });
    return 'disconnected';
  }
  save({ pid: undefined });
  log('info', 'worker stopped');
  return 'stopped';
}
