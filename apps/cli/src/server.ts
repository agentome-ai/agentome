import { randomBytes } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { finished } from 'node:stream/promises';
import {
  checkDocker,
  type Deps,
  envValue,
  filesOf,
  pullImages,
  rememberServer,
  settlePort,
  withEnv,
} from './install.js';
import { Refusal } from './system.js';
import { type Release, releaseFiles } from './verify.js';

// The server's admin's commands, run from anywhere: the folder `agentome install` used, or the one
// given, or this one when it holds Agentome's compose.yaml.

/** The folder of this machine's server. */
export function serverDir(
  given: string | undefined,
  configDir = join(homedir(), '.config', 'agentome'),
) {
  const isServer = (dir: string) =>
    existsSync(join(dir, 'compose.yaml')) &&
    /^name: agentome$/m.test(readFileSync(join(dir, 'compose.yaml'), 'utf8'));
  if (given) {
    const dir = resolve(given);
    if (!isServer(dir)) throw new Refusal(`${dir} has no compose.yaml of Agentome`);
    return dir;
  }
  if (isServer(process.cwd())) return process.cwd();
  const remembered = join(configDir, 'server.json');
  if (existsSync(remembered)) {
    const { dir } = JSON.parse(readFileSync(remembered, 'utf8')) as { dir?: string };
    if (dir && isServer(dir)) return dir;
  }
  throw new Refusal(
    'No Agentome server here: agentome install sets one up, or give its folder with --dir',
  );
}

const compose = (deps: Deps, dir: string, args: string[], capture = false) =>
  deps.exec('docker', ['compose', ...args], { cwd: dir, capture });

export async function status(dir: string, deps: Deps) {
  const env = readFileSync(join(dir, '.env'), 'utf8');
  deps.say(
    `Agentome ${envValue(env, 'AGENTOME_VERSION') ?? '(the version compose.yaml names)'} in ${dir}`,
  );
  await compose(deps, dir, ['ps', '--format', 'table {{.Service}}\t{{.Status}}']);
  const url = (
    await compose(deps, dir, ['exec', '-T', 'app', 'printenv', 'AGENTOME_PUBLIC_URL'], true)
  ).stdout.trim();
  if (url) deps.say(`Open ${url}`);
}

const stamp = () => new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);

/** A backup of the database, into the server's backups/ unless named; the key stays out. */
export async function backup(dir: string, file: string | undefined, deps: Deps) {
  const target = resolve(file ?? join(dir, 'backups', `agentome-${stamp()}.tar.gz`));
  // What it is renamed over at the end must be a file: never a device or a link such as /dev/stdout.
  if (lstatSync(target, { throwIfNoEntry: false })?.isFile() === false)
    throw new Refusal(`${target} is not a plain file`);
  mkdirSync(resolve(target, '..'), { recursive: true, mode: 0o700 });
  // Under another name until it is whole: a backup that fails leaves the file there was. It holds
  // the company's data, so it is the admin's alone.
  const part = `${target}.${process.pid}.part`;
  const out = createWriteStream(part, { mode: 0o600 });
  // A full disk, say: told with the rest below.
  const written = finished(out).then(
    () => undefined,
    (error: Error) => error,
  );
  const done = await deps.exec('docker', ['compose', 'exec', '-T', 'app', 'agentome', 'backup'], {
    cwd: dir,
    stdout: out,
  });
  out.end();
  const failed = await written;
  if (done.code !== 0 || failed || out.bytesWritten === 0) {
    rmSync(part, { force: true });
    throw new Refusal(
      `The backup failed: ${failed?.message ?? 'see the words above'}. ${target} was not written.`,
    );
  }
  renameSync(part, target);
  deps.say(`Backed up to ${target}`);
  return target;
}

/** The last ten backups made before an update stay; what the admin made themselves is theirs. */
function pruneBackups(dir: string, kept: string) {
  const folder = join(dir, 'backups');
  const made = readdirSync(folder).filter((name) => /^before-update-.*\.tar\.gz$/.test(name));
  for (const name of made.sort().slice(0, -10)) {
    if (join(folder, name) !== kept) rmSync(join(folder, name));
  }
}

/** A server seat that ran on this machine's kernel goes on: its guard no longer does so unasked. */
async function settleSeat(env: string, deps: Deps) {
  if (envValue(env, 'AGENTOME_SEAT_RUNTIME') !== undefined) return env;
  const profiles = (envValue(env, 'COMPOSE_PROFILES') ?? '').split(',');
  const project =
    process.env.COMPOSE_PROJECT_NAME ?? envValue(env, 'COMPOSE_PROJECT_NAME') ?? 'agentome';
  const label = 'label=com.docker.compose';
  const seat = await deps.exec(
    'docker',
    ['ps', '-aq', '--filter', `${label}.project=${project}`, '--filter', `${label}.service=seat`],
    { capture: true },
  );
  if (!profiles.includes('server-seat') && seat.stdout.trim() === '') return env;
  const runtimes = await deps.exec('docker', ['info', '--format', '{{json .Runtimes}}'], {
    capture: true,
  });
  if (runtimes.stdout.includes('runsc')) return env;
  deps.say(
    "The server seat runs agents on this machine's kernel, as before: AGENTOME_SEAT_RUNTIME=runc in .env. With gVisor each run has a kernel of its own: install it, then remove that line.",
  );
  return withEnv(env, 'AGENTOME_SEAT_RUNTIME', 'runc');
}

/**
 * A database made with the default password gets one of its own, over the socket inside its own
 * container, which asks for none. .env is ready before the change and moves into place after it.
 */
async function ownPassword(dir: string, deps: Deps) {
  const file = join(dir, '.env');
  const env = readFileSync(file, 'utf8');
  if (envValue(env, 'AGENTOME_POSTGRES_PASSWORD') !== undefined) return;
  if ((await compose(deps, dir, ['ps', '-q', 'postgres'], true)).stdout.trim() === '') return;
  const password = randomBytes(24).toString('hex');
  writeFileSync(`${file}.new`, withEnv(env, 'AGENTOME_POSTGRES_PASSWORD', password), {
    mode: 0o600,
  });
  // On its input, not on the command line, which every user of the machine reads.
  const psql = ['psql', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'agentome', '-d', 'agentome'];
  const changed = await deps.exec('docker', ['compose', 'exec', '-T', 'postgres', ...psql], {
    cwd: dir,
    capture: true,
    input: `ALTER USER agentome PASSWORD '${password}';\n`,
  });
  if (changed.code !== 0) {
    rmSync(`${file}.new`, { force: true });
    deps.say(
      'The database keeps its default password: it could not be changed now. The next update tries again.',
    );
    return;
  }
  renameSync(`${file}.new`, file);
  deps.say('The database had the default password: it has one of its own now, in .env.');
}

/** A backup first, then the files and images of the release, started again. */
export async function update(dir: string, options: Release, deps: Deps) {
  await checkDocker(deps);
  const env = readFileSync(join(dir, '.env'), 'utf8');
  const running = envValue(env, 'AGENTOME_VERSION');
  const back =
    running && running !== options.version ? `To go back: agentome update ${running}` : undefined;
  deps.say(
    `Updating Agentome ${running ?? ''} in ${dir} to ${options.version}. A backup first.`.replace(
      '  ',
      ' ',
    ),
  );
  const archive = await backup(dir, join(dir, 'backups', `before-update-${stamp()}.tar.gz`), deps);
  const before = filesOf(dir);
  for (const [file, body] of await releaseFiles(options, ['compose.yaml', '.env.example'], deps)) {
    writeFileSync(join(dir, file), body);
  }
  let settled = withEnv(env, 'AGENTOME_VERSION', options.version);
  settled = settlePort(settled, undefined, deps.say);
  settled = await settleSeat(settled, deps);
  writeFileSync(join(dir, '.env'), settled, { mode: 0o600 });
  await pullImages(dir, options, before, deps);
  await ownPassword(dir, deps);
  if ((await compose(deps, dir, ['up', '-d', '--wait', '--wait-timeout', '300'])).code !== 0) {
    throw new Refusal(
      `not healthy after five minutes: agentome logs app says why. The backup is ${archive}${back ? `. ${back}` : ''}`,
    );
  }
  rememberServer(dir, deps.configDir);
  pruneBackups(dir, archive);
  deps.say(`Agentome ${options.version} is running.`);
  deps.say(`The database as it was before is in ${archive}`);
  if (back) deps.say(back);
}

export async function logs(dir: string, service: string | undefined, deps: Deps) {
  await compose(deps, dir, ['logs', '-f', '--tail', '200', ...(service ? [service] : [])]);
}
