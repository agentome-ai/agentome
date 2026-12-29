import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SEAT_OWNER_LABEL,
  SEAT_ROLE_LABEL,
  SEAT_RUN_LABEL,
  type SeatRunPlace,
  type SeatRunRole,
  seatRunContainer,
  seatRunName,
} from '@agentome/shared';
import { madeByLauncher, callAllowed } from './docker-guard.js';
import {
  agentVolumeAllowed,
  seatCallAllowed,
  seatContainerAllowed,
  seatGuard,
  seatRunPlace,
} from './seat-guard.js';

const RUN = '0b9c3f0e-6f43-4a1e-9d55-6d1f1a2b3c4d';
const SEAT = 'a1b2c3d4e5f6';
const place: SeatRunPlace = {
  image: 'sha256:seat',
  network: 'agentome_seat',
  volume: 'agentome_agentome-seat',
  runtime: 'runsc',
  gvisor: true,
};
const body = (role: SeatRunRole, runId = RUN) =>
  seatRunContainer(place, {
    runId,
    role,
    key: 'k',
    owner: SEAT,
    env: [['HOME', '/home/node']],
    hosts: ['app:172.20.0.2', 'place-egress:172.20.0.3'],
  }) as unknown as Record<string, unknown>;
const host = (made: Record<string, unknown>) => made.HostConfig as Record<string, unknown>;
const AGENT = '7c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const FOLDER = '0123456789abcdef';
const VOLUME = `agentome-seat-agent-${AGENT}`;
const withAgent = (role: SeatRunRole, agentId = AGENT) =>
  seatRunContainer(place, {
    runId: RUN,
    role,
    key: 'k',
    owner: SEAT,
    env: [['HOME', '/home/node']],
    hosts: [],
    agent: { id: agentId, folder: FOLDER },
  }) as unknown as Record<string, unknown>;
const lastMount = (made: Record<string, unknown>) =>
  (host(made).Mounts as Record<string, unknown>[]).at(-1)!;

describe('an agent’s volume on the server seat', () => {
  it('is mounted whole in the folder’s container, and only the run’s repository in the run’s own', () => {
    for (const role of ['cli', 'sandbox', 'folder'] as const) {
      expect(seatContainerAllowed(seatRunName(RUN, role), withAgent(role), place), role).toEqual({
        ok: true,
      });
    }
    // The folder's container is for the volume: without it, nothing.
    expect(seatContainerAllowed(seatRunName(RUN, 'folder'), body('folder'), place).ok).toBe(false);
    // It sees the git proxy's password, read-only, and nothing else of the run.
    const mounts = host(withAgent('folder')).Mounts as { Target: string; ReadOnly: boolean }[];
    expect(mounts.map((mount) => [mount.Target, mount.ReadOnly])).toEqual([
      [`/seat/runs/${RUN}/git`, true],
      ['/agent', false],
    ]);
    // The run's own: one repository, at its path, no other the agent cloned.
    for (const role of ['cli', 'sandbox'] as const) {
      expect(lastMount(withAgent(role))).toEqual({
        Type: 'volume',
        Source: VOLUME,
        Target: `/agent/${FOLDER}`,
        ReadOnly: false,
        VolumeOptions: { Subpath: FOLDER },
      });
    }
  });

  it('is a seat agent’s volume only, in its one shape, with no part of another', () => {
    const refused = (role: SeatRunRole, change: (mount: Record<string, unknown>) => void) => {
      const made = withAgent(role);
      change(lastMount(made));
      return seatContainerAllowed(seatRunName(RUN, role), made, place).ok;
    };
    // A run's container with the whole volume, or the folder's with a part.
    expect(
      refused('sandbox', (m) => {
        m.Target = '/agent';
        delete m.VolumeOptions;
      }),
    ).toBe(false);
    expect(
      refused('folder', (m) => {
        m.Target = `/agent/${FOLDER}`;
        m.VolumeOptions = { Subpath: FOLDER };
      }),
    ).toBe(false);
    // Elsewhere, another subpath, the seat's volume, or a place's agent's volume.
    expect(refused('sandbox', (m) => (m.Target = '/seat'))).toBe(false);
    expect(refused('cli', (m) => (m.VolumeOptions = { Subpath: '..' }))).toBe(false);
    expect(
      refused('cli', (m) => {
        m.VolumeOptions = { Subpath: 'fedcba9876543210' };
      }),
    ).toBe(false);
    expect(refused('sandbox', (m) => (m.Source = place.volume))).toBe(false);
    expect(refused('folder', (m) => (m.Source = `agentome-agent-${AGENT}`))).toBe(false);
    expect(refused('folder', (m) => (m.ReadOnly = true))).toBe(false);
    const two = withAgent('cli');
    (host(two).Mounts as object[]).push(lastMount(two));
    expect(seatContainerAllowed(seatRunName(RUN, 'cli'), two, place).ok).toBe(false);
  });

  it('is made as Docker’s own local volume, named and labelled for its agent', () => {
    const asked = { Name: VOLUME, Labels: { 'ai.agentome.agent': AGENT } };
    expect(agentVolumeAllowed(asked)).toEqual({ ok: true });
    for (const odd of [
      { ...asked, Labels: { 'ai.agentome.agent': RUN } },
      { ...asked, Driver: 'local', DriverOpts: { type: 'none', o: 'bind', device: '/' } },
      { ...asked, Name: 'agentome_agentome-seat' },
      // A place's agent's volume: not the seat's to make or mount.
      { ...asked, Name: `agentome-agent-${AGENT}` },
      { Name: asked.Name },
    ]) {
      expect(agentVolumeAllowed(odd).ok, JSON.stringify(odd)).toBe(false);
    }
  });
});

describe('a seat run’s container', () => {
  it('passes as the worker writes it, for each role', () => {
    for (const role of ['cli', 'sandbox'] as const) {
      expect(seatContainerAllowed(seatRunName(RUN, role), body(role), place)).toEqual({ ok: true });
    }
  });

  it('never mounts the seat’s volume whole, where its connection is', () => {
    const made = body('cli');
    (host(made).Mounts as object[]).push({
      Type: 'volume',
      Source: place.volume,
      Target: '/seat',
      VolumeOptions: { Subpath: '' },
    });
    expect(seatContainerAllowed(seatRunName(RUN, 'cli'), made, place).ok).toBe(false);
    const whole = body('sandbox');
    host(whole).Mounts = [{ Type: 'volume', Source: place.volume, Target: '/seat' }];
    expect(seatContainerAllowed(seatRunName(RUN, 'sandbox'), whole, place).ok).toBe(false);
  });

  it('mounts no other run’s folder, and no other volume or folder of the host', () => {
    const other = '11111111-2222-4333-8444-555555555555';
    const theirs = body('sandbox', other);
    expect(seatContainerAllowed(seatRunName(RUN, 'sandbox'), theirs, place).ok).toBe(false);
    const bind = body('cli');
    (host(bind).Mounts as { Type: string; Source: string }[])[0] = {
      Type: 'bind',
      Source: '/var/run/docker.sock',
    };
    expect(seatContainerAllowed(seatRunName(RUN, 'cli'), bind, place).ok).toBe(false);
    const elsewhere = body('cli');
    (host(elsewhere).Mounts as { Source: string }[])[0]!.Source = 'agentome_agentome-data';
    expect(seatContainerAllowed(seatRunName(RUN, 'cli'), elsewhere, place).ok).toBe(false);
    // The CLI as the seat checked it stays read-only.
    const writable = body('cli');
    (host(writable).Mounts as { ReadOnly: boolean }[])[1]!.ReadOnly = false;
    expect(seatContainerAllowed(seatRunName(RUN, 'cli'), writable, place).ok).toBe(false);
  });

  it('runs under the seat’s runtime by name, never Docker’s default', () => {
    const none = body('cli');
    delete host(none).Runtime;
    expect(seatContainerAllowed(seatRunName(RUN, 'cli'), none, place).ok).toBe(false);
    const runc = body('cli');
    host(runc).Runtime = 'runc';
    expect(seatContainerAllowed(seatRunName(RUN, 'cli'), runc, place).ok).toBe(false);
  });

  it('gets no privilege, capability, host namespace or way to gain one', () => {
    const cases: [string, unknown][] = [
      ['Privileged', true],
      ['CapAdd', ['SYS_ADMIN']],
      ['CapDrop', []],
      ['SecurityOpt', ['no-new-privileges:true', 'seccomp=unconfined']],
      ['SecurityOpt', []],
      ['ReadonlyRootfs', false],
      ['PidMode', 'host'],
      ['NetworkMode', 'host'],
      ['NetworkMode', 'agentome_default'],
      ['Binds', ['/:/host']],
      ['Memory', 64 * 1024 ** 3],
      ['PidsLimit', 0],
      ['RestartPolicy', { Name: 'always' }],
    ];
    for (const [field, value] of cases) {
      const made = body('sandbox');
      host(made)[field] = value;
      expect(
        seatContainerAllowed(seatRunName(RUN, 'sandbox'), made, place).ok,
        `${field} ${JSON.stringify(value)}`,
      ).toBe(false);
    }
  });

  it('runs only the run server of the seat’s own image, as the node user', () => {
    const cases: [string, unknown][] = [
      ['Image', 'alpine'],
      ['Cmd', ['sh', '-c', 'cat /seat/config.json']],
      ['Entrypoint', ['sh']],
      ['User', '0:0'],
      ['Labels', { [SEAT_RUN_LABEL]: RUN, [SEAT_ROLE_LABEL]: 'cli' }],
      [
        'Labels',
        {
          [SEAT_RUN_LABEL]: RUN,
          [SEAT_ROLE_LABEL]: 'cli',
          [SEAT_OWNER_LABEL]: SEAT,
          'ai.agentome.place': 'x',
        },
      ],
    ];
    for (const [field, value] of cases) {
      const made = body('cli');
      made[field] = value;
      expect(seatContainerAllowed(seatRunName(RUN, 'cli'), made, place).ok, field).toBe(false);
    }
    expect(seatContainerAllowed('agentome-run-x', body('cli'), place).ok).toBe(false);
    // A sandbox's body under a CLI's name: the CLI's mounts and mark are not the sandbox's.
    expect(seatContainerAllowed(seatRunName(RUN, 'cli'), body('sandbox'), place).ok).toBe(false);
  });

  it('is no place’s: the places’ guard neither acts on nor makes one', () => {
    expect(madeByLauncher(body('cli').Labels as Record<string, string>)).toBe(false);
    const settings = { runtimes: ['runsc'], peers: [] };
    expect(
      callAllowed('DELETE', `/containers/${seatRunName(RUN, 'cli')}`, undefined, settings).ok,
    ).toBe(false);
  });
});

describe('the seat guard’s calls', () => {
  it('passes the seat’s few and nothing else', () => {
    const name = seatRunName(RUN, 'cli');
    for (const [method, path] of [
      ['GET', '/_ping'],
      ['POST', '/agentome/seat-run'],
      ['POST', `/containers/create?name=${name}`],
      ['POST', `/containers/${name}/start`],
      ['POST', `/containers/${name}/kill`],
      ['GET', `/containers/${name}/json`],
      ['DELETE', `/containers/${name}?force=true`],
      ['POST', '/volumes/create'],
    ]) {
      expect(seatCallAllowed(method!, path!), `${method} ${path}`).toEqual({ ok: true });
    }
    for (const [method, path] of [
      ['GET', '/info'],
      ['GET', '/containers/json'],
      ['GET', '/containers/agentome-seat-1/json'],
      ['POST', `/containers/${name}/exec`],
      ['POST', `/containers/${name}/start?detachKeys=x`],
      ['POST', '/containers/agentome-seat-1/kill'],
      ['DELETE', '/containers/agentome-seat-1?force=true'],
      ['POST', '/networks/create'],
      ['POST', '/volumes/create?driver=local'],
      ['GET', '/volumes'],
      ['DELETE', '/volumes/agentome-agent-0b9c3f0e-6f43-4a1e-9d55-6d1f1a2b3c4d'],
      ['POST', '/images/create?fromImage=alpine'],
      ['POST', `/containers/create?name=${name}&platform=x`],
      ['POST', '/build'],
    ]) {
      expect(seatCallAllowed(method!, path!).ok, `${method} ${path}`).toBe(false);
    }
  });
});

// The guard on its socket, with a Docker of its own behind it: what Docker is sent.
describe('the seat guard on its socket', () => {
  let dir: string;
  let docker: Server;
  let guard: Server;
  const got: { method: string; path: string; body: string }[] = [];
  const containers = new Map<
    string,
    { labels: Record<string, string>; state: string; volumes?: string[]; created?: number }
  >();
  /** Being deleted already, which Docker answers with 409. */
  const going = new Set<string>();
  const sizes = new Map<string, number>();
  let runtimes: Record<string, { path: string }> = { runsc: { path: '/usr/local/bin/runsc' } };

  const json = (outgoing: import('node:http').ServerResponse, status: number, value: unknown) => {
    outgoing.writeHead(status, { 'content-type': 'application/json' });
    outgoing.end(JSON.stringify(value));
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'agentome-seat-guard-'));
    docker = createServer((incoming, outgoing) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('end', () => {
        const path = (incoming.url ?? '').replace(/^\/v\d+\.\d+/, '');
        const sent = Buffer.concat(chunks).toString();
        got.push({ method: incoming.method ?? '', path, body: sent });
        const [route = '', query = ''] = path.split('?');
        const filters = new URLSearchParams(query).get('filters') ?? '';
        if (route === '/info') return json(outgoing, 200, { Runtimes: runtimes });
        if (route === '/system/df') {
          return json(outgoing, 200, {
            Volumes: [...sizes].map(([Name, Size]) => ({ Name, UsageData: { Size } })),
          });
        }
        if (route === '/volumes') return json(outgoing, 200, { Volumes: [{ Name: place.volume }] });
        if (route === '/networks') return json(outgoing, 200, [{ Name: place.network }]);
        if (route === '/containers/json') {
          if (filters.includes('com.docker.compose.service=seat')) {
            return json(outgoing, 200, [
              { Id: `${SEAT}0000`, ImageID: place.image, State: 'running' },
            ]);
          }
          return json(
            outgoing,
            200,
            [...containers].map(([name, found]) => ({
              Id: name,
              Names: [`/${name}`],
              Labels: found.labels,
              State: found.state,
              Created: found.created ?? 0,
              Mounts: (found.volumes ?? []).map((Name) => ({ Name })),
            })),
          );
        }
        const inspected = /^\/containers\/([^/?]+)\/json$/.exec(route);
        if (inspected) {
          const name = decodeURIComponent(inspected[1] ?? '');
          if (name === 'guard') {
            return json(outgoing, 200, {
              Config: { Labels: { 'com.docker.compose.project': 'agentome' } },
            });
          }
          const found = containers.get(name);
          if (!found) return json(outgoing, 404, { message: 'no such container' });
          return json(outgoing, 200, {
            Id: name,
            Name: `/${name}`,
            Config: { Labels: found.labels, Env: ['AGENTOME_RUN_KEY=secret'] },
            State: { Running: true, Status: 'running' },
            Mounts: [{ Source: '/var/lib/docker/volumes/x' }],
            NetworkSettings: { Networks: { [place.network]: { IPAddress: '172.20.0.9' } } },
          });
        }
        if (route === '/containers/create') {
          const name = new URLSearchParams(query).get('name') ?? '';
          const labels = (JSON.parse(sent) as { Labels: Record<string, string> }).Labels;
          containers.set(name, { labels, state: 'created' });
          return json(outgoing, 201, { Id: name });
        }
        const removed = /^\/containers\/([^/?]+)$/.exec(route);
        if (removed && incoming.method === 'DELETE') {
          const name = decodeURIComponent(removed[1] ?? '');
          if (going.has(name)) return json(outgoing, 409, { message: 'already in progress' });
          containers.delete(name);
          outgoing.writeHead(204);
          return outgoing.end();
        }
        outgoing.writeHead(204);
        outgoing.end();
      });
    });
    await new Promise<void>((resolve) => docker.listen(join(dir, 'docker.sock'), resolve));
    guard = seatGuard(
      join(dir, 'docker.sock'),
      { service: 'seat', self: 'guard', agentDiskBytes: 1000, watchMs: 20 },
      () => undefined,
    );
    await new Promise<void>((resolve) => guard.listen(join(dir, 'guard.sock'), resolve));
  });

  afterAll(() => {
    guard?.close();
    docker?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    got.length = 0;
    containers.clear();
    going.clear();
    sizes.clear();
    runtimes = { runsc: { path: '/usr/local/bin/runsc' } };
  });

  const ask = (method: string, path: string, sent?: unknown) =>
    new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      const bytes = sent === undefined ? undefined : Buffer.from(JSON.stringify(sent));
      const out = request(
        {
          socketPath: join(dir, 'guard.sock'),
          method,
          path: `/v1.45${path}`,
          headers: bytes && { 'content-type': 'application/json', 'content-length': bytes.length },
        },
        (answer) => {
          const chunks: Buffer[] = [];
          answer.on('data', (chunk: Buffer) => chunks.push(chunk));
          answer.on('end', () => {
            const text = Buffer.concat(chunks).toString();
            resolve({ status: answer.statusCode ?? 0, body: text ? JSON.parse(text) : undefined });
          });
        },
      );
      out.on('error', reject);
      out.end(bytes);
    });

  it("stops a run whose agent's volume outgrew its limit, and says so as the seat ends it", async () => {
    const volumeOf = (n: number) => `agentome-seat-agent-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4${n}`;
    const runOf = (n: number) => `11111111-2222-4333-8444-55555555555${n}`;
    for (const n of [1, 2]) {
      for (const role of ['cli', 'sandbox'] as const) {
        containers.set(seatRunName(runOf(n), role), {
          labels: { [SEAT_RUN_LABEL]: runOf(n), [SEAT_OWNER_LABEL]: SEAT },
          state: 'running',
          volumes: [volumeOf(n)],
        });
      }
    }
    sizes.set(volumeOf(1), 1001).set(volumeOf(2), 1000);
    await vi.waitFor(() => expect(containers.size).toBe(2));
    expect([...containers.keys()]).toEqual([
      seatRunName(runOf(2), 'cli'),
      seatRunName(runOf(2), 'sandbox'),
    ]);
    const gone = await ask('DELETE', `/containers/${seatRunName(runOf(1), 'cli')}?force=true`);
    expect(gone).toMatchObject({
      status: 404,
      body: { code: 'disk_full', message: expect.stringContaining('AGENTOME_AGENT_DISK_GB') },
    });
  });

  it('tells why while the container is still going, and leaves a run begun after the measuring', async () => {
    const volume = 'agentome-seat-agent-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c43';
    const [old, fresh] = [
      seatRunName('11111111-2222-4333-8444-555555555553', 'cli'),
      seatRunName('11111111-2222-4333-8444-555555555554', 'cli'),
    ];
    const run = {
      labels: { [SEAT_RUN_LABEL]: 'x', [SEAT_OWNER_LABEL]: SEAT },
      state: 'running',
      volumes: [volume],
    };
    containers.set(old, run);
    containers.set(fresh, { ...run, created: Date.now() / 1000 + 60 });
    going.add(old);
    sizes.set(volume, 1001);
    const deleted = () => got.filter((asked) => asked.method === 'DELETE');
    await vi.waitFor(() => expect(deleted()).not.toEqual([]));
    expect(await ask('DELETE', `/containers/${old}?force=true`)).toMatchObject({
      status: 404,
      body: { code: 'disk_full' },
    });
    expect(deleted().some((asked) => asked.path.includes(fresh))).toBe(false);
  });

  it('tells the seat where its runs go, and sweeps what it left', async () => {
    containers.set(seatRunName('11111111-2222-4333-8444-555555555555', 'cli'), {
      labels: { [SEAT_RUN_LABEL]: 'x', [SEAT_OWNER_LABEL]: SEAT },
      state: 'running',
    });
    containers.set(seatRunName('11111111-2222-4333-8444-666666666666', 'cli'), {
      labels: { [SEAT_RUN_LABEL]: 'y', [SEAT_OWNER_LABEL]: 'ffffffffffff' },
      state: 'running',
    });
    const answer = await ask('POST', '/agentome/seat-run', { owner: SEAT });
    expect(answer).toEqual({ status: 200, body: place });
    expect(containers.size).toBe(0);
  });

  it('leaves the runs the seat names as going, of its own alone', async () => {
    const [task, old, gone] = ['5', '6', '7'].map(
      (n) => `11111111-2222-4333-8444-${n.repeat(12)}`,
    ) as [string, string, string];
    for (const [run, by] of [
      [task, SEAT],
      [old, SEAT],
      [gone, 'ffffffffffff'],
    ] as const) {
      containers.set(seatRunName(run, 'cli'), {
        labels: { [SEAT_RUN_LABEL]: run, [SEAT_OWNER_LABEL]: by },
        state: 'running',
      });
    }
    await ask('POST', '/agentome/seat-run', { owner: SEAT, going: [task, gone] });
    expect([...containers.keys()]).toEqual([seatRunName(task, 'cli')]);
  });

  it('refuses a seat that is not running', async () => {
    expect((await ask('POST', '/agentome/seat-run', { owner: 'bbbbbbbbbbbb' })).status).toBe(403);
  });

  it('refuses where Docker has no gVisor, and finds it under any name', async () => {
    runtimes = { runc: { path: 'runc' } };
    const refused = await ask('POST', '/agentome/seat-run', { owner: SEAT });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain('AGENTOME_SEAT_RUNTIME=runc');
    // gVisor under another name is gVisor still.
    runtimes = { runc: { path: 'runc' }, 'gvisor-sandbox': { path: '/opt/gvisor/runsc' } };
    expect((await ask('POST', '/agentome/seat-run', { owner: SEAT })).body).toEqual({
      ...place,
      runtime: 'gvisor-sandbox',
      gvisor: true,
    });
  });

  it('refuses a runtime an admin named that is not gVisor’s, and takes runc by name', async () => {
    const socket = join(dir, 'docker.sock');
    runtimes = { runsc: { path: '/usr/bin/runc' } };
    await expect(
      seatRunPlace(socket, { runtime: 'runsc', service: 'seat', self: 'guard' }),
    ).rejects.toThrow(/not gVisor/);
    await expect(
      seatRunPlace(socket, { runtime: 'kata', service: 'seat', self: 'guard' }),
    ).rejects.toThrow(/no runtime kata/);
    expect(
      await seatRunPlace(socket, { runtime: 'runc', service: 'seat', self: 'guard' }),
    ).toMatchObject({ runtime: 'runc', gvisor: false });
  });

  it('makes, starts, reads and deletes a run’s containers, and shows nothing of them but their address', async () => {
    for (const role of ['sandbox', 'cli'] as const) {
      const name = seatRunName(RUN, role);
      expect((await ask('POST', `/containers/create?name=${name}`, body(role))).status).toBe(201);
      expect((await ask('POST', `/containers/${name}/start`)).status).toBe(204);
      const read = await ask('GET', `/containers/${name}/json`);
      expect(read.body).toEqual({
        Id: name,
        Name: `/${name}`,
        State: { Running: true, Status: 'running' },
        NetworkSettings: { Networks: { [place.network]: { IPAddress: '172.20.0.9' } } },
      });
    }
    const name = seatRunName(RUN, 'cli');
    expect((await ask('DELETE', `/containers/${name}?force=true`)).status).toBe(204);
    expect(containers.has(name)).toBe(false);
  });

  it('sends Docker nothing it refused', async () => {
    const made = body('cli');
    host(made).Binds = ['/:/host'];
    const name = seatRunName(RUN, 'cli');
    expect((await ask('POST', `/containers/create?name=${name}`, made)).status).toBe(403);
    expect((await ask('POST', '/containers/create?name=agentome-seat-1', body('cli'))).status).toBe(
      403,
    );
    expect(got.some((call) => call.path.startsWith('/containers/create'))).toBe(false);
  });

  it('acts on no container a seat did not make, whatever its name', async () => {
    const name = seatRunName(RUN, 'cli');
    containers.set(name, { labels: { 'com.docker.compose.service': 'app' }, state: 'running' });
    expect((await ask('DELETE', `/containers/${name}?force=true`)).status).toBe(403);
    expect((await ask('GET', `/containers/${name}/json`)).status).toBe(403);
    expect(containers.has(name)).toBe(true);
  });
});
