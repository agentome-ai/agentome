import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { AGENT_HOME } from '@agentome/shared';

import type { Artifact } from './client.js';
import { remoteSpawn, type RunServer } from './remote.js';
import {
  branchArtifact,
  readyFolder,
  type FolderInput,
  type FolderReady,
  type Workspace,
} from './workspace.js';

// An agent's folders are in a volume of its own, which the place's worker does not
// mount: readying the folder before a run and reading its commits after it happen in a container
// of the run that mounts it, through `agentome-worker folder prepare|finish`, its input on stdin
// and its answer on stdout, one JSON each.

/** Where the image keeps the worker (Dockerfile). */
export const WORKER_IN_IMAGE = '/usr/local/lib/agentome/agentome-worker.mjs';

/** What reading a run's commits takes, in the folder's container. */
export interface FolderFinish {
  workspace: Pick<Workspace, 'repo' | 'base' | 'remote' | 'local'> & { gitConfig: string };
  runId: string;
  keep: boolean;
}

/** What the folder's container answers at the end. */
export interface FolderFinished {
  artifact?: Artifact;
  failure?: string;
}

/** Only a repository's folder in the agent's volume: never another path of the container. */
function inVolume(repo: string): boolean {
  const path = relative(AGENT_HOME, repo);
  return /^[0-9a-f]{16}$/.test(path) && join(AGENT_HOME, path) === repo;
}

/** `agentome-worker folder prepare|finish`: what runs in the folder's container. */
export async function folderMain(
  step: string | undefined,
  input: string,
  out: (text: string) => void,
): Promise<number> {
  try {
    if (step === 'prepare') {
      const given = JSON.parse(input) as FolderInput;
      if (!given.kept || given.folders !== AGENT_HOME || !inVolume(given.repo)) {
        throw new Error('Only an agent’s kept folder is readied here');
      }
      const signal = AbortSignal.timeout(Math.max(1_000, given.timeout));
      out(JSON.stringify(await readyFolder(given, signal)));
      return 0;
    }
    if (step === 'finish') {
      const given = JSON.parse(input) as FolderFinish;
      if (!inVolume(given.workspace.repo)) {
        throw new Error('Only an agent’s kept folder is read here');
      }
      // The worker's own copy of the clone's configuration, in this container's memory.
      const gitConfig = join(mkdtempSync(join(tmpdir(), 'agentome-')), 'git-config');
      writeFileSync(gitConfig, given.workspace.gitConfig, { mode: 0o600 });
      const workspace = { ...given.workspace, gitConfig } as unknown as Workspace;
      out(JSON.stringify(await branchArtifact(workspace, given.runId, given.keep)));
      return 0;
    }
    process.stderr.write('Usage: agentome-worker folder prepare|finish\n');
    return 2;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

/** The environment the folder's container's worker runs with: nothing of the place's. */
const STEP_ENV = {
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: '/home/node',
  LANG: 'C.UTF-8',
  GIT_TERMINAL_PROMPT: '0',
};

/** The longest answer a folder's container may give: a list of commits, short. */
const MAX_ANSWER = 1024 * 1024;

/** Runs one folder step in the container at `server`, and reads its answer. */
export function remoteFolderStep<T>(
  server: RunServer,
  step: 'prepare' | 'finish',
  input: unknown,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error(`The folder's ${step} was stopped`));
      return;
    }
    const child = remoteSpawn(server)('node', ['--no-warnings', WORKER_IN_IMAGE, 'folder', step], {
      cwd: '/',
      env: STEP_ENV,
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`The folder's ${step} took longer than its time`));
    }, timeoutMs);
    // A run stopped stops its step: the container goes with it after (inFolderContainer).
    const stopped = () => {
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(new Error(`The folder's ${step} was stopped`));
    };
    signal?.addEventListener('abort', stopped, { once: true });
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      out += chunk;
      if (out.length > MAX_ANSWER) child.kill('SIGKILL');
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      if (err.length < 4096) err += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stopped);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stopped);
      if (code !== 0) {
        reject(new Error(`The folder's ${step} failed: ${err.trim() || `exit ${String(code)}`}`));
        return;
      }
      try {
        resolve(JSON.parse(out) as T);
      } catch {
        reject(new Error(`The folder's ${step} answered no JSON`));
      }
    });
    child.stdin?.end(JSON.stringify(input));
  });
}

export type { FolderReady };
