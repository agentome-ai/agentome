import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askOptions, type Deps, envValue, install, withEnv } from './install.js';
import { backup, serverDir, update } from './server.js';
import type { Exec } from './system.js';

// `agentome install` and the admin's commands against a Docker and a GitHub of the test's own.

const EXAMPLE =
  'AGENTOME_VERSION=\nAGENTOME_HTTP_PORT=\nAGENTOME_POSTGRES_PASSWORD=\nCOMPOSE_PROFILES=\n';
const FILES: Record<string, string> = {
  '.env.example': EXAMPLE,
  'compose.yaml': 'name: agentome\n',
  'deploy/Caddyfile': '# caddy\n',
};
const DIGEST = `sha256:${'a'.repeat(64)}`;
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'agentome-cli-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function fakes(
  options: {
    volume?: boolean;
    failUp?: boolean;
    failBackup?: boolean;
    emptyBackup?: boolean;
    engine?: string;
    forged?: 'files' | 'image';
    tampered?: string;
    seat?: boolean;
    database?: boolean;
  } = {},
) {
  const ran: string[] = [];
  const read: string[] = [];
  const fetched: string[] = [];
  const exec: Exec = async (command, args, opts) => {
    const line = [command, ...args].join(' ');
    ran.push(line);
    if (line.startsWith('docker version')) return { code: 0, stdout: options.engine ?? '29.1.0\n' };
    if (line.startsWith('docker create')) return { code: 0, stdout: 'checker\n' };
    if (line === 'docker start -a checker')
      return { code: options.forged === 'files' ? 1 : 0, stdout: '' };
    if (line === 'docker compose config --images')
      return { code: 0, stdout: `postgres:16@${DIGEST}\ndocker.io/agentome/agentome:0.3.0\n` };
    if (line.startsWith('docker image inspect'))
      return { code: 0, stdout: `["agentome/agentome@${DIGEST}"]\n` };
    if (line.startsWith('docker run --rm'))
      return { code: options.forged === 'image' ? 1 : 0, stdout: '' };
    if (line.startsWith('docker ps -aq')) return { code: 0, stdout: options.seat ? 'seat\n' : '' };
    if (line === 'docker compose ps -q postgres')
      return { code: 0, stdout: options.database ? 'db\n' : '' };
    if (line.includes('postgres psql')) read.push(opts?.input ?? '');
    if (line === 'docker volume inspect agentome_agentome-postgres')
      return { code: options.volume ? 0 : 1, stdout: '' };
    if (line.endsWith('up -d --wait --wait-timeout 180') && options.failUp)
      return { code: 1, stdout: '' };
    if (line.endsWith('printenv AGENTOME_PUBLIC_URL'))
      return { code: 0, stdout: 'http://localhost:3300\n' };
    if (line.endsWith('agentome setup-code')) return { code: 0, stdout: 'K7QX-M2PH-ABCD\n' };
    if (line.endsWith('agentome backup')) {
      if (options.emptyBackup !== true) opts?.stdout?.write('the archive');
      return { code: options.failBackup === true ? 1 : 0, stdout: '' };
    }
    return { code: 0, stdout: '' };
  };
  const fetchImpl = (async (url: string) => {
    fetched.push(url);
    const file = url.split('/v0.2.0/')[1] ?? url.split('/v0.3.0/')[1] ?? '';
    if (file === 'SHA256SUMS') {
      const sums = Object.entries(FILES).map(
        ([name, body]) => `${createHash('sha256').update(body).digest('hex')}  ${name}\n`,
      );
      return new Response(sums.join(''));
    }
    return new Response(file === options.tampered ? 'evil' : (FILES[file] ?? '{}'));
  }) as typeof fetch;
  const said: string[] = [];
  const deps: Deps = {
    exec,
    fetch: fetchImpl,
    ask: { text: async (_q, fallback) => fallback, yes: async (_q, fallback) => fallback },
    say: (line) => said.push(line),
    configDir: join(root, 'config'),
  };
  return { deps, ran, fetched, said, read };
}

const base = 'https://raw.githubusercontent.com/agentome-ai/agentome/v0.2.0';

describe('agentome install', () => {
  it('sets up the release it belongs to, with places and a password of its own, and says how to begin', async () => {
    const { deps, ran, fetched, said } = fakes();
    const dir = join(root, 'agentome');
    await install({ dir, version: '0.2.0', base, places: true, port: 3300 }, deps);
    expect(fetched).toEqual([
      'https://github.com/agentome-ai/agentome/releases/download/v0.2.0/compose.yaml',
      `${base}/.env.example`,
      `${base}/deploy/Caddyfile`,
      'https://github.com/agentome-ai/agentome/releases/download/v0.2.0/SHA256SUMS',
      'https://github.com/agentome-ai/agentome/releases/download/v0.2.0/SHA256SUMS.sigstore.json',
    ]);
    const env = readFileSync(join(dir, '.env'), 'utf8');
    expect(envValue(env, 'AGENTOME_VERSION')).toBe('0.2.0');
    expect(envValue(env, 'AGENTOME_HTTP_PORT')).toBe('127.0.0.1:3300');
    expect(envValue(env, 'AGENTOME_PUBLIC_URL')).toBe('http://localhost:3300');
    expect(envValue(env, 'AGENTOME_PLACE_LAUNCHER_URL')).toBe('http://place-launcher:8080');
    expect(envValue(env, 'COMPOSE_PROFILES')).toBe('places');
    expect(envValue(env, 'AGENTOME_POSTGRES_PASSWORD')).toMatch(/^[0-9a-f]{48}$/);
    expect(statSync(join(dir, '.env')).mode & 0o777).toBe(0o600);
    expect(ran).toEqual(
      expect.arrayContaining([
        'docker compose pull',
        'docker compose up -d --wait --wait-timeout 180',
        'docker compose exec -T app agentome setup-code',
      ]),
    );
    expect(said.join('\n')).toContain('Open http://localhost:3300/setup');
    expect(said.join('\n')).toContain('K7QX-M2PH-ABCD');
    // Remembered, so that `agentome status` finds it from anywhere.
    expect(serverDir(undefined, join(root, 'config'))).toBe(dir);
  });

  it('serves a domain over HTTPS through the proxy, and keeps the password of a database that exists', async () => {
    const { deps } = fakes({ volume: true });
    const dir = join(root, 'agentome');
    await install({ dir, version: '0.2.0', base, domain: 'agentome.corp.example' }, deps);
    const env = readFileSync(join(dir, '.env'), 'utf8');
    expect(envValue(env, 'AGENTOME_PROXY_HOST')).toBe('agentome.corp.example');
    expect(envValue(env, 'AGENTOME_PUBLIC_URL')).toBe('https://agentome.corp.example');
    expect(envValue(env, 'COMPOSE_PROFILES')).toBe('proxy');
    expect(envValue(env, 'AGENTOME_POSTGRES_PASSWORD')).toBeUndefined();
  });

  it('keeps .env and the Caddyfile when run again, and says why it stopped when the server is not healthy', async () => {
    const { deps } = fakes({ failUp: true });
    const dir = join(root, 'agentome');
    await expect(install({ dir, version: '0.2.0', base }, deps)).rejects.toThrow(/not healthy/);
    writeFileSync(
      join(dir, '.env'),
      withEnv(readFileSync(join(dir, '.env'), 'utf8'), 'AGENTOME_LOG_LEVEL', 'debug'),
    );
    writeFileSync(join(dir, 'deploy', 'Caddyfile'), '# mine\n');
    const again = fakes();
    await install({ dir, version: '0.2.0', base }, again.deps);
    expect(envValue(readFileSync(join(dir, '.env'), 'utf8'), 'AGENTOME_LOG_LEVEL')).toBe('debug');
    expect(readFileSync(join(dir, 'deploy', 'Caddyfile'), 'utf8')).toBe('# mine\n');
    expect(again.fetched).not.toContain(`${base}/deploy/Caddyfile`);
  });

  it('starts nothing that the release did not sign, nor on a Docker too old to close a network', async () => {
    const dir = join(root, 'agentome');
    const options = { dir, version: '0.2.0', base };
    for (const [fake, words] of [
      [{ forged: 'files' }, /cannot verify the signature/],
      [{ tampered: 'compose.yaml' }, /not the one release 0\.2\.0 signed/],
      [{ forged: 'image' }, /does not have the signature/],
      [{ engine: '27.5.1' }, /too old/],
    ] as const) {
      const { deps, ran } = fakes(fake);
      await expect(install(options, deps)).rejects.toThrow(words);
      expect(ran.some((line) => line.includes('up -d'))).toBe(false);
      expect(existsSync(join(dir, 'compose.yaml'))).toBe(false);
      expect(existsSync(join(dir, '.env'))).toBe(false);
    }
    const { deps, ran, said } = fakes({ forged: 'files' });
    await install({ ...options, verify: false }, deps);
    expect(ran.some((line) => line.includes('cosign'))).toBe(false);
    expect(said).toContain('The signatures were not checked, as you chose.');
  });

  it('refuses an address that is not a domain', async () => {
    const { deps } = fakes();
    await expect(
      askOptions({ dir: './agentome', version: '0.2.0', base }, { domain: 'http://x y' }, deps),
    ).rejects.toThrow(/not a domain name/);
  });
});

describe("the server's admin", () => {
  it('backs up into backups/, the archive theirs alone, and updates after a backup', async () => {
    const { deps, ran } = fakes();
    const dir = join(root, 'agentome');
    await install({ dir, version: '0.2.0', base }, deps);
    const archive = await backup(dir, undefined, deps);
    expect(readFileSync(archive, 'utf8')).toBe('the archive');
    expect(statSync(archive).mode & 0o777).toBe(0o600);

    ran.length = 0;
    await update(dir, { version: '0.3.0', base: base.replace('v0.2.0', 'v0.3.0') }, deps);
    expect(envValue(readFileSync(join(dir, '.env'), 'utf8'), 'AGENTOME_VERSION')).toBe('0.3.0');
    const order = [
      'docker compose exec -T app agentome backup',
      'docker compose pull',
      'docker compose up -d --wait --wait-timeout 300',
    ];
    expect(ran.filter((line) => order.includes(line))).toEqual(order);
  });

  it('keeps an old server going: its open port, its seat, and a password in place of the default', async () => {
    const dir = join(root, 'agentome');
    const old = { version: '0.2.0', base };
    const next = { version: '0.3.0', base: base.replace('v0.2.0', 'v0.3.0') };
    await install({ dir, ...old }, fakes().deps);
    const file = join(dir, '.env');
    const before = 'AGENTOME_VERSION=0.2.0\nAGENTOME_PUBLIC_URL=http://agents.corp:3000\n';
    writeFileSync(file, before);
    const forged = fakes({ forged: 'image', database: true });
    await expect(update(dir, next, forged.deps)).rejects.toThrow(/does not have the signature/);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(forged.read).toEqual([]);
    const { deps, ran, read } = fakes({ seat: true, database: true });
    await update(dir, next, deps);
    const env = readFileSync(file, 'utf8');
    expect(envValue(env, 'AGENTOME_HTTP_PORT')).toBe('0.0.0.0:3000');
    expect(envValue(env, 'AGENTOME_SEAT_RUNTIME')).toBe('runc');
    const password = envValue(env, 'AGENTOME_POSTGRES_PASSWORD') ?? '';
    expect(password).toMatch(/^[0-9a-f]{48}$/);
    expect(read).toEqual([`ALTER USER agentome PASSWORD '${password}';\n`]);
    expect(ran.join()).not.toContain(password);
  });

  it('keeps the backup there was when one fails, and updates nothing', async () => {
    const good = fakes();
    const dir = join(root, 'agentome');
    await install({ dir, version: '0.2.0', base }, good.deps);
    const archive = await backup(dir, join(dir, 'backups', 'mine.tar.gz'), good.deps);
    for (const options of [{ failBackup: true }, { emptyBackup: true }]) {
      const { deps, ran } = fakes(options);
      await expect(backup(dir, archive, deps)).rejects.toThrow(/was not written/);
      await expect(update(dir, { version: '0.3.0', base }, deps)).rejects.toThrow(/backup failed/);
      expect(ran).not.toContain('docker compose pull');
    }
    await expect(backup(dir, join(dir, 'backups'), good.deps)).rejects.toThrow(/not a plain file/);
    expect(readFileSync(archive, 'utf8')).toBe('the archive');
    expect(readdirSync(join(dir, 'backups'))).toEqual(['mine.tar.gz']);
    expect(envValue(readFileSync(join(dir, '.env'), 'utf8'), 'AGENTOME_VERSION')).toBe('0.2.0');
  });

  it("keeps the last ten backups of updates and all of the admin's own, and says how to go back", async () => {
    const { deps, said } = fakes();
    const dir = join(root, 'agentome');
    await install({ dir, version: '0.2.0', base }, deps);
    const folder = join(dir, 'backups');
    await backup(dir, undefined, deps);
    for (let day = 10; day < 22; day++) {
      writeFileSync(join(folder, `before-update-2026-01-${day}-12-00-00.tar.gz`), '');
    }
    await update(dir, { version: '0.3.0', base: base.replace('v0.2.0', 'v0.3.0') }, deps);
    const left = readdirSync(folder);
    expect(left.filter((name) => name.startsWith('before-update-'))).toHaveLength(10);
    expect(left.filter((name) => name.startsWith('agentome-'))).toHaveLength(1);
    expect(said).toContain('To go back: agentome update 0.2.0');
  });

  it('finds no server where there is none', () => {
    expect(() => serverDir(root, join(root, 'config'))).toThrow(/has no compose.yaml of Agentome/);
  });
});
