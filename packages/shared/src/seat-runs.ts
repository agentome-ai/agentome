// A server seat's run in containers of its own (compose's `seat-guard`): what the seat's worker
// asks the seat's docker guard for, and what the guard lets through. The worker writes the
// containers' bodies by these, and the guard checks them by the same, so the two cannot drift.
// The seat holds its connection, with the token that claims every server agent's runs, in its
// volume's top folder: a run's container mounts only its own run's folders and the CLI, never
// the volume whole, so neither the CLI nor a command the agent runs can read it.

/**
 * A run's two containers: the CLI's, and the sandbox where the agent's commands run; and the
 * folder's, a sandbox alone before and after them, where the agent's volume is readied and its
 * commits read.
 */
export type SeatRunRole = 'cli' | 'sandbox' | 'folder';

/** The label with the run's id on each of its containers; a seat run's container has no other but the role's. */
export const SEAT_RUN_LABEL = 'ai.agentome.seat-run';
/** The label with the container's role in its run. */
export const SEAT_ROLE_LABEL = 'ai.agentome.seat-role';
/** The label with the seat's container that made it: the seat sweeps its own leftovers. */
export const SEAT_OWNER_LABEL = 'ai.agentome.seat-owner';

const RUN_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** A seat run's container's name: not a place's (`agentome-place-…`, `agentome-run-…`). */
export const SEAT_RUN_NAME = new RegExp(`^agentome-seat-run-(${RUN_ID})-(cli|sandbox|folder)$`);
/** A run's id as the server makes them. */
export const SEAT_RUN_ID = new RegExp(`^${RUN_ID}$`);
/** A seat's container, by the hostname Docker gives it: its id's start. */
export const SEAT_OWNER = /^[0-9a-f]{12,64}$/;

export const seatRunName = (runId: string, role: SeatRunRole) =>
  `agentome-seat-run-${runId}-${role}`;

/** The ports a run's container serves on: as in a place (apps/worker remote.ts). */
export const SEAT_RUN_PORTS: Record<SeatRunRole, number> = {
  cli: 7419,
  sandbox: 7420,
  folder: 7420,
};

/** The CLI container's mark, which turns its bash and git into the sandbox's (deploy/sandbox-shim.sh). */
export const SEAT_CLI_MARK = '/run/agentome-cli';

/** Each container's ceiling: as the seat's own in compose.yaml. */
export const SEAT_RUN_LIMITS = { memory: 8 * 1024 ** 3, pids: 1024, nanoCpus: 2_000_000_000 };

/** The label with the agent's id on its volume. */
/** Why a run was stopped: its agent's volume grew past what it may hold. */
export const DISK_FULL = 'disk_full';
export const agentDiskFull = (bytes: number) =>
  `This agent's folders hold ${(bytes / 1024 ** 3).toFixed(1)} GB, more than an agent may keep on this server (AGENTOME_AGENT_DISK_GB), so the run was stopped before it filled the disk. Start the agent's folders fresh, or ask an admin to raise the limit.`;

export const AGENT_VOLUME_LABEL = 'ai.agentome.agent';
/**
 * An agent's volume, which holds its folders by repository and nothing else: a place's
 * agents' and the server seat's apart, so neither guard lets its caller reach the other's.
 */
export const agentVolumeName = (agentId: string, on: 'place' | 'seat' = 'place') =>
  on === 'seat' ? `agentome-seat-agent-${agentId}` : `agentome-agent-${agentId}`;
/** A place's agent's volume's name, its agent's id taken. */
export const AGENT_VOLUME_NAME = new RegExp(`^agentome-agent-(${RUN_ID})$`);
/** A server seat's agent's volume's name, its agent's id taken. */
export const SEAT_AGENT_VOLUME_NAME = new RegExp(`^agentome-seat-agent-(${RUN_ID})$`);
/** A repository's folder in an agent's volume: 16 hex of its address. */
export const AGENT_FOLDER = /^[0-9a-f]{16}$/;
/** Where a run's containers mount their agent's volume: a folder the image gives the node user. */
export const AGENT_HOME = '/agent';

/** A mount of the seat's volume: its folder there, at the same path as in the seat. */
export type SeatMount = { subPath: string; target: string; readOnly: boolean };

const at = (subPath: string, readOnly: boolean): SeatMount => ({
  subPath,
  target: `/seat/${subPath}`,
  readOnly,
});

/**
 * What each container mounts of the seat's volume. The CLI's: the run's folder, where the worker
 * wrote its profile, its gateway's config and its clone, and the CLI as the seat installed and
 * checked it, read-only. The sandbox's: the git proxy's password and the agent's profile,
 * read-only, and the clone it works in; not the gateway's config, which holds the run's token.
 */
export function seatRunMounts(runId: string, role: SeatRunRole): SeatMount[] {
  if (role === 'folder') return [at(`runs/${runId}/git`, true)];
  return role === 'cli'
    ? [at(`runs/${runId}`, false), at('cli', true)]
    : [
        at(`runs/${runId}/git`, true),
        at(`runs/${runId}/profile`, true),
        at(`runs/${runId}/repo`, false),
      ];
}

/**
 * An agent's volume in a container: whole at AGENT_HOME in the folder's container, where only the
 * worker runs; in a run's own containers only the run's repository, at its path there, so a run
 * sees no other repository the agent cloned.
 */
export function agentMount(volume: string, folder?: string) {
  return folder === undefined
    ? { Type: 'volume', Source: volume, Target: AGENT_HOME, ReadOnly: false }
    : {
        Type: 'volume',
        Source: volume,
        Target: `${AGENT_HOME}/${folder}`,
        ReadOnly: false,
        VolumeOptions: { Subpath: folder },
      };
}

/** Where a container has memory of its own: /tmp and the home, and the CLI container's mark. */
export function seatRunTmpfs(role: SeatRunRole): Record<string, string> {
  return {
    '/tmp': 'mode=1777,size=2g,exec',
    '/home/node': 'mode=0755,uid=1000,gid=1000,size=2g,exec',
    ...(role === 'cli' && { [SEAT_CLI_MARK]: 'ro,size=4k,mode=0555' }),
  };
}

/** What the seat's guard tells the seat's worker: where its runs' containers go. */
export type SeatRunPlace = {
  /** The image the seat runs, by its id: its runs' containers run the same. */
  image: string;
  /** The compose network the seat is on, with the app and the egress proxy. */
  network: string;
  /** The seat's volume. */
  volume: string;
  /**
   * The runtime its runs' containers run under: gVisor's where Docker has it, `runc` where it
   * has not or an admin chose it.
   */
  runtime: string;
  /**
   * Whether that runtime is gVisor's. Without it a run's containers are still apart from the
   * seat and its token, but share the host's kernel: the run says so in its transcript.
   */
  gvisor: boolean;
};

/** The guard's own call, beside Docker's: where a seat's runs go, its leftovers swept first. */
export const SEAT_RUN_PLACE_PATH = '/agentome/seat-run';

/** What the worker gives for a run's container beyond where it goes. */
export type SeatRunSpec = {
  runId: string;
  role: SeatRunRole;
  /** The container's own key, for its `run-server`. */
  key: string;
  /** The seat's container, by the hostname Docker gave it. */
  owner: string;
  /** Its environment besides the run server's own. */
  env: [string, string][];
  /** `name:address` for the app and the egress proxy: it asks no DNS. */
  hosts: string[];
  /**
   * The run's agent, whose volume it mounts, where it keeps its folders: the folder's container
   * whole, the run's own the repository's folder alone.
   */
  agent?: { id: string; folder?: string };
};

/**
 * A seat run's container's body, as the seat's worker sends it and its guard checks it: the seat's
 * image as `run-server`, as the node user, no capability and no way to gain one, its image
 * read-only, memory of its own, the seat's network and no DNS, the seat's runtime by name.
 */
export function seatRunContainer(place: SeatRunPlace, spec: SeatRunSpec) {
  return {
    Image: place.image,
    Cmd: ['run-server', spec.runId],
    Env: [
      ...spec.env,
      ['AGENTOME_RUN_KEY', spec.key],
      ['AGENTOME_RUN_PORT', String(SEAT_RUN_PORTS[spec.role])],
      // The folder's container serves as a sandbox does.
      ['AGENTOME_RUN_ROLE', spec.role === 'folder' ? 'sandbox' : spec.role],
    ].map(([name, value]) => `${name}=${value}`),
    User: '1000:1000',
    Labels: {
      [SEAT_RUN_LABEL]: spec.runId,
      [SEAT_ROLE_LABEL]: spec.role,
      [SEAT_OWNER_LABEL]: spec.owner,
    },
    HostConfig: {
      // Docker's init as the first process: it reaps what a killed command left behind.
      Init: true,
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges:true'],
      ReadonlyRootfs: true,
      Tmpfs: seatRunTmpfs(spec.role),
      Mounts: [
        ...seatRunMounts(spec.runId, spec.role).map((mount) => ({
          Type: 'volume',
          Source: place.volume,
          Target: mount.target,
          ReadOnly: mount.readOnly,
          VolumeOptions: { Subpath: mount.subPath },
        })),
        ...(spec.agent
          ? [
              agentMount(
                agentVolumeName(spec.agent.id, 'seat'),
                spec.role === 'folder' ? undefined : spec.agent.folder,
              ),
            ]
          : []),
      ],
      Memory: SEAT_RUN_LIMITS.memory,
      PidsLimit: SEAT_RUN_LIMITS.pids,
      NanoCpus: SEAT_RUN_LIMITS.nanoCpus,
      NetworkMode: place.network,
      ExtraHosts: spec.hosts,
      // No resolver: a name it may reach is in its /etc/hosts, and DNS is no way out.
      Dns: ['127.0.0.1'],
      Runtime: place.runtime,
    },
  };
}
