import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request } from 'node:http';
import { hostname } from 'node:os';
import {
  AGENT_VOLUME_LABEL,
  agentVolumeName,
  DISK_FULL,
  SEAT_RUN_PLACE_PATH,
  SEAT_RUN_PORTS,
  type SeatRunPlace,
  type SeatRunRole,
  seatRunContainer,
  seatRunName,
} from '@agentome/shared';
import type { RunServer } from './remote.js';

// A server seat's runs in containers of their own, made through the seat's docker guard
// (compose's `seat-guard`, apps/server places/seat-guard.ts). The seat holds its connection, with
// the token that claims every server agent's runs: the CLI and the agent's commands run beside
// it no more, but in two containers that see only the run's folders, as in a person's place.

/** Where a run's containers serve, as `executeRun` takes them from a place's server too. */
export type RunContainers = {
  cli: RunServer;
  sandbox: RunServer;
  docker: boolean;
  /** Whether they run under gVisor; without it, on the host's kernel. */
  gvisor: boolean;
};

/** How a seat's worker makes and ends a run's containers. */
export interface SeatContainers {
  /** With `agent`, they mount its repository's folder in its volume. */
  start(
    runId: string,
    signal?: AbortSignal,
    agent?: { id: string; folder: string },
  ): Promise<RunContainers>;
  /** Why the guard had stopped the run, when it had. */
  end(runId: string): Promise<string | undefined>;
  /** The container of the run's folder steps, alone, with the agent's volume, made if new. */
  startFolder?(runId: string, agentId: string, signal?: AbortSignal): Promise<RunServer>;
  endFolder?(runId: string): Promise<void>;
}

type Answer = { status: number; body: unknown };

/** The guard, on its socket: Docker's API, as far as it lets a seat go. */
export function guardAt(socketPath: string) {
  return (method: string, path: string, body?: unknown, signal?: AbortSignal) =>
    new Promise<Answer>((resolve, reject) => {
      const sent = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const out = request(
        {
          socketPath,
          method,
          path: `/v1.45${path}`,
          signal,
          headers: sent
            ? { 'content-type': 'application/json', 'content-length': sent.length }
            : undefined,
        },
        (answer) => {
          const chunks: Buffer[] = [];
          answer.on('data', (chunk: Buffer) => chunks.push(chunk));
          answer.on('end', () => {
            let said: unknown;
            try {
              said = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch {
              said = undefined;
            }
            resolve({ status: answer.statusCode ?? 502, body: said });
          });
        },
      );
      out.on('error', reject);
      out.end(sent);
    });
}

export type Guard = ReturnType<typeof guardAt>;

const message = (answer: Answer) =>
  (answer.body as { message?: unknown } | undefined)?.message ?? `status ${answer.status}`;

/**
 * The seat's runs' containers, made through its guard. `serverUrl` and `egress` name the app and
 * the egress proxy, which a run's container finds in its /etc/hosts: it asks no DNS.
 */
export function seatContainers(options: {
  guard: Guard;
  serverUrl: string;
  egress: string | undefined;
  /** The runs the seat has now: the guard deletes any other container it left. */
  going?: () => string[];
  /** The seat's container, as Docker named it: its runs carry it. */
  owner?: string;
  /** How a name is found here: the tests' own. */
  resolve?: (name: string) => Promise<string>;
  /** Where a container's address is read: on the seat's network by default. */
  addressOf?: (found: unknown, place: SeatRunPlace) => string | undefined;
}): SeatContainers {
  const { guard } = options;
  const owner = options.owner ?? hostname();
  const resolve = options.resolve ?? (async (name: string) => (await lookup(name)).address);
  const addressOf =
    options.addressOf ??
    ((found: unknown, place: SeatRunPlace) =>
      (found as { NetworkSettings?: { Networks?: Record<string, { IPAddress?: string }> } })
        ?.NetworkSettings?.Networks?.[place.network]?.IPAddress || undefined);
  const remove = async (runId: string, roles: readonly SeatRunRole[] = ['cli', 'sandbox']) => {
    let why: string | undefined;
    for (const role of roles) {
      const gone = await guard('DELETE', `/containers/${seatRunName(runId, role)}?force=true`);
      if (gone.status !== 204 && gone.status !== 404) {
        throw new Error(
          `The run's ${role} container could not be deleted: ${String(message(gone))}`,
        );
      }
      const said = gone.body as { code?: unknown; message?: unknown } | undefined;
      if (said?.code === DISK_FULL) why = String(said.message);
    }
    return why;
  };
  /** Where the run's containers go, and the names they find the app and the proxy by. */
  const where = async (signal?: AbortSignal) => {
    const asked = await guard(
      'POST',
      SEAT_RUN_PLACE_PATH,
      { owner, going: options.going?.() ?? [] },
      signal,
    );
    if (asked.status !== 200) {
      throw new Error(`The seat could not make the run's containers: ${String(message(asked))}`);
    }
    const place = asked.body as SeatRunPlace;
    const names = [
      new URL(options.serverUrl).hostname,
      ...(options.egress ? [options.egress.split(':')[0] ?? ''] : []),
    ].filter(Boolean);
    const hosts = await Promise.all(
      [...new Set(names)].map(async (name) => `${name}:${await resolve(name)}`),
    );
    return { place, hosts };
  };
  const make = async (
    at: Awaited<ReturnType<typeof where>>,
    runId: string,
    role: SeatRunRole,
    agent: { id: string; folder?: string } | undefined,
    signal?: AbortSignal,
  ): Promise<RunServer> => {
    const key = randomBytes(32).toString('base64url');
    const name = seatRunName(runId, role);
    const body = seatRunContainer(at.place, {
      runId,
      role,
      key,
      owner,
      env: [['HOME', '/home/node']],
      hosts: at.hosts,
      ...(agent !== undefined && { agent }),
    });
    const made = await guard('POST', `/containers/create?name=${name}`, body, signal);
    if (made.status !== 201) {
      throw new Error(`The run's ${role} container could not be made: ${String(message(made))}`);
    }
    const started = await guard('POST', `/containers/${name}/start`, undefined, signal);
    if (started.status !== 204 && started.status !== 304) {
      throw new Error(`The run's ${role} container did not start: ${String(message(started))}`);
    }
    const found = await guard('GET', `/containers/${name}/json`, undefined, signal);
    const host = found.status === 200 ? addressOf(found.body, at.place) : undefined;
    if (!host) throw new Error(`The run's ${role} container has no address on the seat's network`);
    return { host, port: SEAT_RUN_PORTS[role], key };
  };
  return {
    async start(runId, signal, agent) {
      const at = await where(signal);
      // The sandbox first: the CLI container's bash reaches it from its first command.
      const sandbox = await make(at, runId, 'sandbox', agent, signal);
      const cli = await make(at, runId, 'cli', agent, signal);
      return { cli, sandbox, docker: false, gvisor: at.place.gvisor === true };
    },
    async startFolder(runId, agentId, signal) {
      const at = await where(signal);
      // Docker makes a volume once: asked again, it answers the one it has.
      const volume = await guard(
        'POST',
        '/volumes/create',
        { Name: agentVolumeName(agentId, 'seat'), Labels: { [AGENT_VOLUME_LABEL]: agentId } },
        signal,
      );
      if (volume.status !== 201) {
        throw new Error(`The agent's volume could not be made: ${String(message(volume))}`);
      }
      return make(at, runId, 'folder', { id: agentId }, signal);
    },
    endFolder: async (runId) => void (await remove(runId, ['folder'])),
    end: (runId) => remove(runId),
  };
}
