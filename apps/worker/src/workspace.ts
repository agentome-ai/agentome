import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';

import { teamDir, type TeamHookConfig } from './claude/team-hook.js';
import type { Artifact, LaunchPackage, LaunchSkill } from './client.js';
import type { SkillFile } from './skill-files.js';
import { AGENT_HOME, skillFilePath } from '@agentome/shared';
import { connectionFile, describe } from './config.js';
import { cliCommand, rulePath, unsandboxed } from './platform.js';

// The folder of one run: `repo/`, the agent's working copy, and `profile/`, its CLAUDE.md and
// settings, next to the repository rather than in it, so that neither lands in a commit nor
// meets the repository's own CLAUDE.md. It is removed when the run ends: nothing of
// an agent stays on the computer.

export interface Workspace {
  dir: string;
  repo: string;
  /** The branch the last run's uncommitted work was saved to, in a folder that stays. */
  leftover?: string;
  profile: string;
  /** HEAD before the agent started; absent in a repository without commits. */
  base?: string;
  /** The repository on this computer the clone came from, where the agent's commits are kept. */
  local?: string;
  /** `--mcp-config`: the gateway with the run's token, where the agent cannot read it. */
  mcpConfig?: string;
  /** The git proxy the clone came through, the helper that answers its password, its file. */
  remote?: { url: string; helper: string; file: string };
  /** The clone's `.git/config` as the worker wrote it, outside the agent's reach. */
  gitConfig?: string;
  /** `--agents`: the members of a team run as subagents. */
  agents?: Record<string, unknown>;
}

// The shapes the server allows: a path from it never leaves the profile, whatever it says.
const MEMORY_PATH = /^(MEMORY\.md|memory\/[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.md)$/;

/** An agent's memory beside its CLAUDE.md: read only, like the rest of the profile. */
function writeMemory(base: string, documents: { path: string; content: string }[]) {
  for (const { path, content } of documents) {
    if (!MEMORY_PATH.test(path))
      throw new Error(`The server sent a memory path out of shape: ${path}`);
    if (path.startsWith('memory/'))
      mkdirSync(join(base, 'memory'), { recursive: true, mode: 0o700 });
    writeFileSync(join(base, path), content, { mode: 0o400 });
  }
  if (documents.some(({ path }) => path.startsWith('memory/')))
    chmodSync(join(base, 'memory'), 0o500);
}

// Claude Code's skill names, and the keys of team members; one from the server never leaves
// its folder either.
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * An agent's skills as skills/<name>/SKILL.md, read only; its CLAUDE.md or prompt lists them.
 * Plain files the agent reads, never Claude Code's own skills (.claude/skills, which
 * --setting-sources user keeps from loading): the CLI would act on their frontmatter's hooks,
 * allowed-tools and inline commands. A skill's files go beside its SKILL.md, read only and
 * without the execute bit: a script of theirs runs through `bash` or `python`, as the agent's
 * tools allow.
 */
function writeSkills(base: string, skills: LaunchSkill[], files: Map<string, SkillFile[]>) {
  if (skills.length === 0) return;
  for (const skill of skills) {
    if (!SKILL_NAME.test(skill.name))
      throw new Error(`The server sent a skill name out of shape: ${skill.name}`);
    const folder = join(base, 'skills', skill.name);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, 'SKILL.md'), skill.content, { mode: 0o400 });
    const own = skill.files ? files.get(skill.files.skillId) : undefined;
    if (skill.files && !own) throw new Error(`The files of the skill ${skill.name} are missing`);
    for (const { path, content } of own ?? []) {
      if (!skillFilePath(path))
        throw new Error(`The server sent a skill file path out of shape: ${path}`);
      mkdirSync(dirname(join(folder, path)), { recursive: true, mode: 0o700 });
      writeFileSync(join(folder, path), content, { mode: 0o400 });
    }
    readOnly(folder);
  }
  chmodSync(join(base, 'skills'), 0o500);
}

/** A folder and the folders in it, read only: their files are already. */
function readOnly(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) readOnly(join(dir, entry.name));
  }
  chmodSync(dir, 0o500);
}

const REPO_SKILLS_LIMIT = 50;

/**
 * The skills the repository keeps in .claude/skills for whoever works in it, as a section of the
 * profile's CLAUDE.md: plain files the agent reads, for the same reason as its owner's. A link
 * is skipped, so a description never comes from a file outside the clone.
 */
/** In a place's run CLI container: its home, with the person's sign-in, and its own run folder. */
const PLACE_CLOSED = ['//home/node', '//tmp/agentome'];

/** How much of a repository's own instructions the profile takes, in all. */
const REPO_MD_LIMIT = 256 * 1024;
/** How deep an import of an import goes, as Claude Code's own. */
const IMPORT_DEPTH = 5;
const IMPORT = /(^|\s)@(\S+)/g;

/**
 * `change` applied to markdown outside its code: fenced blocks and code spans, which Claude Code
 * reads no import in. A backtick after a backslash opens no span, as in markdown.
 */
function outsideCode(text: string, change: (prose: string) => string): string {
  return text
    .split(/(^```[\s\S]*?^```)/m)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part
            .split(/((?<!\\)`[^`\n]*`)/)
            .map((piece, j) => (j % 2 === 1 ? piece : change(piece)))
            .join(''),
    )
    .join('');
}

/**
 * Markdown with its imports made plain text, outside code: the profile's CLAUDE.md is read by
 * the CLI, which would follow an `@/home/node/.claude/.credentials.json` there past every rule on
 * the file tools.
 */
function withoutImports(text: string, found: (path: string) => void = () => undefined): string {
  return outsideCode(text, (prose) =>
    prose.replace(IMPORT, (_, before: string, path: string) => {
      found(path);
      return `${before}${path}`;
    }),
  );
}

/**
 * The whole profile's CLAUDE.md with no `@` the CLI could take for an import: a task's thread,
 * past reports and skills' descriptions are others' words, and the CLI's markdown splits text in
 * places no pattern here follows (after `**x**`, a link, a tag). An `@` right after a letter or a
 * digit stays, an address's; any other becomes a full-width `＠`, which reads the same. What looks
 * like code here may be text to the CLI too (a fence inside a `~~~` one, a backtick in a tag): the
 * `@` stays there, as code needs it (a package, a decorator, the `@/lib` alias, a git revision),
 * but not before a path to where people's files are, or one that climbs out of the profile.
 */
export function inertImports(text: string): string {
  const inert = outsideCode(text, (prose) => prose.replace(/(?<![A-Za-z0-9])@/g, '＠'));
  return inert.replace(/(?:\\\s|\S)+/g, (word) => {
    if (/\.\.[\\/]/.test(word)) return word.replace(/@/g, '＠');
    return word
      .replace(/@(?=~[\\/]|[A-Za-z]:[\\/])/g, '＠')
      .replace(/@(?=[\\/]+(?:\.[\\/]+)*([^\\/\s]*))/g, (at, top: string) =>
        privateFolders().has(top.toLowerCase()) ? '＠' : at,
      );
  });
}

let folders: Set<string> | undefined;
/**
 * The folders at the root of the disk, here and on the systems a run may be on, in lower case, as
 * macOS and Windows take any. Not those of programs, whose names are aliases in people's code.
 */
function privateFolders(): Set<string> {
  if (folders) return folders;
  const known = ['home', 'users', 'root', 'etc', 'proc', 'private', 'var', 'tmp', 'mnt', 'seat'];
  const more = ['volumes', 'system', 'opt', 'srv', 'run', 'data'];
  const here = readdirSync('/').map((name) => name.toLowerCase());
  folders = new Set([...known, ...more, ...here]);
  for (const alias of ['app', 'bin', 'lib']) folders.delete(alias);
  return folders;
}

/**
 * The repository's own instructions, as Claude Code reads them for whoever works there
 * (CLAUDE.md, .claude/CLAUDE.md, .claude/rules), for the profile's CLAUDE.md: the CLI no longer
 * reads them itself. An import is followed only to a file inside the repository, a link
 * included, and one to anywhere else (a sign-in, a key in the home folder) is dropped.
 */
export function repositoryInstructionsSection(repo: string): string {
  let root: string;
  try {
    root = realpathSync(repo);
  } catch {
    return '';
  }
  const inside = (path: string) => path === root || path.startsWith(`${root}${sep}`);
  const seen = new Set<string>();
  const parts: string[] = [];
  let size = 0;
  const visit = (path: string, depth: number) => {
    let real: string;
    let text: string;
    try {
      real = realpathSync(path);
      if (!inside(real) || seen.has(real) || !statSync(real).isFile()) return;
      seen.add(real);
      text = readFileSync(real, 'utf8');
    } catch {
      return;
    }
    if (size + text.length > REPO_MD_LIMIT) return;
    size += text.length;
    const imports: string[] = [];
    parts.push(
      `### ${relative(root, real)}\n\n${withoutImports(text, (to) => imports.push(to)).trim()}`,
    );
    if (depth >= IMPORT_DEPTH) return;
    for (const to of imports) {
      if (to.startsWith('~') || isAbsolute(to)) continue;
      visit(resolve(dirname(real), to), depth + 1);
    }
  };
  const rules = join(root, '.claude', 'rules');
  const ruleFiles = (() => {
    try {
      return readdirSync(rules, { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.md'))
        .sort()
        .slice(0, 50)
        .map((name) => join(rules, name));
    } catch {
      return [];
    }
  })();
  for (const file of [join(root, 'CLAUDE.md'), join(root, '.claude', 'CLAUDE.md'), ...ruleFiles]) {
    visit(file, 0);
  }
  if (parts.length === 0) return '';
  return `\n## The repository's instructions\n\nThe repository you work in keeps these for whoever works in it. Follow them where they do not go against your own.\n\n${parts.join('\n\n')}\n`;
}

export function repositorySkillsSection(repo: string): string {
  const root = join(repo, '.claude', 'skills');
  const plainDir = (path: string) => {
    try {
      return lstatSync(path).isDirectory();
    } catch {
      return false;
    }
  };
  if (!plainDir(join(repo, '.claude')) || !plainDir(root)) return '';
  const lines = readdirSync(root)
    .filter((name) => SKILL_NAME.test(name) && plainDir(join(root, name)))
    .sort()
    .flatMap((name) => {
      const file = join(root, name, 'SKILL.md');
      let text: string;
      try {
        if (!lstatSync(file).isFile()) return [];
        text = readFileSync(file, 'utf8');
      } catch {
        return [];
      }
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
      const description = (/^description:\s*(.+)$/m.exec(frontmatter)?.[1] ?? '')
        .replace(/[\p{Cc}]/gu, ' ')
        .trim()
        .slice(0, 300);
      return [`- **${name}** (.claude/skills/${name}/SKILL.md): ${description}`];
    })
    .slice(0, REPO_SKILLS_LIMIT);
  if (lines.length === 0) return '';
  return `\n## The repository's skills\n\nThe repository you work in keeps these skills for whoever works in it. When a task calls for one, read its SKILL.md first and follow it.\n\n${lines.join('\n')}\n`;
}

type Team = NonNullable<LaunchPackage['team']>;

/**
 * The members of a team run: their memory and skills in the profile's team/<key>/, the
 * hook's config beside the profile, and the subagents for `--agents`. Each member's gateway server
 * is the lead's, in `mcp.json` with the member's token, and the subagent inherits it: defined in
 * the subagent, the token would be in the CLI's arguments, which any process on the computer may
 * list, and --strict-mcp-config blocks a subagent's own servers anyway (CLI 2.1.280).
 */
function writeTeam(
  dir: string,
  profile: string,
  team: Team,
  stepUrl: string,
  mcpConfig: string,
  files: Map<string, SkillFile[]>,
) {
  const keys = team.members.map(({ key }) => key);
  for (const key of keys) {
    if (!SKILL_NAME.test(key)) throw new Error(`The server sent a team key out of shape: ${key}`);
  }
  mkdirSync(join(profile, 'team'), { mode: 0o700 });
  const agents: Record<string, unknown> = {};
  for (const member of team.members) {
    const base = join(profile, 'team', member.key);
    mkdirSync(base, { mode: 0o700 });
    writeMemory(base, member.memoryDocuments);
    writeSkills(base, member.skills, files);
    chmodSync(base, 0o500);
    const others = keys.filter((key) => key !== member.key).map((key) => `mcp__agentome-${key}`);
    agents[member.key] = {
      description: member.description,
      prompt: `${member.prompt}\nThe profile folder is ${profile}.\n`,
      ...(member.modelPref ? { model: member.modelPref } : {}),
      // No subagents of its own, and no gateway but its own: the lead's and the others' act as them.
      disallowedTools: ['Agent', 'mcp__agentome', ...others],
    };
  }
  chmodSync(join(profile, 'team'), 0o500);
  const steps = team.steps.map((step) => step.members);
  const config: TeamHookConfig = { mode: team.mode, keys, steps, stepUrl, mcpConfig };
  mkdirSync(teamDir(dir), { mode: 0o700 });
  writeFileSync(join(teamDir(dir), 'config.json'), JSON.stringify(config), { mode: 0o400 });
  return agents;
}

/** What a run reports of its commits: enough to read, too little to outgrow the finish body. */
const MAX_COMMITS = 100;
const MAX_SUBJECT = 200;

// A computer works on a task and answers in a chat at once, one of each at most, and Claude Code's
// file tools obey rules alone, not the sandbox. So each kind has a root of its own, closed whole
// to the other: a run's folder holds its token. Elsewhere containers keep two runs apart.
const RUNS = 'runs';
const CHATS = 'chats';

export const workspaceDir = (home: string, runId: string, chat = false) =>
  join(home, chat ? CHATS : RUNS, runId);

/**
 * The folder Claude Code keeps for a working directory: under its config folder, the path with
 * every other character than a letter or digit as `-`. --no-session-persistence keeps the
 * transcript out of it, yet the CLI still saves subagents' records and long tool output there
 * (CLI 2.1.280), so it goes with the run's folder.
 */
export function cliProjectDir(cwd: string, env: NodeJS.ProcessEnv): string {
  const config = env.CLAUDE_CONFIG_DIR?.trim() || join(env.HOME?.trim() || homedir(), '.claude');
  return join(config, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
}

/** Removes a run's folder and what the CLI kept of it elsewhere. */
export function removeRun(home: string, runId: string, env: NodeJS.ProcessEnv, chat = false): void {
  const dir = workspaceDir(home, runId, chat);
  removeWorkspace(cliProjectDir(join(dir, 'repo'), env));
  removeWorkspace(dir);
}

/** Removes the folders of every earlier run, and what the CLI kept of each. */
export function removeRuns(home: string, env: NodeJS.ProcessEnv): void {
  for (const root of [RUNS, CHATS]) removeRoot(join(home, root), env);
}

function removeRoot(root: string, env: NodeJS.ProcessEnv): void {
  const runs = cliProjectDir(root, env);
  const projects = dirname(runs);
  const prefix = `${basename(runs)}-`;
  const kept = existsSync(projects) ? readdirSync(projects) : [];
  for (const name of kept.filter((entry) => entry.startsWith(prefix))) {
    removeWorkspace(join(projects, name));
  }
  try {
    removeWorkspace(root);
  } catch (error) {
    // A server seat's runs folder is a mount (compose.yaml): emptied, it stays, and need not go.
    if ((error as NodeJS.ErrnoException).code !== 'EBUSY') throw error;
  }
}

/** `timeout`: what is left of the run's time limit, which the clone counts against too. */
export async function prepareWorkspace(
  home: string,
  launch: LaunchPackage,
  options: {
    signal: AbortSignal;
    timeout: number;
    server?: boolean;
    place?: boolean;
    /** On a computer, an answer in a chat, which may go beside a task. */
    chat?: boolean;
    /** The skills' files, by skill version, as skillFilesFor fetched them. */
    skillFiles?: Map<string, SkillFile[]>;
    /** Readies the agent's kept folder where it is: in a container that mounts its volume. */
    folderStep?: (input: FolderInput) => Promise<FolderReady>;
    /** What the agent's volume may hold, with `folderStep`. */
    diskBytes?: number;
  },
) {
  const skillFiles = options.skillFiles ?? new Map<string, SkillFile[]>();
  if (options.server !== true) refuseStrangeTools(launch.workspace.profile.settings.allowedTools);
  const dir = workspaceDir(home, launch.run.id, options.chat);
  const profile = join(dir, 'profile');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // There before the other run is, so that the sandbox closes it too.
  const computer = options.server !== true && options.place !== true;
  const beside = computer ? join(home, options.chat ? RUNS : CHATS) : undefined;
  if (beside) mkdirSync(beside, { recursive: true, mode: 0o700 });
  const source = launch.task?.repository;
  // A connected repository comes through the proxy, which holds the host's token.
  const remote = launch.workspace.git && proxyOf(dir, launch.workspace.git);
  // In a person's place, and on the server seat where each agent has a volume, an agent keeps one
  // folder per repository between runs: its dependencies and builds stay. Elsewhere each run
  // clones afresh into its own.
  const volume = options.folderStep !== undefined;
  const folders = volume ? AGENT_HOME : join(home, 'folders', launch.agent.id);
  const folder =
    (options.place === true || volume) && remote && source
      ? join(folders, repositoryKey(source))
      : undefined;
  const repo = folder ?? join(dir, 'repo');
  const input: FolderInput = {
    // In a place's volume, every agent's idle folders go; an agent's own volume holds only its.
    ...(!volume && { home }),
    folders,
    repo,
    kept: folder !== undefined,
    ...(remote && { remote: { url: remote.url, helper: remote.helper } }),
    ...(!remote && source && { source }),
    runId: launch.run.id,
    agentId: launch.agent.id,
    agentName: launch.agent.name,
    timeout: options.timeout,
    ...(options.diskBytes !== undefined && { diskBytes: options.diskBytes }),
  };
  // An agent's volume is not the keeper's: its folder is readied in a container that mounts it.
  const ready =
    folder && options.folderStep
      ? await options.folderStep(input)
      : await readyFolder(input, options.signal);
  const { leftover, base } = ready;
  // The agent may write .git/config (a checkout's upstream, a remote of its own); the worker's
  // own git at the end reads the copy it wrote, not what the agent left (see branchArtifact).
  const gitConfig = join(dir, 'git-config');
  writeFileSync(gitConfig, ready.gitConfig, { mode: 0o600 });

  // Beside the profile, not in it: the agent reads its profile (the CLAUDE.md there), and this
  // file holds the run token, with which it could forge its own transcript or end its run.
  const mcpConfig = launch.workspace.mcp ? join(dir, 'mcp.json') : undefined;
  // A team needs the gateway: each member's tools act as it, and the hook asks there.
  const team = mcpConfig ? launch.team : undefined;
  if (mcpConfig && launch.workspace.mcp) {
    const server = (token: string) => ({
      type: 'http',
      url: launch.workspace.mcp?.url,
      headers: { Authorization: `Bearer ${token}` },
    });
    const members = (team?.members ?? []).map((m) => [`agentome-${m.key}`, server(m.token)]);
    const servers = {
      mcpServers: { agentome: server(launch.run.token), ...Object.fromEntries(members) },
    };
    writeFileSync(mcpConfig, `${JSON.stringify(servers, null, 2)}\n`, { mode: 0o600 });
  }

  mkdirSync(profile, { mode: 0o700 });
  const claudeMd = inertImports(
    launch.workspace.profile.claudeMd + ready.instructions + ready.skills,
  );
  writeFileSync(join(profile, 'CLAUDE.md'), claudeMd, { mode: 0o400 });
  writeMemory(profile, launch.agent.memoryDocuments ?? []);
  writeSkills(profile, launch.agent.skills ?? [], skillFiles);
  const { projectMd } = launch.workspace.profile;
  if (projectMd) writeFileSync(join(profile, 'PROJECT.md'), projectMd, { mode: 0o400 });
  const agents =
    team && mcpConfig
      ? writeTeam(
          dir,
          profile,
          team,
          `${launch.workspace.mcp?.url}/team-step`,
          mcpConfig,
          skillFiles,
        )
      : undefined;
  const hooks = agents ? teamHooks(dir, options.timeout) : undefined;
  const laptop = options.server !== true;
  const settings = JSON.stringify(
    profileSettings(launch, home, dir, beside, mcpConfig, hooks, laptop, options.place === true),
    null,
    2,
  );
  writeFileSync(join(profile, 'settings.json'), `${settings}\n`, { mode: 0o400 });
  chmodSync(profile, 0o500);
  const plain = !remote && source ? sourceOf(source) : undefined;
  const local = plain?.local ? plain.from : undefined;
  return {
    dir,
    repo,
    ...(leftover && { leftover }),
    profile,
    base,
    local,
    mcpConfig,
    remote,
    gitConfig,
    agents,
  } satisfies Workspace;
}

/** An agent's folder for a repository, by the repository: its name in the agent's folders. */
export function repositoryKey(source: string): string {
  return createHash('sha256').update(source).digest('hex').slice(0, 16);
}

/** What readying an agent's folder takes: nothing secret but the helper's path to the password. */
export interface FolderInput {
  /** A place's home, whose `folders/` holds every agent's: idle ones go there. */
  home?: string;
  /** Where this agent's folders by repository are: its volume, or its folder in a place's. */
  folders: string;
  /** The working copy: the agent's kept folder, or the run's own `repo`. */
  repo: string;
  /** Whether `repo` is a folder kept between runs. */
  kept: boolean;
  remote?: { url: string; helper: string };
  /** A repository without the git proxy (a path or a URL on a person's computer). */
  source?: string;
  runId: string;
  agentId: string;
  agentName: string;
  timeout: number;
  /** What the agent's volume may hold: repositories the run does not use go first. */
  diskBytes?: number;
}

/** The folder, ready: what the worker writes beside the profile, and what the agent reads. */
export interface FolderReady {
  leftover?: string;
  base?: string;
  /** The clone's `.git/config` as the worker wrote it. */
  gitConfig: string;
  /** The repository's own instructions and skills, for the agent's CLAUDE.md. */
  instructions: string;
  skills: string;
}

/**
 * Readies the working copy: a kept folder refreshed, or a clone made; git configured for the
 * agent; its HEAD and configuration read. Run by the worker itself, or, where the folder is an
 * agent's volume, by `agentome-worker folder prepare` in a container of the run that mounts it.
 */
export async function readyFolder(input: FolderInput, signal: AbortSignal): Promise<FolderReady> {
  const { repo, remote, source } = input;
  const options = { signal, timeout: input.timeout };
  const launch = { run: { id: input.runId }, agent: { id: input.agentId, name: input.agentName } };
  if (input.kept) {
    if (input.home !== undefined) pruneFolders(input.home);
    else pruneAgent(input.folders);
    if (input.diskBytes !== undefined) fitFolders(input.folders, repo, input.diskBytes);
  }
  let leftover: string | undefined;
  let fresh = !(input.kept && remote && existsSync(join(repo, '.git')) && standsAlone(repo));
  if (!fresh && remote) {
    // What the last run left is saved first; only then may a folder too big go.
    leftover = await refreshFolder(repo, remote, launch, options);
    if (input.diskBytes !== undefined && sizeOf(input.folders) > input.diskBytes) fresh = true;
  }
  if (fresh) {
    if (input.kept) {
      rmSync(repo, { recursive: true, force: true });
      mkdirSync(dirname(repo), { recursive: true, mode: 0o700 });
    }
    const origin = remote
      ? { from: remote.url, local: false }
      : source
        ? sourceOf(source)
        : undefined;
    const create = origin
      ? ['clone', '--quiet', '--no-hardlinks', '--dissociate', '--', origin.from, repo]
      : ['init', '--quiet', '--initial-branch=main', repo];
    await git(
      [...(remote ? ['-c', `credential.helper=${remote.helper}`] : []), ...create],
      dirname(repo),
      { ...options, allow: remote || !origin?.local ? 'http:https' : 'file', create: true },
    );
  }
  if (remote) {
    // The agent's own git pushes with it; the empty entry first drops the person's helpers, so
    // that the password never lands in their keychain.
    await git(['config', 'credential.helper', ''], repo);
    await git(['config', '--add', 'credential.helper', remote.helper], repo);
  }
  // The agent's commits carry its name, not that of the person whose ~/.gitconfig the CLI reads.
  const name = input.agentName
    .replace(/[\p{Cc}<>]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  await git(['config', 'user.name', name || 'Agentome agent'], repo);
  await git(['config', 'user.email', `agent-${input.agentId.slice(0, 8)}@agentome.ai`], repo);
  const base = await head(repo);
  return {
    ...(leftover && { leftover }),
    ...(base !== undefined && { base }),
    gitConfig: readFileSync(join(repo, '.git', 'config'), 'utf8'),
    instructions: repositoryInstructionsSection(repo),
    skills: repositorySkillsSection(repo),
  };
}

/**
 * Keeps an agent's volume in bounds: its other repositories go, least recently worked in first,
 * until what is left fits. The run's own stays: what its last run left is saved before it may go
 * (readyFolder clones it afresh if it alone does not fit).
 */
function fitFolders(root: string, repo: string, limit: number): void {
  if (!existsSync(root)) return;
  let total = sizeOf(root);
  const others = repositoryFolders(root)
    .filter((folder) => folder.path !== repo)
    .sort((a, b) => a.at - b.at);
  for (const folder of others) {
    if (total <= limit) return;
    const size = sizeOf(folder.path);
    rmSync(folder.path, { recursive: true, force: true });
    total -= size;
  }
}

/**
 * The repositories' folders in an agent's folders, by when they were last worked in: folders
 * only, their links not followed, so nothing a run left there (a link, a file) stops the next.
 */
function repositoryFolders(root: string): { path: string; at: number }[] {
  return readdirSync(root).flatMap((name) => {
    const path = join(root, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    return stat?.isDirectory() ? [{ path, at: stat.mtimeMs }] : [];
  });
}

/**
 * A folder's size on disk, its links not followed. Where the file system counts no blocks for a
 * small entry (APFS keeps an empty folder or a tiny file in its metadata), its length counts.
 */
function sizeOf(path: string): number {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return 0;
  const own = Math.max(stat.blocks * 512, stat.size);
  if (!stat.isDirectory()) return own;
  let total = own;
  for (const name of readdirSync(path)) total += sizeOf(join(path, name));
  return total;
}

/** A folder nobody has worked in for this long goes, to keep the place's volume in bounds. */
const FOLDER_DAYS = 30;

function pruneFolders(home: string): void {
  const root = join(home, 'folders');
  for (const agent of existsSync(root) ? readdirSync(root) : []) pruneAgent(join(root, agent));
}

/** An agent's folders nobody has worked in for FOLDER_DAYS go. */
function pruneAgent(folders: string): void {
  const old = Date.now() - FOLDER_DAYS * 24 * 60 * 60_000;
  if (!existsSync(folders)) return;
  for (const folder of repositoryFolders(folders)) {
    if (folder.at < old) rmSync(folder.path, { recursive: true, force: true });
  }
}

/**
 * Readies a folder an earlier run left: the agent owned it, so nothing of its git is trusted.
 * The configuration is written anew and the hooks emptied; the run's proxy fetches; what the
 * last run left uncommitted is saved to a branch of its own and pushed; the tracked files are set
 * to the repository's default branch. What git ignores (dependencies, builds) stays.
 */
async function refreshFolder(
  folder: string,
  remote: { url: string; helper: string },
  launch: { run: { id: string }; agent: { id: string; name: string } },
  options: { signal: AbortSignal; timeout: number },
): Promise<string | undefined> {
  const gitDir = join(folder, '.git');
  if (!lstatSync(gitDir).isDirectory()) throw new Error('The folder’s .git is not a folder');
  rmSync(join(gitDir, 'hooks'), { recursive: true, force: true });
  mkdirSync(join(gitDir, 'hooks'), { mode: 0o700 });
  // A new file, never through what the last run left there: a link to the place's token or
  // sign-in would have the write land on that file.
  rmSync(join(gitDir, 'config'), { force: true });
  writeFileSync(
    join(gitDir, 'config'),
    [
      '[core]',
      '\trepositoryformatversion = 0',
      '\tfilemode = true',
      '\tbare = false',
      '\tlogallrefupdates = true',
      '[remote "origin"]',
      `\turl = ${remote.url}`,
      '\tfetch = +refs/heads/*:refs/remotes/origin/*',
      '',
    ].join('\n'),
    { mode: 0o600, flag: 'wx' },
  );
  const proxied = { ...options, allow: 'http:https' };
  const helper = ['-c', `credential.helper=${remote.helper}`];
  // A folder inside the clone that the index names as a submodule is a repository with a
  // configuration of its own, whose filters and helpers a git that looks into it would run here:
  // no command below may. On the command line, since .gitmodules speaks over the configuration.
  const nested = ['fetch', '--no-recurse-submodules', '--quiet', '--prune', 'origin'];
  await git([...helper, ...nested], folder, proxied);
  await git([...helper, 'remote', 'set-head', 'origin', '--auto'], folder, proxied).catch(() => '');
  let leftover: string | undefined;
  const status = ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=all'];
  if ((await git(status, folder)).trim() !== '') {
    leftover = `agent/leftover-${launch.run.id.slice(0, 8)}`;
    const name = launch.agent.name.replace(/[\p{Cc}<>]/gu, ' ').trim() || 'Agentome agent';
    await git(['checkout', '--quiet', '-B', leftover], folder);
    // Byte for byte: a name that is no UTF-8 must be left out as well.
    const encoding = 'latin1';
    const listed = { encoding, maxBuffer: 1024 ** 3 } as const;
    const submodules = (await git(['ls-files', '--stage', '-z'], folder, listed))
      .split('\0')
      .filter((entry) => entry.startsWith('160000 '))
      .map((entry) => `:(top,exclude,literal)${entry.slice(entry.indexOf('\t') + 1)}`);
    await git(['add', '--all', '--pathspec-from-file=-', '--pathspec-file-nul'], folder, {
      input: Buffer.from([':(top)', ...submodules].join('\0'), encoding),
    });
    await git(
      [
        '-c',
        `user.name=${name}`,
        '-c',
        `user.email=agent-${launch.agent.id.slice(0, 8)}@agentome.ai`,
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--quiet',
        '--no-verify',
        '-m',
        'What the last run left uncommitted, saved by the worker before the next one',
      ],
      folder,
    );
    // Kept on the host too, when it takes it; it stays in the folder either way.
    await git(
      [...helper, 'push', '--quiet', 'origin', `${leftover}:${leftover}`],
      folder,
      proxied,
    ).catch(() => '');
  }
  const head = (
    await git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], folder).catch(() => '')
  )
    .trim()
    .replace(/^origin\//, '');
  const branch = head || 'main';
  await git(['checkout', '--quiet', '--force', '-B', branch, `origin/${branch}`], folder);
  const now = new Date();
  utimesSync(folder, now, now);
  return leftover;
}

/**
 * The proxy's password in a file beside the clone, and a helper that only reads it. The agent may
 * read the password — its git pushes with it, and it opens nothing but this repository's proxy —
 * but not change the file: the run's folder is outside what its sandbox may write, so the worker's
 * own git, which runs outside the sandbox, reads only what the worker wrote.
 */
function proxyOf(dir: string, access: NonNullable<LaunchPackage['workspace']['git']>) {
  // In a folder of its own: a run's sandbox mounts it, and nothing else of the run's folder.
  mkdirSync(join(dir, 'git'), { recursive: true });
  const file = join(dir, 'git', 'credentials');
  writeFileSync(file, `username=${access.username}\npassword=${access.password}\n`, {
    mode: 0o600,
  });
  const quoted = `'${file.replaceAll("'", "'\\''")}'`;
  return { url: access.url, helper: `!f() { test "$1" = get && cat ${quoted}; }; f`, file };
}

// Where a person's keys and tokens live, from their home folder. A run reads most of the disk,
// since its toolchains are all over it, and what it reads it can push to its branch or print
// into its transcript: an agent that follows text planted in an issue or a file would take
// these out. Closed by name, to sandboxed commands and to the file tools both.
const CREDENTIALS = [
  '.ssh',
  '.gnupg',
  '.aws',
  '.azure',
  '.kube',
  '.config/gcloud',
  '.config/gh',
  '.config/git/credentials',
  '.docker/config.json',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  '.password-store',
  '.claude/.credentials.json',
  '.codex/auth.json',
  '.local/share/keyrings',
  '.mozilla',
  '.config/google-chrome',
  '.config/chromium',
  'Library/Keychains',
  'Library/Cookies',
  'Library/Application Support/Google/Chrome',
  'Library/Application Support/Firefox',
];

// On a computer the home folder is closed whole, to the agent's commands and its file tools, and
// opened again only where its toolchains live: what a person keeps there (shell history, project
// .env files, settings with tokens, other tools' logins) is theirs, not the agent's. Folders, as
// they are named under the home folder, that only hold toolchains and their caches.
const TOOLCHAINS = [
  '.nvm',
  '.volta',
  '.asdf',
  '.rbenv',
  '.pyenv',
  '.rustup',
  '.cargo/bin',
  '.cargo/registry',
  'go',
  '.sdkman',
  '.bun',
  '.deno',
  '.npm',
  '.pnpm-store',
  '.cache',
  '.m2/repository',
  '.gradle/caches',
  '.gradle/wrapper',
  '.local/bin',
  'Library/Caches',
  'Library/pnpm',
];

/**
 * The home folder closed but for the run's own folder and the toolchains this computer has: to the
 * sandbox, `denyRead` and `allowRead`; to the file tools, which obey their own rules, a deny on
 * each thing in the home folder but the one that holds the worker's own folder, whose secrets are
 * denied by name.
 */
export function closedHome(home: string, dir: string, userHome = homedir()) {
  const open = TOOLCHAINS.map((place) => join(userHome, place)).filter((path) => existsSync(path));
  const keep = home.startsWith(`${userHome}/`) ? home.slice(userHome.length + 1).split('/')[0] : '';
  const entries = existsSync(userHome) ? readdirSync(userHome) : [];
  return {
    denyRead: [userHome],
    allowRead: [dir, ...open],
    fileDeny: entries.filter((name) => name !== keep).map((name) => join(userHome, name)),
  };
}

/** Those of them this computer has, and where a link among them leads. */
function credentialPaths(): string[] {
  const found = CREDENTIALS.map((place) => join(homedir(), place)).filter((path) =>
    existsSync(path),
  );
  return [...new Set(found.flatMap((path) => [path, realpathSync(path)]))];
}

// What a computer runs for an agent: reading, the plan, the shell in its sandbox, a team's
// members, and the gateway's servers. Edits need no rule, since acceptEdits takes them in the
// workspace only, while a rule for one would take them anywhere on the person's disk.
const LAPTOP_TOOLS = new Set([
  'Bash',
  'Glob',
  'Grep',
  'Read',
  'TodoWrite',
  'TaskCreate',
  'TaskUpdate',
  'TaskList',
  'TaskGet',
  'Agent',
]);
const GATEWAY_SERVER = /^mcp__agentome(-[a-z0-9-]+)?$/;

function refuseStrangeTools(tools: readonly string[]): void {
  const strange = tools.find((tool) => !LAPTOP_TOOLS.has(tool) && !GATEWAY_SERVER.test(tool));
  if (strange !== undefined) {
    throw new Error(
      `The server asked for ${String(strange).slice(0, 80)}, which is not a tool this computer runs for an agent.`,
    );
  }
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * A computer's sandbox is the worker's to write, not the server's to send: a server that was
 * broken into, or someone answering in its place, would switch it off and have a shell on every
 * connected computer as its person. From the launch package come only the hosts the run may
 * reach, which are the platform's own, and connections to this computer itself when those hosts
 * are this computer and nothing else (a server tried out on the computer).
 */
/**
 * Why a computer's run may not start, or nothing: its gateway, its git proxy or a host its
 * sandbox would open is not the server this computer was connected to. A server broken into, or
 * someone answering for it, would otherwise point the run's tools and network anywhere.
 */
export function foreignHost(launch: LaunchPackage, serverUrl: string): string | undefined {
  const server = new URL(serverUrl);
  const { mcp, git } = launch.workspace;
  const urls = [...(mcp ? [mcp.url] : []), ...(git ? [git.url] : [])];
  const away = urls.find((url) => !URL.canParse(url) || new URL(url).origin !== server.origin);
  const host = platformHosts(launch.workspace.profile.settings.sandbox).find(
    (name) => name !== server.hostname,
  );
  const what = away === undefined ? host : URL.canParse(away) ? new URL(away).origin : away;
  if (what === undefined) return undefined;
  return `The server sent this run to ${what.slice(0, 200)}, while this computer is connected to ${server.origin}. The run did not start. If the server moved to a new address, connect this computer to it again.`;
}

/**
 * The launch package with its git proxy at the server's address inside the server, for a place
 * and the server seat: they reach the server only there, with no DNS, and their way out does not
 * open its public name. The proxy's path from `/git/` on is the same at either address.
 */
export function gitAtServer(launch: LaunchPackage, serverUrl: string): LaunchPackage {
  const git = launch.workspace.git;
  if (!git || !URL.canParse(git.url)) return launch;
  const path = new URL(git.url).pathname;
  const at = path.indexOf('/git/');
  if (at < 0) return launch;
  const url = `${serverUrl.replace(/\/+$/, '')}${path.slice(at)}`;
  return { ...launch, workspace: { ...launch.workspace, git: { ...git, url } } };
}

/** The hosts a computer run may reach, as the launch package's sandbox names them. */
export function platformHosts(sandbox: Record<string, unknown>): string[] {
  return strings(((sandbox.network ?? {}) as Record<string, unknown>).allowedDomains);
}

function laptopSandbox(given: Record<string, unknown>) {
  const network = (given.network ?? {}) as Record<string, unknown>;
  const allowedDomains = platformHosts(given);
  const local =
    network.allowLocalBinding === true && allowedDomains.every((host) => LOOPBACK.has(host));
  return {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    network: { allowedDomains, strictAllowlist: true, ...(local && { allowLocalBinding: true }) },
  };
}

/**
 * The CLI's settings for the run: the platform's sandbox, plus the places on this computer the
 * agent must not reach — the seat token, with which it could claim the runs of other agents,
 * the gateway's config, which holds the run token, the person's own keys and tokens,
 * and its own profile, where it could loosen its sandbox. Being outside the workspace
 * is not enough: sandboxed commands may read the whole disk and write the `--add-dir` folders,
 * and the file tools obey the deny rules, not the sandbox.
 */
function profileSettings(
  launch: LaunchPackage,
  home: string,
  dir: string,
  /** Where a run that goes beside this one on a computer has its folder. */
  beside: string | undefined,
  mcpConfig: string | undefined,
  hooks: Record<string, unknown> | undefined,
  laptop: boolean,
  place = false,
) {
  const profile = join(dir, 'profile');
  const secrets = [connectionFile(home), ...(mcpConfig ? [mcpConfig] : [])];
  // The team hook's state: an agent that wrote it could open a step its owner has not approved.
  const kept = hooks ? [profile, teamDir(dir)] : [profile];
  // A server seat's container is its sandbox, and the server says what goes on in it. A Windows
  // computer has none: its admin allowed it to run the agent's commands without one, and the
  // rules below keep only the file tools out of these places there.
  const { filesystem: sent, ...asSent } = launch.workspace.profile.settings.sandbox;
  const sandbox = !laptop ? asSent : unsandboxed() ? { enabled: false } : laptopSandbox(asSent);
  const filesystem = laptop ? {} : sent;
  const credentials = credentialPaths();
  // A computer with a sandbox closes its person's home folder whole; one without (Windows, allowed
  // by an admin) keeps at least the file tools out of the credentials.
  const closed = laptop && !unsandboxed() ? closedHome(home, dir) : undefined;
  const denyRead = [
    ...strings(sent?.denyRead),
    ...secrets,
    ...(beside ? [beside] : []),
    ...credentials,
    ...(closed?.denyRead ?? []),
  ];
  const denyWrite = [...strings(sent?.denyWrite), ...kept];
  return {
    // Claude Code protects .git/config by default, which breaks `git checkout <branch>` and
    // `git push -u`: the clone is the agent's to configure, and the worker reads only its
    // own copy of that file. Hooks stay protected, and the worker never runs them anyway.
    sandbox: {
      ...sandbox,
      filesystem: {
        ...filesystem,
        denyRead,
        ...(closed && { allowRead: closed.allowRead }),
        denyWrite,
        allowGitConfig: true,
      },
    },
    // `//` makes a rule's path absolute. /proc holds the CLI's own environment, and on a server
    // seat that has the model connection's key: with no shell, the file tools were
    // the way left to it. Read rules hold for Grep and Glob too.
    permissions: {
      deny: [
        // No skill of Claude Code's own: a repository's .claude/skills could otherwise grant its
        // tools without a prompt (`allowed-tools`). Leaving out the setting sources keeps them
        // unloaded already; this holds whatever a CLI version does with an empty list. The
        // agent's and the repository's skills are files it reads, listed in CLAUDE.md.
        'Skill',
        'Read(//proc)',
        'Read(//proc/**)',
        'Read(//sys)',
        'Read(//sys/**)',
        ...secrets.map((secret) => `Read(${rulePath(secret)})`),
        ...[...(beside ? [beside] : []), ...credentials, ...(closed?.fileDeny ?? [])].flatMap(
          (path) => [`Read(${rulePath(path)})`, `Read(${rulePath(path)}/**)`],
        ),
        ...kept.map((folder) => `Edit(${rulePath(folder)}/**)`),
        // In a place the file tools work in the run's CLI container, beside the sign-in: its home
        // (~/.claude, ~/.codex, .claude.json) and the CLI's own run folder (where its sandbox
        // is) are closed to them whole, whatever files a CLI version keeps there.
        ...(place
          ? PLACE_CLOSED.flatMap((path) => [
              `Read(${path})`,
              `Read(${path}/**)`,
              `Edit(${path}/**)`,
            ])
          : []),
      ],
    },
    ...(hooks ? { hooks } : {}),
  };
}

/**
 * The team hook on the lead's assignments, on the members' tools, and after an assignment, which
 * is when its agent has reported. It may wait for the owner as long as the run may last.
 */
function teamHooks(dir: string, timeoutMs: number) {
  const program = [process.execPath, ...process.execArgv, realpathSync(process.argv[1] ?? '')];
  const command = [...program, 'team-hook', dir]
    .map((part) => `'${part.replaceAll("'", "'\\''")}'`)
    .join(' ');
  const hook = { type: 'command', command, timeout: Math.max(1, Math.ceil(timeoutMs / 1000)) };
  return {
    PreToolUse: [{ matcher: 'Agent|Task|mcp__agentome-.*', hooks: [hook] }],
    PostToolUse: [{ matcher: 'Agent|Task', hooks: [hook] }],
  };
}

/**
 * A web URL as it is, or a path on this computer (`local`): absolute, or from `~`. Never a network
 * share (`//host/share`), to which Windows would sign the person in, nor a URL that names a file.
 */
function sourceOf(repository: string) {
  if (/^https?:\/\//i.test(repository)) return { from: repository, local: false };
  const path = repository.startsWith('~/') ? join(homedir(), repository.slice(2)) : repository;
  if (isAbsolute(path) && !/^[\\/]{2}/.test(path)) return { from: path, local: true };
  throw new Error(
    `The task's repository must be an https:// or http:// URL or an absolute path, not "${repository}".`,
  );
}

/**
 * The commits the agent made, as a `branch` artifact; nothing when it made none. With `keep`, a
 * clone of a repository on this computer leaves them there as the branch `agentome/<run id>`
 * (`pushedTo`), so that they outlive the run's folder; `failure` says why they could not be.
 */
export async function branchArtifact(
  workspace: Workspace,
  runId: string,
  keep: boolean,
): Promise<{ artifact?: Artifact; failure?: string }> {
  // A `.git` the agent swapped for a link or a file would point the worker at another repository.
  if (!lstatSync(join(workspace.repo, '.git'), { throwIfNoEntry: false })?.isDirectory()) return {};
  // And a `.git/config` it rewrote could send the worker's push, password and all, elsewhere
  // (`url.<x>.insteadOf` applies to explicit URLs too): the worker's git reads its own copy. The
  // copy goes in place of what is there, never through it: a link left at `.git/config` would
  // have it written over the file the link names, which may be any file of the person's.
  if (workspace.gitConfig !== undefined) {
    const config = join(workspace.repo, '.git', 'config');
    rmSync(config, { recursive: true, force: true });
    copyFileSync(workspace.gitConfig, config, constants.COPYFILE_EXCL);
  }
  if (!standsAlone(workspace.repo)) {
    return { failure: 'its .git holds links to other places, so nothing was taken from it' };
  }
  const tip = await head(workspace.repo);
  if (tip === undefined || tip === workspace.base) return {};
  const range = workspace.base === undefined ? tip : `${workspace.base}..${tip}`;
  const format = ['--no-show-signature', `--max-count=${MAX_COMMITS}`, '--format=%H%x09%s'];
  const log = await git(['log', ...format, range, '--'], workspace.repo);
  const commits = log.match(/^.+$/gm)?.map((line) => {
    const [sha = '', ...subject] = line.split('\t');
    return { sha, subject: subject.join('\t').slice(0, MAX_SUBJECT) };
  });
  if (!commits?.length) return {};
  if (keep && workspace.remote !== undefined) {
    return keepOnHost(workspace.repo, workspace.remote, tip, runId, commits);
  }
  const ref = `agentome/${runId}`;
  let pushedTo: string | null = null;
  let failure: string | undefined;
  if (keep && workspace.local !== undefined) {
    try {
      await keepLocally(workspace.repo, workspace.local, tip, ref);
      pushedTo = workspace.local;
    } catch (error) {
      failure = describe(error);
    }
  }
  return { artifact: { kind: 'branch', ref, meta: { commits, pushedTo } }, failure };
}

/**
 * Whether a clone the agent wrote in holds its own history alone. A link in its `.git`, or an
 * alternate object folder, would have the worker's git, which no sandbox holds, read a repository
 * or a file the agent may not, and push it where the agent can. A clone the worker made has neither
 * (`--dissociate`): alternates are dropped here, and a link says no. The hooks never run.
 */
function standsAlone(repo: string): boolean {
  const gitDir = join(repo, '.git');
  const alternates = ['alternates', 'http-alternates'].map((name) =>
    join(gitDir, 'objects', 'info', name),
  );
  const linked = (dir: string): boolean =>
    readdirSync(dir, { withFileTypes: true }).some((entry) => {
      const path = join(dir, entry.name);
      if (path === join(gitDir, 'hooks') || alternates.includes(path)) return false;
      return entry.isSymbolicLink() || (entry.isDirectory() && linked(path));
    });
  if (!lstatSync(gitDir).isDirectory() || linked(gitDir)) return false;
  for (const path of alternates) rmSync(path, { recursive: true, force: true });
  return true;
}

/**
 * Pushes a commit into the repository on this computer that the clone came from: a new branch,
 * never one of the person's and never forced, its objects checked on the way in. The server names
 * that repository, and it may be one an agent planted, while git run in a repository runs its hooks
 * and the programs its configuration names, here outside any sandbox. So git receives the push in a
 * folder of the worker's own, with the worker's configuration and no hooks, where only the objects
 * and the refs are the repository's.
 */
async function keepLocally(repo: string, source: string, tip: string, ref: string): Promise<void> {
  const target = commonDirOf(source);
  // Reads this one file, no file it includes, and starts nothing.
  const extension = (name: string) =>
    git(['config', '--file', join(target, 'config'), '--get', `extensions.${name}`], repo).then(
      (value) => value.trim().toLowerCase(),
      () => '',
    );
  const objects = (await extension('objectformat')) || 'sha1';
  const refs = (await extension('refstorage')) || 'files';
  if (!/^sha(1|256)$/.test(objects) || !/^(files|reftable)$/.test(refs)) {
    throw new Error(`${source} is in a format this worker does not know`);
  }
  // Beside the clone, where the agent's sandbox may not write.
  const own = mkdtempSync(join(dirname(repo), 'keep-'));
  try {
    writeFileSync(join(own, 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(
      join(own, 'config'),
      [
        '[core]',
        '\trepositoryformatversion = 1',
        '\tbare = true',
        `\thooksPath = ${GIT_NULL}`,
        '[transfer]',
        '\tfsckObjects = true',
        '[receive]',
        '\tautogc = false',
        // An older git refuses an extension it does not know, so only what is not its default.
        '[extensions]',
        ...(objects === 'sha1' ? [] : [`\tobjectFormat = ${objects}`]),
        ...(refs === 'files' ? [] : [`\trefStorage = ${refs}`]),
        '',
      ].join('\n'),
    );
    for (const name of ['objects', 'refs', ...(refs === 'reftable' ? ['reftable'] : [])]) {
      // A junction needs no privilege on Windows; elsewhere the type is ignored.
      symlinkSync(join(target, name), join(own, name), 'junction');
    }
    // Read only here, so copies do; a link among them could name any file of the person's.
    for (const name of ['packed-refs', 'shallow']) {
      const file = join(target, name);
      if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) copyFileSync(file, join(own, name));
    }
    const push = ['push', '--quiet', '--no-follow-tags', '--no-recurse-submodules', '--'];
    await git([...push, own, `${tip}:refs/heads/${ref}`], repo, { allow: 'file', timeout: 60_000 });
  } finally {
    rmSync(own, { recursive: true, force: true });
  }
}

/**
 * Where a repository on this computer keeps its objects and refs, found as `git clone` finds it
 * (`<path>/.git`, the path itself, `<path>.git`), a linked worktree's or a submodule's included.
 * Read as files: git is not run there.
 */
function commonDirOf(source: string): string {
  for (const path of [
    join(source, '.git'),
    source,
    join(`${source}.git`, '.git'),
    `${source}.git`,
  ]) {
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    let gitDir = path;
    if (stat.isFile()) {
      const named = /^gitdir: (.+?)\r?\n?$/.exec(readFileSync(path, 'utf8'))?.[1];
      if (named === undefined) continue;
      gitDir = resolve(dirname(path), named);
    }
    if (!existsSync(join(gitDir, 'HEAD'))) continue;
    const common = join(gitDir, 'commondir');
    return existsSync(common) ? resolve(gitDir, readFileSync(common, 'utf8').trim()) : gitDir;
  }
  throw new Error(`${source} is no longer a git repository`);
}

type Commits = { sha: string; subject: string }[];

/**
 * The commits a run leaves on the host: on a branch under agent/ that the agent pushed already, or
 * pushed now to `agent/run-<id>` through the proxy. Which branches there are, the host says, not
 * the clone's remote-tracking refs, which the agent can move without pushing.
 */
async function keepOnHost(
  repo: string,
  remote: NonNullable<Workspace['remote']>,
  tip: string,
  runId: string,
  commits: Commits,
): Promise<{ artifact: Artifact; failure?: string }> {
  const kept = (ref: string) => ({
    artifact: { kind: 'branch' as const, ref, meta: { commits, pushedTo: remote.url } },
  });
  const ref = `agent/run-${runId}`;
  const options = { allow: 'http:https', timeout: 60_000 };
  const auth = ['-c', `credential.helper=${remote.helper}`];
  try {
    const heads = await git(
      [...auth, 'ls-remote', '--heads', '--', remote.url, 'refs/heads/agent/*'],
      repo,
      options,
    );
    for (const line of heads.match(/^.+$/gm) ?? []) {
      const [sha = '', name = ''] = line.split('\t');
      // An unknown commit fails too: the host's branch is not one this clone pushed.
      const holds = await git(['merge-base', '--is-ancestor', tip, sha], repo).then(
        () => true,
        () => false,
      );
      if (holds) return kept(name.slice('refs/heads/'.length));
    }
    const push = ['push', '--quiet', '--no-follow-tags', '--no-recurse-submodules', '--'];
    await git(
      [...auth, '-c', 'transfer.fsckObjects=true', ...push, remote.url, `${tip}:refs/heads/${ref}`],
      repo,
      options,
    );
    return kept(ref);
  } catch (error) {
    return {
      artifact: { kind: 'branch', ref, meta: { commits, pushedTo: null } },
      failure: describe(error),
    };
  }
}

/** Removes the folder of a run, whatever the agent left in it, read-only folders included. */
export function removeWorkspace(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // A folder without write permission keeps its entries: the profile is one such folder.
    writable(Buffer.from(dir));
    rmSync(dir, { recursive: true, force: true });
  }
}

// In bytes: a name the agent gave need not be UTF-8, and one read as text would name nothing.
function writable(dir: Buffer): void {
  chmodSync(dir, 0o700);
  for (const entry of readdirSync(dir, { withFileTypes: true, encoding: 'buffer' })) {
    if (entry.isDirectory()) writable(Buffer.concat([dir, Buffer.from(sep), entry.name]));
  }
}

/** The commit of HEAD; nothing in a repository without commits, which has no HEAD yet. */
const head = (repo: string) =>
  git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], repo).then(
    (sha) => sha.trim(),
    () => undefined,
  );

// Git's own spelling of the null device: Git for Windows reads /dev/null as NUL, but cannot open
// \\.\nul, which is what Node calls it there.
const GIT_NULL = '/dev/null';

// The worker's own git runs outside the sandbox, on a repository the agent controls. So: never
// the person's credentials — no credential helper, no prompt, no ssh with their keys —
// and nothing of their configuration or the repository's that starts a program.
// An empty GIT_ASKPASS keeps git from running the askpass program the repository's config names
// when the proxy turns a password down. And git never fetches an object the clone lacks: a
// promisor remote's `uploadpack` is a command line.
const GIT_ENV = {
  // No Kerberos ticket of the person's, and an empty home (git below): git's HTTP reads their
  // ~/.netrc, and a server could name a clone on a host where either opens a repository only
  // they may read. Windows signs in as the person by itself (SSPI): nothing here stops it.
  KRB5CCNAME: 'FILE:/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: '',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: GIT_NULL,
  GIT_NO_LAZY_FETCH: '1',
};
const GIT_FLAGS = ['credential.helper=', 'core.fsmonitor=false', `core.hooksPath=${GIT_NULL}`];
type GitOptions = {
  signal?: AbortSignal;
  timeout?: number;
  allow?: string;
  create?: boolean;
  input?: Buffer;
  maxBuffer?: number;
  encoding?: BufferEncoding;
};

let emptyFolder: string | undefined;
/** A folder of the worker's own with nothing in it, for git's home. */
function emptyHome(): string {
  const folder = emptyFolder ?? mkdtempSync(join(tmpdir(), 'agentome-git-home-'));
  emptyFolder = folder;
  return folder;
}

/**
 * git by its absolute path on Windows, which looks for a program in the working directory first:
 * there, the clone, a git.exe of the repository's own would run as the worker. Nothing when Git
 * for Windows is not found; the name elsewhere, where the PATH alone is searched.
 */
function gitProgram(): string | undefined {
  const [program] = cliCommand('git', process.env);
  if (process.platform !== 'win32') return program;
  return win32.isAbsolute(program) ? program : undefined;
}

/**
 * `allow`: the transports git may use, none unless the call names them; never ssh, whose keys
 * are the person's. `create`: the call makes the repository (clone, init) rather than works in
 * the one at `cwd`.
 */
function git(args: string[], cwd: string, options: GitOptions = {}) {
  const { allow = '', create = false, input, ...run } = options;
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'));
  // In a clone, git is told where its repository is rather than left to find out. The agent may
  // write `.git/commondir`, which names the folder git takes the configuration, the objects and
  // the refs from: with one of its own there, the worker's copy of `.git/config` is not what git
  // reads. Without a ceiling, a repository that is not there yet is looked for in the folders
  // above.
  const own = join(cwd, '.git');
  const scope = {
    GIT_ALLOW_PROTOCOL: allow,
    ...(create ? { GIT_CEILING_DIRECTORIES: dirname(cwd) } : { GIT_DIR: own, GIT_COMMON_DIR: own }),
  };
  const home = emptyHome();
  const env = {
    ...Object.fromEntries(inherited),
    ...GIT_ENV,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    ...scope,
  };
  const flags = GIT_FLAGS.flatMap((setting) => ['-c', setting]);
  const command = args.find((arg, index) => !arg.startsWith('-') && args[index - 1] !== '-c');
  return new Promise<string>((resolve, reject) => {
    const program = gitProgram();
    if (program === undefined) {
      reject(
        new Error(
          'Git for Windows is not installed, or not on the PATH: install it and run the worker again.',
        ),
      );
      return;
    }
    const child = execFile(
      program,
      [...flags, ...args],
      { cwd, env, ...run },
      (error, stdout, stderr) => {
        if (error === null) resolve(stdout);
        // Git quotes what it cannot read, and in a repository the server named that may be a link to
        // any file of the person's: what went wrong there stays on the computer.
        else if (allow === 'file') {
          reject(
            new Error(
              `git ${command} failed. Run git fsck in the task's folder on its computer to see why.`,
            ),
          );
        } else reject(new Error(`git ${command} failed: ${stderr.trim() || error.message}`));
      },
    );
    if (input !== undefined) {
      // A git that stops before it has read it all says why in its own words above.
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(input);
    }
  });
}
