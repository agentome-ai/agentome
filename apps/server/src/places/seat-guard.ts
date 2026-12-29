import { createServer, request, type Server } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import {
  AGENT_VOLUME_LABEL,
  AGENT_FOLDER,
  SEAT_AGENT_VOLUME_NAME,
  agentDiskFull,
  agentMount,
  agentVolumeName,
  DISK_FULL,
  SEAT_CLI_MARK,
  SEAT_OWNER,
  SEAT_OWNER_LABEL,
  SEAT_ROLE_LABEL,
  SEAT_RUN_LABEL,
  SEAT_RUN_LIMITS,
  SEAT_RUN_NAME,
  SEAT_RUN_PLACE_PATH,
  type SeatRunPlace,
  type SeatRunRole,
  seatRunMounts,
} from '@agentome/shared';
import { CONTAINER, fits, readBody, strip, type Verdict } from './docker-guard.js';

// The server seat's docker guard (compose's `seat-guard`). The seat takes the server agents of
// everyone, with a token in its volume that claims their runs: an agent's commands must not run
// beside it. So each run's CLI and its commands go into two containers of their own, under
// gVisor, as in a person's place; the seat's worker makes them through this guard, which has
// Docker's socket and passes nothing else. A seat broken into reaches Docker as a seat: only
// these two containers, of its own image, on its own network, with only the run's folders and
// the CLI of its volume, never the volume whole, never a capability or a folder of the host.

/** What the seat's guard knows of its installation. */
export interface SeatGuardSettings {
  /**
   * The runtime of a seat's runs, as an admin named it: gVisor's, or `runc`. Unnamed, gVisor's
   * where Docker has it, and `runc` where it has not: still a container of the run's own, away
   * from the seat's token, on the host's kernel.
   */
  runtime?: string;
  /** The compose service of the seat whose runs these are. */
  service: string;
  /** The guard's own container's hostname, to find its compose project. */
  self: string;
  /** What each agent's volume may hold, in bytes: a run that fills it past that is stopped. */
  agentDiskBytes: number;
  /** How often the volumes are measured; a minute unless a test says. */
  watchMs?: number;
}

const no = (why: string): Verdict => ({ ok: false, why });
const OK: Verdict = { ok: true };

type Body = Record<string, unknown> | undefined;

/** A seat run's container's body as the seat's worker writes it, checked field by field. */
export function seatContainerAllowed(name: string, body: Body, place: SeatRunPlace): Verdict {
  const named = SEAT_RUN_NAME.exec(name);
  if (!named) return no(`a container named ${name}`);
  const runId = named[1] ?? '';
  const role = named[2] as SeatRunRole;
  const shaped = fits(body ?? {}, CONTAINER);
  if (!shaped.ok) return shaped;
  if (body?.Image !== place.image) return no(`a container of the image ${String(body?.Image)}`);
  if (!isDeepStrictEqual(body?.Cmd, ['run-server', runId]))
    return no('a container with its own command');
  if (body?.Entrypoint !== undefined) return no('a container with its own entrypoint');
  if (body?.User !== '1000:1000') return no(`a container as the user ${String(body?.User)}`);
  if (body?.Tty === true) return no('a container with a terminal');
  const labels = (body?.Labels ?? {}) as Record<string, string>;
  const owner = labels[SEAT_OWNER_LABEL] ?? '';
  if (
    !isDeepStrictEqual(labels, {
      [SEAT_RUN_LABEL]: runId,
      [SEAT_ROLE_LABEL]: role,
      [SEAT_OWNER_LABEL]: owner,
    }) ||
    !SEAT_OWNER.test(owner)
  ) {
    return no('a container with labels other than its run’s');
  }
  const host = (body?.HostConfig ?? {}) as Record<string, unknown>;
  if (host.RestartPolicy !== undefined) return no('a container that restarts');
  if (!((host.CapDrop ?? []) as string[]).includes('ALL'))
    return no('a container with capabilities');
  if (((host.CapAdd ?? []) as string[]).length > 0) return no('a container that adds capabilities');
  if (!isDeepStrictEqual(host.SecurityOpt, ['no-new-privileges:true'])) {
    return no('a container that may gain privileges or has security options of its own');
  }
  if (host.ReadonlyRootfs !== true) return no('a container that may write its image');
  const limits: [string, number][] = [
    ['Memory', SEAT_RUN_LIMITS.memory],
    ['PidsLimit', SEAT_RUN_LIMITS.pids],
    ['NanoCpus', SEAT_RUN_LIMITS.nanoCpus],
  ];
  for (const [field, most] of limits) {
    const value = host[field];
    if (typeof value !== 'number' || value <= 0 || value > most) {
      return no(`a container without its ceiling on ${field}`);
    }
  }
  if (host.NetworkMode !== place.network) {
    return no(`a container on the network ${String(host.NetworkMode)}`);
  }
  const endpoints = Object.keys(
    ((body?.NetworkingConfig as { EndpointsConfig?: object } | undefined)?.EndpointsConfig ??
      {}) as object,
  );
  if (endpoints.some((network) => network !== place.network)) {
    return no('a container on a network besides the seat’s');
  }
  // Named every time, `runc` too: Docker's default runtime is the host's, whatever it is.
  if (host.Runtime !== place.runtime)
    return no(`a container on the runtime ${String(host.Runtime)}`);
  // Memory of its own only where a run's container has it.
  const tmpfs = Object.keys((host.Tmpfs ?? {}) as object);
  const memory = ['/tmp', '/home/node', ...(role === 'cli' ? [SEAT_CLI_MARK] : [])];
  const odd = tmpfs.find((path) => !memory.includes(path));
  if (odd !== undefined) return no(`a container with memory at ${odd}`);
  if (role === 'cli' && (host.Tmpfs as Record<string, string>)[SEAT_CLI_MARK] === undefined) {
    return no('a CLI container without its mark');
  }
  // Of the seat's volume, the run's own folders as the worker writes them, and nothing else.
  const wanted = seatRunMounts(runId, role);
  const mounts = (host.Mounts ?? []) as {
    Type?: string;
    Source?: string;
    Target?: string;
    ReadOnly?: boolean;
    VolumeOptions?: { Subpath?: string };
  }[];
  // And last, its agent's own volume, a seat agent's, never a place's: whole at /agent
  // in the folder's container, which has it always; in the run's own, one repository's folder.
  const agent = mounts.length === wanted.length + 1 ? mounts.at(-1) : undefined;
  if (agent !== undefined) {
    const volume = SEAT_AGENT_VOLUME_NAME.exec(String(agent.Source));
    const folder = agent.VolumeOptions?.Subpath;
    const shaped =
      role === 'folder'
        ? folder === undefined && agentMount(String(agent.Source))
        : folder !== undefined &&
          AGENT_FOLDER.test(folder) &&
          agentMount(String(agent.Source), folder);
    if (!volume || !shaped || !isDeepStrictEqual(agent, shaped)) {
      return no(`a container that mounts ${String(agent.Source)} at ${String(agent.Target)}`);
    }
  } else if (role === 'folder') {
    return no('a folder’s container without its agent’s volume');
  }
  if (mounts.length !== wanted.length + (agent ? 1 : 0)) {
    return no('a container with other mounts than its run’s');
  }
  for (const [i, mount] of mounts.slice(0, wanted.length).entries()) {
    const want = wanted[i];
    if (
      !want ||
      mount.Type !== 'volume' ||
      mount.Source !== place.volume ||
      mount.VolumeOptions?.Subpath !== want.subPath ||
      mount.Target !== want.target ||
      (mount.ReadOnly === true) !== want.readOnly
    ) {
      return no(
        `a container that mounts ${String(mount.Source)} ${String(mount.VolumeOptions?.Subpath)}`,
      );
    }
  }
  return OK;
}

/**
 * An agent's volume as the seat's worker asks for it: its name and its label, the same agent's,
 * and nothing else (no driver, no options: a local volume of Docker's own).
 */
export function agentVolumeAllowed(body: Body): Verdict {
  const volume = SEAT_AGENT_VOLUME_NAME.exec(String(body?.Name));
  const agent = volume?.[1];
  if (!agent) return no(`a volume named ${String(body?.Name)}`);
  if (
    !isDeepStrictEqual(body, {
      Name: agentVolumeName(agent, 'seat'),
      Labels: { [AGENT_VOLUME_LABEL]: agent },
    })
  ) {
    return no('a volume other than an agent’s');
  }
  return OK;
}

/**
 * Whether a call may pass, before a container it acts on is checked by its labels. Paths without
 * the API version. Only what the seat's worker calls: no list, no exec, no network or volume of
 * its own, no image pull, no info on the host.
 */
export function seatCallAllowed(method: string, path: string): Verdict {
  const [route = '', query = ''] = path.split('?');
  const params = new URLSearchParams(query);
  if ((method === 'GET' || method === 'HEAD') && (route === '/_ping' || route === '/version')) {
    return OK;
  }
  if (method === 'POST' && route === SEAT_RUN_PLACE_PATH) return OK;
  // An agent's own volume, made at its first run; its body is checked on its own.
  if (method === 'POST' && route === '/volumes/create') {
    return params.size === 0 ? OK : no('a volume made with options');
  }
  if (method === 'POST' && route === '/containers/create') {
    const odd = [...params.keys()].find((key) => key !== 'name');
    return odd === undefined ? OK : no(`a container made with ${odd}`);
  }
  const container = /^\/containers\/([^/?]+)(\/[a-z]+)?$/.exec(route);
  if (container) {
    const [, name = '', action = ''] = container;
    if (!SEAT_RUN_NAME.test(decodeURIComponent(name))) return no(`the container ${name}`);
    if (method === 'GET' && action === '/json') return OK;
    if (method === 'DELETE' && action === '') {
      const odd = [...params.keys()].find((key) => key !== 'force');
      return odd === undefined ? OK : no(`a delete with ${odd}`);
    }
    if (method === 'POST' && (action === '/start' || action === '/kill')) {
      return params.size === 0 ? OK : no(`${method} ${route} with options`);
    }
  }
  return no(`${method} ${route}`);
}

/** A seat run's container, inspected: its name, its state and its address, nothing more. */
export function cutSeatInspect(body: unknown): unknown {
  const found = body as
    | {
        Id?: string;
        Name?: string;
        State?: { Running?: boolean; Status?: string };
        NetworkSettings?: { Networks?: Record<string, { IPAddress?: string }> };
      }
    | undefined;
  return {
    Id: found?.Id,
    Name: found?.Name,
    State: { Running: found?.State?.Running, Status: found?.State?.Status },
    NetworkSettings: {
      Networks: Object.fromEntries(
        Object.entries(found?.NetworkSettings?.Networks ?? {}).map(([network, at]) => [
          network,
          { IPAddress: at.IPAddress },
        ]),
      ),
    },
  };
}

type Answer = { status: number; body: unknown };

/** One call to Docker, for the guard's own work. */
function call(socketPath: string, method: string, path: string, body?: unknown): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const sent = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const out = request(
      {
        socketPath,
        method,
        path: `/v1.45${path}`,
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

const filter = (labels: string[]) => encodeURIComponent(JSON.stringify({ label: labels }));
type Listed = {
  Id: string;
  Names?: string[];
  Image?: string;
  ImageID?: string;
  State?: string;
  Labels?: Record<string, string>;
};

/** Why the seat's runs cannot go into containers: the admin reads it in the run's failure. */
export class SeatGuardRefusal extends Error {}

/**
 * Where the seat's runs go, read from Docker each time: the compose project the guard is in, its
 * seat's image, network and volume, and the runtime, checked to be gVisor's where it is not
 * `runc`; with the seat containers running now, by the start of their ids.
 */
export async function seatRunPlace(
  docker: string,
  settings: Pick<SeatGuardSettings, 'runtime' | 'service' | 'self'>,
): Promise<SeatRunPlace & { seats: Set<string> }> {
  const self = await call(docker, 'GET', `/containers/${encodeURIComponent(settings.self)}/json`);
  const project = (self.body as { Config?: { Labels?: Record<string, string> } } | undefined)
    ?.Config?.Labels?.['com.docker.compose.project'];
  if (!project) throw new SeatGuardRefusal('The seat’s docker guard is not in a compose project.');
  const inProject = `com.docker.compose.project=${project}`;
  const seats = (
    await call(
      docker,
      'GET',
      `/containers/json?filters=${filter([inProject, `com.docker.compose.service=${settings.service}`])}`,
    )
  ).body as Listed[] | undefined;
  const running = (seats ?? []).filter((seat) => seat.State === 'running');
  const images = new Set(running.map((seat) => seat.ImageID ?? ''));
  const [image] = [...images];
  if (images.size !== 1 || !image) {
    throw new SeatGuardRefusal(
      images.size === 0
        ? `No ${settings.service} container of this installation is running.`
        : `The ${settings.service} containers run different images: restart them on one.`,
    );
  }
  const volumes = (
    await call(
      docker,
      'GET',
      `/volumes?filters=${filter([inProject, 'com.docker.compose.volume=agentome-seat'])}`,
    )
  ).body as { Volumes?: { Name: string }[] } | undefined;
  const volume = volumes?.Volumes?.[0]?.Name;
  if (!volume || (volumes?.Volumes?.length ?? 0) > 1) {
    throw new SeatGuardRefusal(
      'The seat’s volume, agentome-seat, is not found in this installation.',
    );
  }
  const networks = (
    await call(
      docker,
      'GET',
      `/networks?filters=${filter([inProject, 'com.docker.compose.network=seat'])}`,
    )
  ).body as { Name: string }[] | undefined;
  const network = networks?.[0]?.Name;
  if (!network || (networks?.length ?? 0) > 1) {
    throw new SeatGuardRefusal('The seat’s network, seat, is not found in this installation.');
  }
  const runtime = await runtimeOf(docker, settings.runtime);
  const seatIds = new Set(running.map((seat) => seat.Id.slice(0, 12)));
  return { image, network, volume, ...runtime, seats: seatIds };
}

/**
 * The runtime a seat's runs go under. Named by an admin: that one, checked to be gVisor's unless
 * it is `runc`. Unnamed: gVisor's where Docker has it (as `runsc` first), and a refusal where it
 * has not, as for a person's place: the host's kernel is an admin's to choose, never a fallback.
 */
async function runtimeOf(
  docker: string,
  asked: string | undefined,
): Promise<{ runtime: string; gvisor: boolean }> {
  if (asked === 'runc') return { runtime: 'runc', gvisor: false };
  const info = await call(docker, 'GET', '/info');
  const runtimes =
    (info.body as { Runtimes?: Record<string, { path?: string }> } | undefined)?.Runtimes ?? {};
  const program = (name: string) => runtimes[name]?.path?.split('/').pop();
  if (asked === undefined) {
    const found = ['runsc', ...Object.keys(runtimes)].find((name) => program(name) === 'runsc');
    if (found) return { runtime: found, gvisor: true };
    throw new SeatGuardRefusal(
      'Docker on the seat’s host has no gVisor, so the seat’s runs would share the host’s kernel. Install gVisor and register its runsc with Docker, or accept that with AGENTOME_SEAT_RUNTIME=runc in .env, then start the seat again (docker compose --profile server-seat up -d).',
    );
  }
  const named = program(asked);
  if (named !== 'runsc') {
    throw new SeatGuardRefusal(
      named === undefined
        ? `Docker has no runtime ${asked}, which AGENTOME_SEAT_RUNTIME names: install gVisor and register its runsc under that name, or set AGENTOME_SEAT_RUNTIME=runc to run the seat's runs on the host's kernel.`
        : `The runtime ${asked}, which AGENTOME_SEAT_RUNTIME names, runs ${named}, not gVisor's runsc.`,
    );
  }
  return { runtime: asked, gvisor: true };
}

/**
 * What a seat left behind when it stopped mid-run, and what seats gone left. A seat names the runs
 * it has `going` as it asks for its next, a task and an answer in a chat at most: whatever else
 * carries its name is no run of its now.
 */
export async function sweepSeatRuns(
  docker: string,
  owner: string,
  seats: Set<string>,
  going: ReadonlySet<string> = new Set(),
) {
  const made = (
    await call(docker, 'GET', `/containers/json?all=true&filters=${filter([SEAT_RUN_LABEL])}`)
  ).body as Listed[] | undefined;
  for (const left of made ?? []) {
    const by = (left.Labels?.[SEAT_OWNER_LABEL] ?? '').slice(0, 12);
    const name = (left.Names?.[0] ?? '').replace(/^\//, '');
    const run = SEAT_RUN_NAME.exec(name)?.[1];
    if (run === undefined) continue;
    if ((by === owner.slice(0, 12) && !going.has(run)) || !seats.has(by)) {
      await call(docker, 'DELETE', `/containers/${encodeURIComponent(name)}?force=true`);
    }
  }
}

/**
 * Deletes every seat run's container that mounts an agent's volume but the run's own: a run that
 * ended badly, its containers left. One run of an agent at a time is the server's rule by its
 * runs' states; this makes it so for their containers, before another mounts the volume.
 */
export async function sweepAgentVolume(docker: string, volume: string, runId: string) {
  const listed = (
    await call(
      docker,
      'GET',
      `/containers/json?all=true&filters=${encodeURIComponent(
        JSON.stringify({ label: [SEAT_RUN_LABEL], volume: [volume] }),
      )}`,
    )
  ).body as (Listed & { Mounts?: { Name?: string }[] })[] | undefined;
  for (const left of listed ?? []) {
    const name = (left.Names?.[0] ?? '').replace(/^\//, '');
    const run = SEAT_RUN_NAME.exec(name)?.[1];
    if (run === undefined || run === runId) continue;
    if (!left.Mounts?.some((mount) => mount.Name === volume)) continue;
    await call(docker, 'DELETE', `/containers/${encodeURIComponent(name)}?force=true`);
  }
}

/**
 * Stops the seat's runs whose agent's volume holds more than it may: the volume is cut to its
 * limit only before a run, and Docker gives a volume no size of its own. `stopping` hears each run
 * and why before its containers go: its seat asks as soon as the first is gone.
 */
export async function stopOverfull(
  docker: string,
  limitBytes: number,
  stopping: (run: string, why: string) => void,
) {
  const asked = async (method: string, path: string, fine: number[]) => {
    const answer = await call(docker, method, path);
    if (!fine.includes(answer.status)) {
      throw new Error(`${method} ${path.split('?')[0]} answered ${answer.status}`);
    }
    return answer.body;
  };
  const at = Date.now();
  const held = (await asked('GET', '/system/df?type=volume', [200])) as
    { Volumes?: { Name?: string; UsageData?: { Size?: number } }[] } | undefined;
  for (const { Name = '', UsageData } of held?.Volumes ?? []) {
    const bytes = UsageData?.Size ?? 0;
    if (bytes <= limitBytes || !SEAT_AGENT_VOLUME_NAME.test(Name)) continue;
    const listed = (await asked(
      'GET',
      `/containers/json?filters=${encodeURIComponent(
        JSON.stringify({ label: [SEAT_RUN_LABEL], volume: [Name] }),
      )}`,
      [200],
    )) as (Listed & { Created?: number; Mounts?: { Name?: string }[] })[] | undefined;
    for (const container of listed ?? []) {
      const name = (container.Names?.[0] ?? '').replace(/^\//, '');
      const [, run, role] = SEAT_RUN_NAME.exec(name) ?? [];
      // Not a folder step: it is what cuts the volume to its limit.
      if (run === undefined || role === 'folder') continue;
      if (!container.Mounts?.some((mount) => mount.Name === Name)) continue;
      // Not one that came after the measuring: its volume was cut to its limit before it.
      if (((container.Created ?? 0) + 1) * 1000 > at) continue;
      stopping(run, agentDiskFull(bytes));
      // 409: its seat is deleting it already.
      await asked('DELETE', `/containers/${encodeURIComponent(name)}?force=true`, [204, 404, 409]);
    }
  }
}

/** The seat's guard: a server on its own socket, Docker's socket behind it. */
export function seatGuard(
  dockerSocket: string,
  settings: SeatGuardSettings,
  log: (line: string) => void,
): Server {
  const refuse = (send: (status: number, text: string) => void, why: string) => {
    log(`seat-guard: refused ${why}`);
    send(403, JSON.stringify({ message: `The seat's docker guard refuses ${why}` }));
  };
  // Why a run was stopped here, told when its seat ends it; a seat that died never asks.
  const stopped = new Map<string, string>();
  const whyStopped = (container: string) => {
    const message = stopped.get(SEAT_RUN_NAME.exec(container)?.[1] ?? '');
    return message && JSON.stringify({ code: DISK_FULL, message });
  };
  const watch = setInterval(() => {
    stopOverfull(dockerSocket, settings.agentDiskBytes, (run, why) => {
      if (!stopped.has(run)) log(`seat-guard: stopping the run ${run}: ${why}`);
      stopped.set(run, why);
      for (const old of [...stopped.keys()].slice(0, -100)) stopped.delete(old);
    }).catch((error: unknown) =>
      log(`seat-guard: could not hold the agents' volumes to their limit: ${String(error)}`),
    );
  }, settings.watchMs ?? 60_000);
  return createServer((incoming, outgoing) => {
    void (async () => {
      const method = incoming.method ?? 'GET';
      const path = strip(incoming.url ?? '/');
      const route = path.split('?')[0] ?? '';
      const raw = await readBody(incoming);
      const send = (status: number, text: string) => {
        outgoing.writeHead(status, { 'content-type': 'application/json' });
        outgoing.end(text);
      };
      let body: Body;
      try {
        body = raw.length ? (JSON.parse(raw.toString('utf8')) as Body) : undefined;
      } catch {
        return refuse(send, 'a body that is not JSON');
      }
      const verdict = seatCallAllowed(method, path);
      if (!verdict.ok) return refuse(send, verdict.why);
      if (route === SEAT_RUN_PLACE_PATH) {
        const owner = String(body?.owner ?? '');
        if (!SEAT_OWNER.test(owner)) return refuse(send, `the seat ${owner}`);
        const going = new Set(Array.isArray(body?.going) ? body.going.map(String) : []);
        try {
          const { seats, ...place } = await seatRunPlace(dockerSocket, settings);
          if (!seats.has(owner.slice(0, 12))) return refuse(send, `the seat ${owner}, not running`);
          await sweepSeatRuns(dockerSocket, owner, seats, going);
          if (!place.gvisor) {
            log(
              "seat-guard: Docker has no gVisor here, so the seat's runs run under runc: apart from the seat and its token, but on the host's kernel",
            );
          }
          return send(200, JSON.stringify(place));
        } catch (error) {
          if (!(error instanceof SeatGuardRefusal)) throw error;
          log(`seat-guard: ${error.message}`);
          return send(409, JSON.stringify({ message: error.message }));
        }
      }
      if (method === 'POST' && route === '/volumes/create') {
        const made = agentVolumeAllowed(body);
        if (!made.ok) return refuse(send, made.why);
        const answer = await call(dockerSocket, 'POST', '/volumes/create', body);
        return send(answer.status, answer.body === undefined ? '' : JSON.stringify(answer.body));
      }
      if (method === 'POST' && route === '/containers/create') {
        const name = new URLSearchParams(path.split('?')[1] ?? '').get('name') ?? '';
        const owner = String(
          ((body?.Labels ?? {}) as Record<string, unknown>)[SEAT_OWNER_LABEL] ?? '',
        );
        if (!SEAT_OWNER.test(owner)) return refuse(send, 'a container without its seat');
        let place: SeatRunPlace & { seats: Set<string> };
        try {
          place = await seatRunPlace(dockerSocket, settings);
        } catch (error) {
          if (!(error instanceof SeatGuardRefusal)) throw error;
          return send(409, JSON.stringify({ message: error.message }));
        }
        if (!place.seats.has(owner.slice(0, 12)))
          return refuse(send, `the seat ${owner}, not running`);
        const made = seatContainerAllowed(name, body, place);
        if (!made.ok) return refuse(send, made.why);
        const mounted = (
          (body?.HostConfig as { Mounts?: { Source?: string }[] } | undefined)?.Mounts ?? []
        ).find((mount) => SEAT_AGENT_VOLUME_NAME.test(String(mount.Source)));
        if (mounted) {
          await sweepAgentVolume(
            dockerSocket,
            String(mounted.Source),
            SEAT_RUN_NAME.exec(name)?.[1] ?? '',
          );
        }
        // What goes to Docker is the guard's writing of what it checked, not the bytes it was sent.
        const answer = await call(
          dockerSocket,
          'POST',
          `/containers/create?name=${encodeURIComponent(name)}`,
          body,
        );
        return send(answer.status, answer.body === undefined ? '' : JSON.stringify(answer.body));
      }
      // A container acted on or read is a seat run's by its labels, not only by its name.
      const name = decodeURIComponent(/^\/containers\/([^/?]+)/.exec(route)?.[1] ?? '');
      const found = await call(dockerSocket, 'GET', `/containers/${encodeURIComponent(name)}/json`);
      if (found.status === 404) {
        const why = method === 'DELETE' ? whyStopped(name) : undefined;
        return send(404, why ?? JSON.stringify({ message: `No such container: ${name}` }));
      }
      const labels = (found.body as { Config?: { Labels?: Record<string, string> } } | undefined)
        ?.Config?.Labels;
      if (labels?.[SEAT_RUN_LABEL] === undefined) {
        return refuse(send, `the container ${name}, which no seat made`);
      }
      if (method === 'GET') return send(found.status, JSON.stringify(cutSeatInspect(found.body)));
      const answer = await call(dockerSocket, method, path);
      const why = method === 'DELETE' ? whyStopped(name) : undefined;
      // The guard stopped it and may be deleting it now, which Docker answers with 409.
      if (why && [204, 404, 409].includes(answer.status)) return send(404, why);
      send(answer.status, answer.body === undefined ? '' : JSON.stringify(answer.body));
    })().catch((error: unknown) => {
      log(`seat-guard: ${String(error)}`);
      if (!outgoing.headersSent) outgoing.writeHead(500, { 'content-type': 'application/json' });
      outgoing.end(JSON.stringify({ message: 'The seat’s docker guard failed' }));
    });
  }).on('close', () => clearInterval(watch));
}
