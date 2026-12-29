import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Deps } from './install.js';
import { Refusal } from './system.js';

// What deploy/install.sh checks, checked the same way: the files of a release are the ones its
// workflow signed, and so are Agentome's images. cosign does it, in a container named by its
// digest, so that no registry chooses what does the checking.

export const COSIGN =
  'gcr.io/projectsigstore/cosign@sha256:b29487e48205d875c324c79583e2806d9d269c0fa299e0861bbec023d8430c8b';
const RELEASES = 'https://github.com/agentome-ai/agentome/releases/download';
const PROXIES = ['-e', 'HTTPS_PROXY', '-e', 'HTTP_PROXY', '-e', 'NO_PROXY'];
/** Of this very release: a signature of another one is a rollback nobody asked for. */
const signer = (version: string) => [
  '--certificate-identity',
  `https://github.com/agentome-ai/agentome/.github/workflows/release.yml@refs/tags/v${version}`,
  '--certificate-oidc-issuer',
  'https://token.actions.githubusercontent.com',
];
const BY_HAND = 'If you checked the release yourself, add --no-verify.';

async function get(deps: Deps, url: string): Promise<Buffer> {
  const answer = await deps.fetch(url).catch(() => undefined);
  if (!answer?.ok) throw new Refusal(`cannot download ${url}`);
  return Buffer.from(await answer.arrayBuffer());
}

export interface Release {
  version: string;
  /** Where the files are read from. */
  base: string;
  /** Where SHA256SUMS and its signature are: the release's page, unless a mirror has them all. */
  sums?: string;
  /** Checked unless the admin says that they did it themselves. */
  verify?: boolean;
}

/** The files of a release, in memory until every one is the one the release signed. */
export async function releaseFiles(release: Release, names: string[], deps: Deps) {
  const files = new Map<string, Buffer>();
  const from = release.sums ?? `${RELEASES}/v${release.version}`;
  for (const name of names) {
    // The release's own compose.yaml, not the tag's: it names the seat's image by its digest.
    const own = name === 'compose.yaml' && release.verify !== false;
    files.set(name, await get(deps, `${own ? from : release.base}/${name}`));
  }
  if (release.verify === false) return files;
  const sums = await get(deps, `${from}/SHA256SUMS`);
  const bundle = await get(deps, `${from}/SHA256SUMS.sigstore.json`);
  await signedSums(release.version, sums, bundle, deps);
  const named = new Map(
    sums
      .toString('utf8')
      .split('\n')
      .map((line) => line.split(/\s+/))
      .map(([sum, name]) => [name ?? '', sum ?? '']),
  );
  for (const [name, body] of files) {
    if (named.get(name) === createHash('sha256').update(body).digest('hex')) continue;
    // Releases up to 0.5.1 sign compose.yaml alone. An example is never run, so an update goes on
    // without it; an install writes .env from it, and stops.
    if (name === '.env.example' && !named.has(name) && !names.includes('deploy/Caddyfile')) {
      files.delete(name);
      continue;
    }
    if (!named.has(name)) {
      throw new Refusal(
        `release ${release.version} did not sign ${name}, so nothing was changed. ${BY_HAND}`,
      );
    }
    throw new Refusal(
      `${name} is not the one release ${release.version} signed, so nothing was changed. ${BY_HAND}`,
    );
  }
  return files;
}

async function signedSums(version: string, sums: Buffer, bundle: Buffer, deps: Deps) {
  const dir = mkdtempSync(join(tmpdir(), 'agentome-release-'));
  let checker = '';
  try {
    // Copied in rather than mounted: a mount needs the folder where Docker runs.
    const made = await deps.exec(
      'docker',
      [
        'create',
        ...PROXIES,
        COSIGN,
        'verify-blob',
        '/tmp/SHA256SUMS',
        '--bundle',
        '/tmp/SHA256SUMS.sigstore.json',
        ...signer(version),
      ],
      { capture: true },
    );
    checker = made.stdout.trim();
    let passed = made.code === 0;
    for (const [name, body] of [
      ['SHA256SUMS', sums],
      ['SHA256SUMS.sigstore.json', bundle],
    ] as const) {
      const file = join(dir, name);
      writeFileSync(file, body);
      // Another user reads it in the container, whatever this one's umask.
      chmodSync(file, 0o644);
      passed &&= (await deps.exec('docker', ['cp', file, `${checker}:/tmp/${name}`])).code === 0;
    }
    passed &&= (await deps.exec('docker', ['start', '-a', checker])).code === 0;
    if (!passed) {
      throw new Refusal(
        `cannot verify the signature of release ${version}, so nothing was changed. The words above say why: a signature that does not match, or a machine that does not reach gcr.io and tuf-repo-cdn.sigstore.dev. ${BY_HAND}`,
      );
    }
  } finally {
    if (checker) await deps.exec('docker', ['rm', '-f', checker], { capture: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Agentome's images as they were pulled into this folder's installation, each against the
 * release's signature. PostgreSQL and Caddy are named by their digests in compose.yaml, which is
 * signed; an image under another name is the admin's own.
 */
export async function checkImages(dir: string, version: string, deps: Deps) {
  const named = await deps.exec('docker', ['compose', 'config', '--images'], {
    cwd: dir,
    capture: true,
  });
  if (named.code !== 0) throw new Refusal('cannot read the images compose.yaml names');
  for (const image of new Set(named.stdout.split('\n').map((line) => line.trim()))) {
    if (image === '') continue;
    const name = /^docker\.io\/(agentome\/agentome(?:-seat)?)[:@]/.exec(image)?.[1];
    if (name === undefined) {
      if (!image.includes('@sha256:')) {
        deps.say(`Not checked: ${image}, which is not this release's own name.`);
      }
      continue;
    }
    const kept = await deps.exec(
      'docker',
      ['image', 'inspect', '--format', '{{json .RepoDigests}}', image],
      { capture: true },
    );
    const digest = new RegExp(`"(?:docker\\.io/)?${name}@(sha256:[0-9a-f]{64})"`).exec(
      kept.stdout,
    )?.[1];
    const checked =
      digest !== undefined &&
      (
        await deps.exec(
          'docker',
          [
            'run',
            '--rm',
            ...PROXIES,
            COSIGN,
            'verify',
            `docker.io/${name}@${digest}`,
            ...signer(version),
          ],
          { capture: true },
        )
      ).code === 0;
    if (!checked) {
      await deps.exec('docker', ['image', 'rm', image], { capture: true });
      throw new Refusal(
        `${image} does not have the signature of release ${version}, so it was not started and the folder is as it was. ${BY_HAND}`,
      );
    }
  }
}
