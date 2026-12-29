import { describe, expect, it } from 'vitest';
import type { Guard } from './seat-runs.js';
import { seatContainers } from './seat-runs.js';

const RUN = '0b9c3f0e-6f43-4a1e-9d55-6d1f1a2b3c4d';
const place = {
  image: 'sha256:seat',
  network: 'p_seat',
  volume: 'p_agentome-seat',
  runtime: 'runsc',
  gvisor: true,
};

function fakeGuard(answers: Record<string, number> = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const guard: Guard = async (method, path, body) => {
    calls.push({ method, path, body });
    const status = answers[`${method} ${path.split('?')[0]}`];
    if (path === '/agentome/seat-run') return { status: status ?? 200, body: place };
    if (method === 'POST' && (path.startsWith('/containers/create') || path === '/volumes/create'))
      return { status: status ?? 201, body: {} };
    if (method === 'GET') {
      const role = path.includes('-cli/') ? 'cli' : 'sandbox';
      return {
        status: 200,
        body: {
          NetworkSettings: {
            Networks: { p_seat: { IPAddress: `10.0.0.${role === 'cli' ? 2 : 3}` } },
          },
        },
      };
    }
    return { status: status ?? 204, body: undefined };
  };
  return { calls, guard };
}

describe("a server seat's run containers", () => {
  it('asks its guard where they go, makes the sandbox then the CLI, and finds them by address', async () => {
    const { calls, guard } = fakeGuard();
    const made = seatContainers({
      guard,
      serverUrl: 'http://app:3000',
      egress: 'place-egress:3128',
      owner: 'a1b2c3d4e5f6',
      resolve: async (name) => (name === 'app' ? '10.0.0.10' : '10.0.0.11'),
    });
    const at = await made.start(RUN);
    expect(at.cli).toMatchObject({ host: '10.0.0.2', port: 7419 });
    expect(at.sandbox).toMatchObject({ host: '10.0.0.3', port: 7420 });
    expect(at.cli.key).not.toBe(at.sandbox.key);
    expect(at.gvisor).toBe(true);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /agentome/seat-run',
      `POST /containers/create?name=agentome-seat-run-${RUN}-sandbox`,
      `POST /containers/agentome-seat-run-${RUN}-sandbox/start`,
      `GET /containers/agentome-seat-run-${RUN}-sandbox/json`,
      `POST /containers/create?name=agentome-seat-run-${RUN}-cli`,
      `POST /containers/agentome-seat-run-${RUN}-cli/start`,
      `GET /containers/agentome-seat-run-${RUN}-cli/json`,
    ]);
    const cli = calls[4]?.body as {
      HostConfig: {
        Mounts: { VolumeOptions: { Subpath: string } }[];
        ExtraHosts: string[];
        Runtime: string;
      };
    };
    // Of the seat's volume, the run's folder and the CLI: never its top, where its connection is.
    expect(cli.HostConfig.Mounts.map((mount) => mount.VolumeOptions.Subpath)).toEqual([
      `runs/${RUN}`,
      'cli',
    ]);
    expect(cli.HostConfig.ExtraHosts).toEqual(['app:10.0.0.10', 'place-egress:10.0.0.11']);
    expect(cli.HostConfig.Runtime).toBe('runsc');
    await made.end(RUN);
    expect(calls.slice(-2).map((call) => `${call.method} ${call.path}`)).toEqual([
      `DELETE /containers/agentome-seat-run-${RUN}-cli?force=true`,
      `DELETE /containers/agentome-seat-run-${RUN}-sandbox?force=true`,
    ]);
  });

  it("makes the agent's volume, a folder container with it whole, and gives the run its repository alone", async () => {
    const AGENT = '7d1e2f3a-4b5c-4d6e-8f70-1a2b3c4d5e6f';
    const { calls, guard } = fakeGuard();
    const made = seatContainers({
      guard,
      serverUrl: 'http://app:3000',
      egress: 'place-egress:3128',
      owner: 'a1b2c3d4e5f6',
      resolve: async () => '10.0.0.10',
    });
    await made.startFolder?.(RUN, AGENT);
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /agentome/seat-run',
      'POST /volumes/create',
      `POST /containers/create?name=agentome-seat-run-${RUN}-folder`,
      `POST /containers/agentome-seat-run-${RUN}-folder/start`,
      `GET /containers/agentome-seat-run-${RUN}-folder/json`,
    ]);
    expect(calls[1]?.body).toEqual({
      Name: `agentome-seat-agent-${AGENT}`,
      Labels: { 'ai.agentome.agent': AGENT },
    });
    type Mount = { Source: string; Target: string; ReadOnly: boolean; VolumeOptions?: object };
    const mounts = (body: unknown) =>
      (body as { HostConfig: { Mounts: Mount[] } }).HostConfig.Mounts.map((m) => [
        m.Source,
        m.Target,
        m.ReadOnly,
      ]);
    // The git proxy's password, read-only, and the volume: no CLI, no run folder to write.
    expect(mounts(calls[2]?.body)).toEqual([
      [place.volume, `/seat/runs/${RUN}/git`, true],
      [`agentome-seat-agent-${AGENT}`, '/agent', false],
    ]);
    await made.endFolder?.(RUN);
    expect(calls.at(-1)).toMatchObject({
      method: 'DELETE',
      path: `/containers/agentome-seat-run-${RUN}-folder?force=true`,
    });

    calls.length = 0;
    await made.start(RUN, undefined, { id: AGENT, folder: '0123456789abcdef' });
    const runs = calls.filter((c) => c.path.startsWith('/containers/create'));
    expect(runs).toHaveLength(2);
    for (const call of runs) {
      const own = (call.body as { HostConfig: { Mounts: Mount[] } }).HostConfig.Mounts.at(-1);
      expect(own).toEqual({
        Type: 'volume',
        Source: `agentome-seat-agent-${AGENT}`,
        Target: '/agent/0123456789abcdef',
        ReadOnly: false,
        VolumeOptions: { Subpath: '0123456789abcdef' },
      });
    }
  });

  it('tells why the guard had stopped the run, as it ends it', async () => {
    const seat = { serverUrl: 'http://app:3000', egress: undefined, owner: 'a1b2c3d4e5f6' };
    const stopped = seatContainers({
      ...seat,
      guard: async () => ({ status: 404, body: { code: 'disk_full', message: 'It holds 21 GB' } }),
    });
    expect(await stopped.end(RUN)).toBe('It holds 21 GB');
    expect(await seatContainers({ ...seat, guard: fakeGuard().guard }).end(RUN)).toBeUndefined();
  });

  it('fails the run with what the guard said when it cannot make them', async () => {
    const { guard } = fakeGuard({ 'POST /agentome/seat-run': 409 });
    const made = seatContainers({
      guard,
      serverUrl: 'http://app:3000',
      egress: undefined,
      owner: 'a1b2c3d4e5f6',
    });
    await expect(made.start(RUN)).rejects.toThrow(/could not make the run's containers/);
  });
});
