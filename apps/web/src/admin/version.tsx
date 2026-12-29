import { useEffect, useState } from 'react';
import { t } from '../i18n';
import { api } from '../api';

// The installation's version, and a newer release when there is one. The admin's browser asks
// GitHub when the admin presses the button, or by itself once a day where the server's settings
// say so: the question carries the installation's address. The server asks nobody.

/** Where releases are published, and the page that says how to update. */
export const RELEASES = 'https://api.github.com/repos/agentome-ai/agentome/releases/latest';
export const HOW_TO_UPDATE =
  'https://github.com/agentome-ai/agentome/blob/main/deploy/OPERATIONS.md#updating';
const KEY = 'agentome-latest-release';
const DAY_MS = 86_400_000;

export type Build = {
  version: string | null;
  commit: string | null;
  updateCheck: 'asked' | 'daily' | 'off';
};
export type Release = { version: string; url: string };

/** "v0.2.0" or "0.2.0" as numbers to compare; anything else is no release. */
function parts(version: string): number[] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return match ? match.slice(1).map(Number) : undefined;
}

/** True when `latest` is a later release than `running`. */
export function isNewer(latest: string, running: string): boolean {
  const [a, b] = [parts(latest), parts(running)];
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

/** How the build reads in Admin: "Agentome 0.2.0, build 572776f", or a development build. */
export function buildLabel(build: Pick<Build, 'version' | 'commit'>): string {
  const commit = build.commit ? build.commit.slice(0, 7) : undefined;
  if (!build.version) {
    return commit ? t('admin.devBuildOf', { commit }) : t('admin.devBuild');
  }
  return commit
    ? t('admin.buildOf', { version: build.version, commit })
    : `Agentome ${build.version}`;
}

function remembered(): { at: number; release: Release | null } | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (value && typeof value === 'object' && 'at' in value && 'release' in value) {
      return value as { at: number; release: Release | null };
    }
  } catch {
    // Storage off or a value of another shape: ask again.
  }
  return undefined;
}

function remember(release: Release | null) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), release }));
  } catch {
    // Storage off: the next visit asks again.
  }
}

/** What GitHub said within the last day; undefined when nobody asked. */
function knownRelease(): Release | null | undefined {
  const known = remembered();
  return known && Date.now() - known.at < DAY_MS ? known.release : undefined;
}

/** The latest release GitHub names, or null when it names none or cannot be reached. */
async function latestRelease(): Promise<Release | null> {
  try {
    const response = await fetch(RELEASES, { headers: { accept: 'application/vnd.github+json' } });
    if (!response.ok) {
      remember(null);
      return null;
    }
    const body = (await response.json()) as { tag_name?: unknown; html_url?: unknown };
    const release =
      typeof body.tag_name === 'string' && typeof body.html_url === 'string' && parts(body.tag_name)
        ? { version: body.tag_name.replace(/^v/, ''), url: body.html_url }
        : null;
    remember(release);
    return release;
  } catch {
    // Offline or blocked: say nothing, and ask on the next visit.
    return null;
  }
}

/**
 * The build this server runs, undefined while loading or when the server could not say, and the
 * latest release once GitHub was asked: `check` asks it now, where the admin is the one to.
 */
export function useVersion() {
  const [build, setBuild] = useState<Build>();
  // Undefined until GitHub is asked; null when it named no release.
  const [latest, setLatest] = useState<Release | null>();
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    let current = true;
    api<Build>('/api/admin/version').then(
      async (found) => {
        if (!current) return;
        setBuild(found);
        if (found.updateCheck === 'off' || !found.version) return;
        const known = knownRelease();
        if (known === undefined && found.updateCheck === 'asked') return;
        const release = known === undefined ? await latestRelease() : known;
        if (current) setLatest(release);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, []);
  const newer = build?.version && latest && isNewer(latest.version, build.version) ? latest : null;
  const check = async () => {
    setChecking(true);
    setLatest(await latestRelease());
    setChecking(false);
  };
  return {
    build,
    newer,
    checked: Boolean(latest),
    /** Asked and unanswered: GitHub named no release, or could not be reached. */
    unanswered: latest === null && build?.updateCheck === 'asked',
    checking,
    check: build?.version && build.updateCheck === 'asked' && !latest ? check : undefined,
  };
}
