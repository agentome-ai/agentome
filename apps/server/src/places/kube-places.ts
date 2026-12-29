import { setTimeout as wait } from 'node:timers/promises';
import { type Kube, type KubeExec, kubeError } from './kube.js';
import type { ServiceSpec } from '../projects/devcontainer.js';
import {
  CLI_MARK,
  codexCliFolders,
  NO_RUNTIME,
  placeRuntime,
  type PlaceNetwork,
  type Places,
  sandboxMounts,
  newRunKey,
  placeEnv,
  Refusal,
  RUN_PORTS,
  runEnv,
  runMounts,
  type RunSpec,
  SERVICE_CAP_DROP,
  type Shape,
  shellFor,
  SIGN_IN,
} from './launcher.js';

// Places as pods in the launcher's own namespace: the launcher on Kubernetes. A place is a pod
// with two volume claims; sleeping deletes the pod and keeps the claims, waking makes it again.
// The manifests' NetworkPolicies let a place reach the app and the egress proxy only.

export interface KubePlaceSettings extends PlaceNetwork {
  kube: Kube;
  exec: KubeExec;
  /** The seat image of this release. */
  image: string;
  /** How long to wait for a pod to start, end or go. */
  patience?: { tries: number; everyMs: number };
  /**
   * The app's and the proxy's addresses by their names: a place asks no DNS, so it is given them
   * (the launcher looks them up when it starts).
   */
  aliases?: { ip: string; hostnames: string[] }[];
  /** The RuntimeClass of places and runs (AGENTOME_PLACE_RUNTIME), gVisor's; unset, the default. */
  runtime?: string;
}

const NAME = 'agentome-place-';
const LABEL = 'ai.agentome.place';
const RUN = 'ai.agentome.run';
/** Which of a run's two pods: the policies tell them apart by it. */
const ROLE = 'ai.agentome.role';
type Role = 'cli' | 'sandbox';
const runName = (runId: string, role: Role = 'cli') =>
  `agentome-run-${runId}${role === 'cli' ? '' : '-sandbox'}`;
/** The handlers gVisor's RuntimeClass has: runsc as containerd names it, gvisor on GKE. */
const GVISOR_HANDLERS = ['runsc', 'gvisor'];
const names = (id: string) => ({
  pod: `${NAME}${id}`,
  connect: `${NAME}${id}-connect`,
  fresh: `${NAME}${id}-fresh`,
  // The person's sign-in to the CLIs, and the seat: its connection, the CLI it installs, the
  // agents' working folders. Both outlive sleep; deleting the place deletes them.
  home: `${NAME}${id}-home`,
  seat: `${NAME}${id}-seat`,
});

const CLAIMS = { home: '1Gi', seat: '20Gi' } as const;
/** The project and services a pod was made with. */
const SHAPE = 'ai.agentome.shape';
const shapeOf = (shape: Shape) => `${shape.project}:${shape.hash}`;

/**
 * A service beside the agent, in the place's pod: its image as the repository names it, no
 * privilege to gain, its volumes on the place's seat volume, memory and CPU capped. It keeps the
 * image's user and what a database needs to set itself up; it shares the pod's network with the
 * worker, so raw packets, which would let it listen in, are among what is dropped.
 */
function serviceContainer(shape: Shape, service: ServiceSpec) {
  return {
    // A container's name is a DNS label; a compose service's may have an underscore.
    name: `service-${service.name.replaceAll('_', '-')}`.slice(0, 63),
    image: service.image,
    imagePullPolicy: 'IfNotPresent',
    ...(service.command && { args: service.command }),
    env: Object.entries(service.environment).map(([name, value]) => ({ name, value })),
    securityContext: {
      allowPrivilegeEscalation: false,
      capabilities: { drop: SERVICE_CAP_DROP },
    },
    resources: {
      requests: { cpu: '100m', memory: '128Mi' },
      limits: { cpu: '1', memory: '2Gi' },
    },
    volumeMounts: service.volumes.map((volume) => ({
      name: 'seat',
      mountPath: volume.target,
      subPath: `services/${shape.project.replaceAll('-', '').slice(0, 12)}/${volume.name}`,
    })),
  };
}

/**
 * A run's two pods, on the node of its place, whose volumes they mount. The CLI's has the run's
 * folder, its agent's folder for the repository, the CLI read-only and the person's sign-in
 * folders; the rest of the home is its own. The sandbox's runs every command of the agent, without
 * the sign-in and the CLI, and the project's services beside it, at its own address. Two pods and
 * not two containers of one: each has a kernel of its own under gVisor and a network of its own, so
 * a command that breaks out of its container is not beside the subscription. Their label is a
 * place's, so the places' network policy holds them.
 */
export function runPods(
  settings: KubePlaceSettings,
  id: string,
  runId: string,
  run: RunSpec,
  nodeName: string | undefined,
  keys: Record<Role, string>,
) {
  const n = names(id);
  const services = run.shape?.services ?? [];
  const mounts = runMounts(runId, run.folder);
  const onSeat = (mount: { subPath: string; path: string; readOnly: boolean }) => ({
    name: 'seat',
    mountPath: mount.path,
    subPath: mount.subPath,
    readOnly: mount.readOnly,
  });
  const container = (role: Role, volumeMounts: object[]) => ({
    name: role,
    image: settings.image,
    imagePullPolicy: 'IfNotPresent',
    args: ['run-server', runId],
    env: [
      ...runEnv(settings),
      ['AGENTOME_RUN_KEY', keys[role]],
      ['AGENTOME_RUN_PORT', String(RUN_PORTS[role])],
      ['AGENTOME_RUN_ROLE', role],
    ].map(([key, value]) => ({ name: key, value })),
    securityContext: {
      runAsUser: 1000,
      runAsGroup: 1000,
      runAsNonRoot: true,
      allowPrivilegeEscalation: false,
      readOnlyRootFilesystem: true,
      capabilities: { drop: ['ALL'] },
    },
    resources: {
      requests: { cpu: '250m', memory: '512Mi' },
      limits: { cpu: '2', memory: '8Gi' },
    },
    volumeMounts: [
      { name: 'run-home', mountPath: '/home/node' },
      { name: 'tmp', mountPath: '/tmp' },
      ...volumeMounts,
    ],
  });
  const pod = (role: Role, containers: object[], volumes: object[]) => ({
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name: runName(runId, role),
      labels: {
        [LABEL]: id,
        [RUN]: runId,
        [ROLE]: role,
        'app.kubernetes.io/name': 'agentome-place',
      },
    },
    spec: {
      restartPolicy: 'Never',
      ...(nodeName && { nodeName }),
      ...(placeRuntime(settings.runtime) && { runtimeClassName: placeRuntime(settings.runtime) }),
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      terminationGracePeriodSeconds: 5,
      securityContext: { fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
      dnsPolicy: 'None',
      dnsConfig: { nameservers: ['127.0.0.1'] },
      hostAliases: [
        ...(settings.aliases ?? []),
        ...(role === 'sandbox' && services.length > 0
          ? [{ ip: '127.0.0.1', hostnames: services.map((service) => service.name) }]
          : []),
      ],
      containers,
      volumes: [
        { name: 'seat', persistentVolumeClaim: { claimName: n.seat } },
        { name: 'run-home', emptyDir: { sizeLimit: '2Gi' } },
        { name: 'tmp', emptyDir: { sizeLimit: '2Gi' } },
        ...volumes,
      ],
    },
  });
  return {
    cli: pod(
      'cli',
      [
        container('cli', [
          // A Codex run's CLI container: the CLI and the sign-in, its working folders empty.
          ...(run.engine === 'codex'
            ? [
                ...mounts.filter((mount) => mount.subPath === 'cli').map(onSeat),
                ...codexCliFolders(runId, run.folder).map((path, i) => ({
                  name: `codex-folder-${i}`,
                  mountPath: path,
                })),
              ]
            : mounts.map(onSeat)),
          ...Object.values(SIGN_IN).map((path) => ({
            name: 'home',
            mountPath: path,
            subPath: path.slice('/home/node/'.length),
          })),
          // Its mark, read-only: its bash and git pass every command to the sandbox.
          { name: 'cli-mark', mountPath: CLI_MARK, readOnly: true },
        ]),
      ],
      [
        { name: 'home', persistentVolumeClaim: { claimName: n.home } },
        { name: 'cli-mark', emptyDir: { medium: 'Memory', sizeLimit: '1Ki' } },
        ...(run.engine === 'codex'
          ? codexCliFolders(runId, run.folder).map((_, i) => ({
              name: `codex-folder-${i}`,
              emptyDir: { medium: 'Memory', sizeLimit: '1Mi' },
            }))
          : []),
      ],
    ),
    sandbox: pod(
      'sandbox',
      [
        // No CLI, no sign-in, the run's folder only to read.
        container(
          'sandbox',
          mounts
            .filter((mount) => mount.subPath !== 'cli')
            .flatMap((mount) =>
              (mount.subPath === `runs/${runId}` ? sandboxMounts(runId) : [mount]).map(onSeat),
            ),
        ),
        ...(run.shape
          ? services.map((service) => serviceContainer(run.shape as Shape, service))
          : []),
      ],
      [],
    ),
  };
}

type Pod = {
  metadata?: {
    name?: string;
    uid?: string;
    deletionTimestamp?: string;
    annotations?: Record<string, string>;
  };
  spec?: { nodeName?: string };
  status?: {
    phase?: string;
    podIP?: string;
    startTime?: string;
    containerStatuses?: {
      ready?: boolean;
      state?: { waiting?: { reason?: string; message?: string } };
    }[];
  };
};

/**
 * A place's pod: the worker as the person's place, as the place's user, no capability and no way
 * to gain one, a read-only root, memory and CPU capped, no token of the cluster.
 */
export function placePod(
  settings: KubePlaceSettings,
  id: string,
  name: string,
  run: { args: string[]; command?: string[]; restart: 'OnFailure' | 'Never' },
  shape?: Shape,
) {
  const n = names(id);
  const services = shape?.services ?? [];
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name,
      labels: { [LABEL]: id, 'app.kubernetes.io/name': 'agentome-place' },
      ...(shape && { annotations: { [SHAPE]: shapeOf(shape) } }),
    },
    spec: {
      restartPolicy: run.restart,
      ...(placeRuntime(settings.runtime) && { runtimeClassName: placeRuntime(settings.runtime) }),
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      terminationGracePeriodSeconds: 30,
      // The place's user is its container's: a service keeps its image's own, as databases need.
      securityContext: { fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
      // No DNS: the cluster's resolver forwards names outside, and a name can carry data out.
      // The place knows the app and the proxy by the aliases below; the proxy resolves the rest.
      dnsPolicy: 'None',
      dnsConfig: { nameservers: ['127.0.0.1'] },
      // The project's services share the pod's network: their names are this pod's own address.
      hostAliases: [
        ...(settings.aliases ?? []),
        ...(services.length > 0
          ? [{ ip: '127.0.0.1', hostnames: services.map((service) => service.name) }]
          : []),
      ],
      containers: [
        {
          name: 'place',
          image: settings.image,
          imagePullPolicy: 'IfNotPresent',
          ...(run.command && { command: run.command }),
          args: run.args,
          env: placeEnv(settings, id).map(([key, value]) => ({ name: key, value })),
          securityContext: {
            runAsUser: 1000,
            runAsGroup: 1000,
            runAsNonRoot: true,
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ['ALL'] },
          },
          resources: {
            requests: { cpu: '250m', memory: '512Mi' },
            limits: { cpu: '2', memory: '8Gi' },
          },
          volumeMounts: [
            { name: 'home', mountPath: '/home/node' },
            { name: 'seat', mountPath: '/seat' },
            { name: 'tmp', mountPath: '/tmp' },
          ],
        },
        ...(shape ? services.map((service) => serviceContainer(shape, service)) : []),
      ],
      volumes: [
        { name: 'home', persistentVolumeClaim: { claimName: n.home } },
        { name: 'seat', persistentVolumeClaim: { claimName: n.seat } },
        { name: 'tmp', emptyDir: { sizeLimit: '2Gi' } },
      ],
    },
  };
}

export function kubePlaces(settings: KubePlaceSettings): Places {
  // A name must be given, or runc for the nodes' kernel; and a RuntimeClass of that name must
  // run gVisor, not only be called so. Checked once; a failed check is made again.
  let runtimeOk = false;
  const runtimeChecked = async () => {
    const asked = settings.runtime;
    if (asked === undefined) throw new Refusal(409, NO_RUNTIME);
    if (runtimeOk || placeRuntime(asked) === undefined) return;
    const found = await kube(
      'GET',
      `/apis/node.k8s.io/v1/runtimeclasses/${encodeURIComponent(asked)}`,
    );
    if (found.status === 404) {
      throw new Refusal(409, `The cluster has no RuntimeClass ${asked} (AGENTOME_PLACE_RUNTIME).`);
    }
    if (found.status !== 200) throw kubeError(found, `read the RuntimeClass ${asked}`);
    const handler = (found.body as { handler?: string } | undefined)?.handler ?? '';
    if (!GVISOR_HANDLERS.includes(handler)) {
      throw new Refusal(
        409,
        `The RuntimeClass ${asked} runs ${handler || 'no handler'}, not gVisor (runsc). Name gVisor's RuntimeClass in AGENTOME_PLACE_RUNTIME, or runc for the nodes' own kernel.`,
      );
    }
    runtimeOk = true;
  };

  /**
   * Who reaches a run: the namespace lets no pod connect to another but by these. Its place's
   * worker reaches both pods, the CLI's reaches its own sandbox, and the sandbox, where the
   * agent's commands run, reaches neither. Owned by the run's pods, they go with them.
   */
  async function admit(id: string, runId: string, uids: Record<Role, string>) {
    const path = `/apis/networking.k8s.io/v1/namespaces/{namespace}/networkpolicies`;
    const run = (role: Role) => ({ matchLabels: { [RUN]: runId, [ROLE]: role } });
    // The person's place itself, and none of their runs.
    const place = {
      matchLabels: { [LABEL]: id },
      matchExpressions: [{ key: RUN, operator: 'DoesNotExist' }],
    };
    const at = (...pods: object[]) => pods.map((podSelector) => ({ podSelector }));
    const port = (role: Role) => [{ port: RUN_PORTS[role], protocol: 'TCP' }];
    const policies = [
      {
        name: runName(runId),
        owner: 'cli',
        spec: {
          podSelector: run('cli'),
          policyTypes: ['Ingress', 'Egress'],
          ingress: [{ from: at(place), ports: port('cli') }],
          egress: [{ to: at(run('sandbox')), ports: port('sandbox') }],
        },
      },
      {
        name: runName(runId, 'sandbox'),
        owner: 'sandbox',
        spec: {
          podSelector: run('sandbox'),
          policyTypes: ['Ingress'],
          ingress: [{ from: at(place, run('cli')), ports: port('sandbox') }],
        },
      },
      {
        name: `${runName(runId)}-place`,
        owner: 'sandbox',
        spec: {
          podSelector: place,
          policyTypes: ['Egress'],
          egress: [{ to: at(run('sandbox')), ports: port('sandbox') }],
        },
      },
    ] as const;
    for (const { name, owner, spec } of policies) {
      // What an earlier pod of the same run left, its owner gone but not yet collected.
      const old = await kube('DELETE', `${path}/${name}`);
      if (old.status !== 200 && old.status !== 404) {
        throw kubeError(old, 'clear the run’s network policy');
      }
      const made = await kube('POST', path, {
        apiVersion: 'networking.k8s.io/v1',
        kind: 'NetworkPolicy',
        metadata: {
          name,
          labels: { [LABEL]: id, [RUN]: runId },
          ownerReferences: [
            { apiVersion: 'v1', kind: 'Pod', name: runName(runId, owner), uid: uids[owner] },
          ],
        },
        spec,
      });
      if (made.status !== 201) throw kubeError(made, 'let the place reach its run');
    }
  }
  const { kube } = settings;
  const patience = settings.patience ?? { tries: 170, everyMs: 1000 };

  const readPod = async (name: string): Promise<Pod | undefined> => {
    const found = await kube('GET', `/pods/${name}`);
    if (found.status === 404) return undefined;
    if (found.status !== 200) throw kubeError(found, 'read the place');
    return found.body as Pod;
  };

  /** Deletes a pod and waits until it is gone. */
  async function removePod(name: string, graceSeconds: number) {
    const gone = await kube('DELETE', `/pods/${name}?gracePeriodSeconds=${String(graceSeconds)}`);
    if (gone.status !== 200 && gone.status !== 202 && gone.status !== 404) {
      throw kubeError(gone, 'remove the place’s pod');
    }
    for (let tries = 0; tries < patience.tries; tries++) {
      if (!(await readPod(name))) return;
      await wait(patience.everyMs);
    }
    throw new Error(`Kubernetes did not remove ${name} in time`);
  }

  /** The last line a pod wrote: why it failed, in the worker's words. */
  async function lastLine(name: string): Promise<string> {
    const log = await kube('GET', `/pods/${name}/log?tailLines=5`);
    const text = typeof log.body === 'string' ? log.body : '';
    return text.trim().split('\n').at(-1)?.trim() ?? '';
  }

  /** Runs a pod of the place's kind to its end: whether it succeeded, and its last line. */
  async function runOnce(name: string, body: object, what: string) {
    await removePod(name, 0);
    const made = await kube('POST', '/pods', body);
    if (made.status !== 201) throw kubeError(made, what);
    try {
      for (let tries = 0; tries < patience.tries; tries++) {
        const phase = (await readPod(name))?.status?.phase;
        if (phase === 'Succeeded') return { ok: true, said: '' };
        if (phase === 'Failed') return { ok: false, said: await lastLine(name) };
        await wait(patience.everyMs);
      }
      throw new Error(`Kubernetes did not ${what} in time`);
    } finally {
      await removePod(name, 0);
    }
  }

  async function hasClaim(id: string) {
    const found = await kube('GET', `/persistentvolumeclaims/${names(id).home}`);
    if (found.status === 404) return false;
    if (found.status !== 200) throw kubeError(found, 'read the place’s volume');
    return true;
  }

  /** A pod that is or will be running, not one on its way out or ended. */
  const alive = (pod: Pod | undefined) =>
    pod !== undefined &&
    !pod.metadata?.deletionTimestamp &&
    (pod.status?.phase === 'Running' || pod.status?.phase === 'Pending');

  /** Waits until each of a pod's containers runs: its images pulled, its services started. */
  async function ready(name: string, count: number) {
    for (let tries = 0; tries < patience.tries * 3; tries++) {
      const pod = await readPod(name);
      const containers = pod?.status?.containerStatuses ?? [];
      const stuck = containers.find((container) =>
        [
          'ErrImagePull',
          'ImagePullBackOff',
          'InvalidImageName',
          'CreateContainerConfigError',
        ].includes(container.state?.waiting?.reason ?? ''),
      );
      if (stuck) {
        throw new Error(
          `Kubernetes could not start the run: ${stuck.state?.waiting?.reason ?? ''} ${stuck.state?.waiting?.message ?? ''}`.trim(),
        );
      }
      if (pod?.status?.phase === 'Failed') throw new Error('Kubernetes could not start the run');
      if (containers.length === count && containers.every((c) => c.ready)) return;
      await wait(patience.everyMs);
    }
    throw new Error('Kubernetes did not start the run in time');
  }

  /** A place's run pods: none outlives the place awake. */
  async function removeRuns(id: string) {
    const found = await kube(
      'GET',
      `/pods?labelSelector=${encodeURIComponent(`${LABEL}=${id},${RUN}`)}`,
    );
    if (found.status !== 200) throw kubeError(found, 'list the place’s runs');
    for (const pod of (found.body as { items?: Pod[] }).items ?? []) {
      if (pod.metadata?.name) await removePod(pod.metadata.name, 0);
    }
  }

  async function wake(id: string) {
    await runtimeChecked();
    const n = names(id);
    const pod = await readPod(n.pod);
    if (alive(pod)) return;
    if (!(await hasClaim(id))) throw new Refusal(404, 'This person has no place');
    // An ended pod, or one on its way out, makes way for the new one.
    if (pod) await removePod(n.pod, 30);
    const made = await kube(
      'POST',
      '/pods',
      placePod(settings, id, n.pod, { args: ['run'], restart: 'OnFailure' }),
    );
    if (made.status !== 201 && made.status !== 409) throw kubeError(made, 'wake the place');
  }

  return {
    async status(id) {
      const pod = await readPod(names(id).pod);
      if (alive(pod)) {
        const startedAt = pod?.status?.startTime;
        return { state: 'awake', ...(startedAt && { startedAt }) };
      }
      return { state: (await hasClaim(id)) ? 'asleep' : 'none' };
    },

    async create(id, code) {
      await runtimeChecked();
      const n = names(id);
      for (const [claim, size] of [
        [n.home, CLAIMS.home],
        [n.seat, CLAIMS.seat],
      ] as const) {
        const made = await kube('POST', '/persistentvolumeclaims', {
          apiVersion: 'v1',
          kind: 'PersistentVolumeClaim',
          metadata: { name: claim, labels: { [LABEL]: id } },
          spec: { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: size } } },
        });
        // 409: a claim a failed create left behind.
        if (made.status !== 201 && made.status !== 409) {
          throw kubeError(made, 'make the place’s volume');
        }
      }
      // The one-time code pairs the seat, and the connection stays on the seat volume.
      const paired = await runOnce(
        n.connect,
        placePod(settings, id, n.connect, {
          args: ['connect', code, '--server', settings.serverUrl],
          restart: 'Never',
        }),
        'pair the place',
      );
      if (!paired.ok) {
        // The claims hold nothing yet, and a place with claims counts as made.
        for (const claim of [n.home, n.seat])
          await kube('DELETE', `/persistentvolumeclaims/${claim}`);
        const said = paired.said ? `: ${paired.said}` : '';
        throw new Refusal(502, `The place could not connect to the server${said}`);
      }
      await wake(id);
    },

    wake,

    async sleep(id) {
      // The worker is told to stop and given time to: a run in progress is finished as cancelled.
      if (!(await hasClaim(id))) throw new Refusal(404, 'This person has no place');
      await removePod(names(id).pod, 30);
      // After the worker had its time to finish its run: whatever the run left goes.
      await removeRuns(id);
    },

    async remove(id) {
      const n = names(id);
      for (const pod of [n.pod, n.connect, n.fresh]) await removePod(pod, 0);
      await removeRuns(id);
      for (const claim of [n.home, n.seat]) {
        const gone = await kube('DELETE', `/persistentvolumeclaims/${claim}`);
        if (gone.status !== 200 && gone.status !== 202 && gone.status !== 404) {
          throw kubeError(gone, 'remove the place’s volume');
        }
      }
    },

    // In the place itself while it is awake: a volume of one node may not be mounted by a second
    // pod elsewhere. Asleep, in a pod of the place's kind that ends with it.
    async removeFolders(id, agent) {
      const n = names(id);
      const target = `/seat/folders/${agent}`;
      if (alive(await readPod(n.pod))) {
        const removing = await settings.exec(n.pod, ['rm', '-rf', target], { tty: false });
        removing.stream.resume();
        if (!(await removing.ended)) throw new Error('The place could not empty the folders');
        return;
      }
      const emptied = await runOnce(
        n.fresh,
        placePod(settings, id, n.fresh, {
          command: ['rm'],
          args: ['-rf', target],
          restart: 'Never',
        }),
        'empty the folders',
      );
      if (!emptied.ok) throw new Error(`The place could not empty the folders: ${emptied.said}`);
    },

    // The services run in each run's pod, beside the agent: nothing to make now.
    async services(id) {
      if (!(await hasClaim(id))) throw new Refusal(404, 'This person has no place');
    },

    async startRun(id, runId, run) {
      await runtimeChecked();
      const keeper = await readPod(names(id).pod);
      if (!alive(keeper)) throw new Refusal(409, 'The place is not awake');
      const roles = ['cli', 'sandbox'] as const;
      await Promise.all(roles.map((role) => removePod(runName(runId, role), 0)));
      const keys = { cli: newRunKey(), sandbox: newRunKey() };
      const pods = runPods(settings, id, runId, run, keeper?.spec?.nodeName, keys);
      const make = async (role: Role) => {
        const made = await kube('POST', '/pods', pods[role]);
        if (made.status !== 201) throw kubeError(made, 'make the run’s pod');
        const uid = (made.body as Pod | undefined)?.metadata?.uid;
        if (!uid) throw new Error('Kubernetes made the run’s pod without its id');
        return uid;
      };
      const hostOf = async (role: Role) => {
        const name = runName(runId, role);
        await ready(name, pods[role].spec.containers.length);
        const host = (await readPod(name))?.status?.podIP;
        if (!host) throw new Error('The run’s pod has no address');
        return { host, port: RUN_PORTS[role], key: keys[role] };
      };
      try {
        await admit(id, runId, { cli: await make('cli'), sandbox: await make('sandbox') });
        const [cli, sandbox] = await Promise.all([hostOf('cli'), hostOf('sandbox')]);
        return { cli, sandbox };
      } catch (error) {
        // Neither is left without the other, holding the sign-in for a run that never began.
        await Promise.allSettled(roles.map((role) => removePod(runName(runId, role), 0)));
        throw error;
      }
    },

    async endRun(_id, runId) {
      await Promise.all([removePod(runName(runId), 0), removePod(runName(runId, 'sandbox'), 0)]);
    },

    async shell(id) {
      const n = names(id);
      // A woken pod takes a moment to run its container.
      for (let tries = 0; tries < patience.tries; tries++) {
        if ((await readPod(n.pod))?.status?.phase === 'Running') break;
        await wait(patience.everyMs);
      }
      const opened = await settings.exec(n.pod, shellFor(settings, id), { tty: true });
      return {
        stream: opened.stream,
        resize: async (cols, rows) => opened.resize(cols, rows),
      };
    },
  };
}
