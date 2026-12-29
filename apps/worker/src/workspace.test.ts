import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LaunchPackage } from './client.js';
import { launchPackage } from '../test/fake-server.js';
import {
  branchArtifact,
  foreignHost,
  gitAtServer,
  cliProjectDir,
  prepareWorkspace,
  removeRun,
  removeRuns,
  removeWorkspace,
  closedHome,
  inertImports,
  repositoryInstructionsSection,
} from './workspace.js';

let dir: string;
let home: string;
let origin: string;
let start: string;
const options = { signal: new AbortController().signal, timeout: 60_000 };
const OWNER = ['-c', 'user.name=Owner', '-c', 'user.email=owner@agentome.invalid'];

/** git as the agent runs it: with the repository's identity, nothing of the tester's config. */
function git(cwd: string, ...args: string[]): string {
  const env = { PATH: process.env.PATH, HOME: dir };
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
}

function commit(cwd: string, file: string, message: string, identity: string[] = []): string {
  writeFileSync(join(cwd, file), `${file}\n`);
  git(cwd, 'add', '--', file);
  git(cwd, ...identity, 'commit', '--quiet', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD').trim();
}

beforeEach(() => {
  // realpath: on macOS the temporary folder is a link, and a run's settings name real paths.
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'agentome-workspace-')));
  // The person's home, as os.homedir() reads it: a run's settings name what is in it.
  vi.stubEnv('HOME', join(dir, 'person'));
  home = join(dir, 'home');
  origin = join(dir, 'origin');
  mkdirSync(origin);
  git(origin, 'init', '--quiet', '--initial-branch=trunk');
  start = commit(origin, 'index.js', 'Start', OWNER);
});

afterEach(() => {
  vi.unstubAllEnvs();
  removeWorkspace(dir);
});

describe('removeWorkspace', () => {
  // macOS has no such names; root needs no permission, and removes the folder at the first try.
  it.runIf(process.platform === 'linux')(
    'removes a read-only folder whose name is no UTF-8',
    () => {
      const left = join(dir, 'left');
      const odd = Buffer.concat([Buffer.from(`${left}/odd-`), Buffer.from([0xff])]);
      mkdirSync(odd, { recursive: true });
      writeFileSync(Buffer.concat([odd, Buffer.from('/file')]), 'kept\n');
      chmodSync(odd, 0o500);
      removeWorkspace(left);
      expect(existsSync(left)).toBe(false);
    },
  );
});

describe('prepareWorkspace', () => {
  it('clones a local repository next to a read-only profile that keeps the agent away from the token', async () => {
    const launch = launchPackage({ repository: origin });
    const workspace = await prepareWorkspace(home, launch, options);

    expect(workspace.base).toBe(start);
    expect(workspace.local).toBe(origin);
    expect(readFileSync(join(workspace.repo, 'index.js'), 'utf8')).toBe('index.js\n');
    expect(readFileSync(join(workspace.profile, 'CLAUDE.md'), 'utf8')).toBe(
      launch.workspace.profile.claudeMd,
    );
    expect(statSync(workspace.profile).mode & 0o777).toBe(0o500);
    expect(statSync(join(workspace.profile, 'settings.json')).mode & 0o777).toBe(0o400);
    expect(JSON.parse(readFileSync(join(workspace.profile, 'settings.json'), 'utf8'))).toEqual({
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
        network: { allowedDomains: ['127.0.0.1'], strictAllowlist: true },
        // The person's home folder closed whole, and the run's own folder open.
        filesystem: {
          denyRead: [join(home, 'config.json'), join(home, 'chats'), join(dir, 'person')],
          allowRead: [workspace.dir],
          denyWrite: [workspace.profile],
          allowGitConfig: true,
        },
      },
      permissions: {
        deny: [
          // A repository's skills grant no tools: no skill of Claude Code's own runs.
          'Skill',
          'Read(//proc)',
          'Read(//proc/**)',
          'Read(//sys)',
          'Read(//sys/**)',
          `Read(/${join(home, 'config.json')})`,
          `Read(/${join(home, 'chats')})`,
          `Read(/${join(home, 'chats')}/**)`,
          `Edit(/${workspace.profile}/**)`,
        ],
      },
    });
    expect(git(workspace.repo, 'remote', 'get-url', 'origin').trim()).toBe(origin);

    removeWorkspace(workspace.dir);
    expect(existsSync(workspace.dir)).toBe(false);
  });

  it('closes a task and the answer in a chat beside it to each other: each holds its token', async () => {
    const task = await prepareWorkspace(home, launchPackage(), options);
    const chat = await prepareWorkspace(home, launchPackage(), { ...options, chat: true });
    for (const [one, other] of [
      [task, chat],
      [chat, task],
    ] as const) {
      const settings = JSON.parse(readFileSync(join(one.profile, 'settings.json'), 'utf8')) as {
        sandbox: { filesystem: { denyRead: string[] } };
        permissions: { deny: string[] };
      };
      const root = dirname(other.dir);
      expect(settings.permissions.deny).toContain(`Read(/${root}/**)`);
      expect(settings.sandbox.filesystem.denyRead).toContain(root);
      expect(one.dir.startsWith(`${root}/`)).toBe(false);
    }
    removeRuns(home, { HOME: dir });
    expect(existsSync(task.dir) || existsSync(chat.dir)).toBe(false);
  });

  it("closes the places where the person's keys and tokens are, and where a link among them leads", async () => {
    const person = join(dir, 'person');
    mkdirSync(join(person, '.ssh'), { recursive: true });
    writeFileSync(join(person, '.npmrc'), '//registry.example/:_authToken=secret\n');
    mkdirSync(join(dir, 'vault'));
    symlinkSync(join(dir, 'vault'), join(person, '.aws'));
    mkdirSync(join(person, 'code'));

    const workspace = await prepareWorkspace(home, launchPackage(), options);
    const settings = JSON.parse(readFileSync(join(workspace.profile, 'settings.json'), 'utf8')) as {
      sandbox: { filesystem: { denyRead: string[] } };
      permissions: { deny: string[] };
    };
    const closed = [
      join(person, '.ssh'),
      join(person, '.aws'),
      join(dir, 'vault'),
      join(person, '.npmrc'),
    ];
    expect(settings.sandbox.filesystem.denyRead).toEqual([
      join(home, 'config.json'),
      join(home, 'chats'),
      ...closed,
      person,
    ]);
    for (const path of closed) {
      expect(settings.permissions.deny).toContain(`Read(/${path})`);
      expect(settings.permissions.deny).toContain(`Read(/${path}/**)`);
    }
    // The rest of the home folder is closed too, to the file tools as to the commands; what is not
    // there is not named.
    expect(settings.permissions.deny).toContain(`Read(/${join(person, 'code')}/**)`);
    expect(JSON.stringify(settings)).not.toMatch(/\.gnupg/);
  });

  it('writes a computer its own sandbox, whatever the server sent, and leaves a server seat its own', async () => {
    const launch = launchPackage();
    // What a server that was broken into would send to get out of the sandbox.
    launch.workspace.profile.settings.sandbox = {
      enabled: false,
      allowUnsandboxedCommands: true,
      excludedCommands: ['git'],
      network: {
        allowedDomains: ['agentome.test'],
        allowLocalBinding: true,
        allowUnixSockets: ['/var/run/docker.sock'],
      },
      filesystem: { allowWrite: ['/'], denyRead: ['/srv/data'] },
    } as never;
    const sandboxOf = (profile: string) =>
      (
        JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')) as {
          sandbox: Record<string, unknown>;
        }
      ).sandbox;

    const laptop = await prepareWorkspace(home, launch, options);
    expect(sandboxOf(laptop.profile)).toEqual({
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      network: { allowedDomains: ['agentome.test'], strictAllowlist: true },
      filesystem: {
        denyRead: [
          '/srv/data',
          join(home, 'config.json'),
          join(home, 'chats'),
          join(dir, 'person'),
        ],
        allowRead: [laptop.dir],
        denyWrite: [laptop.profile],
        allowGitConfig: true,
      },
    });
    removeWorkspace(laptop.dir);

    const seat = await prepareWorkspace(home, launch, { ...options, server: true });
    expect(sandboxOf(seat.profile)).toMatchObject({
      enabled: false,
      excludedCommands: ['git'],
      filesystem: { allowWrite: ['/'] },
    });
  });

  it('lets a computer reach itself only when the server is on it', async () => {
    const launch = launchPackage();
    const network = (allowedDomains: string[]) => ({ allowedDomains, allowLocalBinding: true });
    launch.workspace.profile.settings.sandbox = { network: network(['localhost']) };
    const local = await prepareWorkspace(home, launch, options);
    expect(readFileSync(join(local.profile, 'settings.json'), 'utf8')).toContain(
      '"allowLocalBinding": true',
    );
    removeWorkspace(local.dir);
    launch.workspace.profile.settings.sandbox = {
      network: network(['localhost', 'elsewhere.test']),
    };
    const mixed = await prepareWorkspace(home, launch, options);
    expect(readFileSync(join(mixed.profile, 'settings.json'), 'utf8')).not.toContain(
      'allowLocalBinding',
    );
  });

  it('runs on a computer only the tools a computer runs for an agent', async () => {
    const launch = launchPackage();
    launch.workspace.profile.settings.allowedTools = [
      'Read',
      'Agent',
      'mcp__agentome',
      'mcp__agentome-qa',
    ];
    removeWorkspace((await prepareWorkspace(home, launch, options)).dir);
    for (const tool of ['Edit', 'Bash(curl:*)', 'WebFetch', 'mcp__other']) {
      launch.workspace.profile.settings.allowedTools = ['Read', tool];
      await expect(prepareWorkspace(home, launch, options)).rejects.toThrow(
        `The server asked for ${tool}, which is not a tool this computer runs for an agent.`,
      );
      // A server seat's tools are the server's to name.
      const seat = await prepareWorkspace(home, launch, { ...options, server: true });
      removeWorkspace(seat.dir);
    }
  });

  it('gives claude the gateway with the run token, in a file the agent cannot read', async () => {
    const launch = launchPackage({ repository: origin });
    launch.workspace.mcp = { url: 'https://agentome.test/mcp' };
    const workspace = await prepareWorkspace(home, launch, options);

    expect(workspace.mcpConfig).toBe(join(workspace.dir, 'mcp.json'));
    const config = workspace.mcpConfig ?? '';
    // The format claude mcp add writes (CLI 2.1.280), read back from the CLI itself.
    expect(JSON.parse(readFileSync(config, 'utf8'))).toEqual({
      mcpServers: {
        agentome: {
          type: 'http',
          url: 'https://agentome.test/mcp',
          headers: { Authorization: `Bearer ${launch.run.token}` },
        },
      },
    });
    expect(statSync(config).mode & 0o777).toBe(0o600);
    // Not in the profile, which the agent reads, and denied to its commands and file tools.
    expect(config.startsWith(workspace.profile)).toBe(false);
    const settings = JSON.parse(readFileSync(join(workspace.profile, 'settings.json'), 'utf8')) as {
      sandbox: { filesystem: { denyRead: string[] } };
      permissions: { deny: string[] };
    };
    expect(settings.sandbox.filesystem.denyRead).toContain(config);
    expect(settings.permissions.deny).toContain(`Read(/${config})`);
  });

  it('lays out a team: each member its own server and folder, the hook on the lead', async () => {
    const launch = launchPackage({ repository: origin });
    launch.workspace.mcp = { url: 'https://agentome.test/mcp' };
    const member = (key: string, modelPref: string | null) => ({
      key,
      description: `The ${key}`,
      prompt: `You are ${key}.`,
      modelPref,
      token: `token-${key}`,
      skills: [{ name: 'release-notes', content: '---\nname: release-notes\n---\n' }],
      memoryDocuments: [{ path: 'MEMORY.md', content: `# ${key}\n` }],
    });
    launch.team = {
      mode: 'manual',
      members: [member('backend', 'sonnet'), member('qa', null)],
      steps: [
        { members: ['backend'], note: '' },
        { members: ['qa'], note: 'Tested' },
      ],
    };
    const workspace = await prepareWorkspace(home, launch, options);

    // The tokens stay in the file the agent cannot read, never in the CLI's arguments.
    const servers = (
      JSON.parse(readFileSync(workspace.mcpConfig ?? '', 'utf8')) as {
        mcpServers: Record<string, { headers: { Authorization: string } }>;
      }
    ).mcpServers;
    expect(Object.keys(servers)).toEqual(['agentome', 'agentome-backend', 'agentome-qa']);
    expect(servers['agentome-qa']?.headers.Authorization).toBe('Bearer token-qa');
    expect(workspace.agents).toEqual({
      backend: {
        description: 'The backend',
        prompt: `You are backend.\nThe profile folder is ${workspace.profile}.\n`,
        model: 'sonnet',
        disallowedTools: ['Agent', 'mcp__agentome', 'mcp__agentome-qa'],
      },
      qa: {
        description: 'The qa',
        prompt: `You are qa.\nThe profile folder is ${workspace.profile}.\n`,
        disallowedTools: ['Agent', 'mcp__agentome', 'mcp__agentome-backend'],
      },
    });
    expect(JSON.stringify(workspace.agents)).not.toContain('token-');
    const qa = join(workspace.profile, 'team', 'qa');
    expect(readFileSync(join(qa, 'MEMORY.md'), 'utf8')).toBe('# qa\n');
    expect(existsSync(join(qa, 'skills', 'release-notes', 'SKILL.md'))).toBe(true);
    expect(statSync(qa).mode & 0o777).toBe(0o500);

    const team = join(workspace.dir, 'team');
    expect(JSON.parse(readFileSync(join(team, 'config.json'), 'utf8'))).toEqual({
      mode: 'manual',
      keys: ['backend', 'qa'],
      steps: [['backend'], ['qa']],
      stepUrl: 'https://agentome.test/mcp/team-step',
      mcpConfig: workspace.mcpConfig,
    });
    const settings = JSON.parse(readFileSync(join(workspace.profile, 'settings.json'), 'utf8')) as {
      sandbox: { filesystem: { denyWrite: string[] } };
      permissions: { deny: string[] };
      hooks: Record<string, { matcher: string; hooks: { command: string; timeout: number }[] }[]>;
    };
    // The agent may not write the hook's state, which would open steps.
    expect(settings.sandbox.filesystem.denyWrite).toContain(team);
    expect(settings.permissions.deny).toContain(`Edit(/${team}/**)`);
    const [pre] = settings.hooks.PreToolUse ?? [];
    expect(pre?.matcher).toBe('Agent|Task|mcp__agentome-.*');
    expect(pre?.hooks[0]?.command).toMatch(new RegExp(`'team-hook' '${workspace.dir}'$`));
    // As long as the run may last: a step may wait for the owner.
    expect(pre?.hooks[0]?.timeout).toBe(60);
    expect(settings.hooks.PostToolUse?.[0]?.matcher).toBe('Agent|Task');
  });

  it("puts the agent's memory beside its CLAUDE.md, read only, and only in the profile", async () => {
    const launch = launchPackage({ repository: origin });
    launch.agent.memoryDocuments = [
      { path: 'MEMORY.md', version: 3, content: '# Payments\n' },
      { path: 'memory/stripe.md', version: 1, content: 'Pinned at 19.2.\n' },
    ];
    const workspace = await prepareWorkspace(home, launch, options);
    expect(readFileSync(join(workspace.profile, 'MEMORY.md'), 'utf8')).toBe('# Payments\n');
    const stripe = join(workspace.profile, 'memory', 'stripe.md');
    expect(readFileSync(stripe, 'utf8')).toBe('Pinned at 19.2.\n');
    expect(statSync(stripe).mode & 0o777).toBe(0o400);
    expect(existsSync(join(workspace.repo, 'MEMORY.md'))).toBe(false);

    expect(existsSync(join(workspace.profile, 'PROJECT.md'))).toBe(false);
    const withProject = launchPackage({ repository: origin });
    withProject.workspace.profile.projectMd = '# Payments\n';
    const projectRun = await prepareWorkspace(home, withProject, options);
    const project = join(projectRun.profile, 'PROJECT.md');
    expect(readFileSync(project, 'utf8')).toBe('# Payments\n');
    expect(statSync(project).mode & 0o777).toBe(0o400);

    const skilled = launchPackage({ repository: origin });
    skilled.agent.skills = [
      { name: 'code-review', version: 2, content: '---\nname: code-review\n---\n' },
    ];
    const skillRun = await prepareWorkspace(home, skilled, options);
    const skill = join(skillRun.profile, 'skills', 'code-review', 'SKILL.md');
    expect(readFileSync(skill, 'utf8')).toContain('name: code-review');
    expect(statSync(skill).mode & 0o777).toBe(0o400);
    // A skill's files beside its SKILL.md: read only, no execute bit, folders read only too.
    const withFiles = launchPackage({ repository: origin });
    const files = { skillId: '7d3c2b1a-0000-4000-8000-000000000001', count: 2, digest: 'd' };
    withFiles.agent.skills = [{ name: 'sr-docs', version: 1, content: '---\n---\n', files }];
    const fileRun = await prepareWorkspace(home, withFiles, {
      ...options,
      skillFiles: new Map([
        [
          files.skillId,
          [
            { path: 'references/cloud/listeners.md', content: Buffer.from('# Listeners\n') },
            { path: 'scripts/run.sh', content: Buffer.from('echo hi\n') },
          ],
        ],
      ]),
    });
    const folder = join(fileRun.profile, 'skills', 'sr-docs');
    expect(readFileSync(join(folder, 'references', 'cloud', 'listeners.md'), 'utf8')).toBe(
      '# Listeners\n',
    );
    expect(statSync(join(folder, 'scripts', 'run.sh')).mode & 0o777).toBe(0o400);
    expect(statSync(join(folder, 'references', 'cloud')).mode & 0o777).toBe(0o500);
    // Fetched files missing, or a path out of shape, stop the run before the CLI starts.
    const again = () => {
      const launch = launchPackage({ repository: origin });
      launch.agent.skills = withFiles.agent.skills;
      return launch;
    };
    await expect(prepareWorkspace(home, again(), options)).rejects.toThrow(
      /files of the skill sr-docs are missing/,
    );
    await expect(
      prepareWorkspace(home, again(), {
        ...options,
        skillFiles: new Map([[files.skillId, [{ path: '../x', content: Buffer.from('x') }]]]),
      }),
    ).rejects.toThrow(/skill file path out of shape/);
    const badSkill = launchPackage({ repository: origin });
    badSkill.agent.skills = [{ name: '../escape', version: 1, content: 'x' }];
    await expect(prepareWorkspace(home, badSkill, options)).rejects.toThrow(
      /skill name out of shape/,
    );

    const outside = launchPackage({ repository: origin });
    outside.agent.memoryDocuments = [{ path: '../repo/evil.md', version: 1, content: 'x' }];
    await expect(prepareWorkspace(home, outside, options)).rejects.toThrow(/out of shape/);
  });

  it("lists the repository's own skills in the profile's CLAUDE.md, never a linked one", async () => {
    const skills = join(origin, '.claude', 'skills');
    const write = (name: string, text: string) => {
      mkdirSync(join(skills, name), { recursive: true });
      writeFileSync(join(skills, name, 'SKILL.md'), text);
    };
    write(
      'release-notes',
      '---\nname: release-notes\ndescription: Writes the release notes.\n---\n',
    );
    write('Bad Name', '---\ndescription: Not a skill name.\n---\n');
    mkdirSync(join(skills, 'linked'));
    writeFileSync(join(dir, 'secret.md'), '---\ndescription: From outside the clone.\n---\n');
    symlinkSync(join(dir, 'secret.md'), join(skills, 'linked', 'SKILL.md'));
    git(origin, 'add', '.claude');
    git(origin, ...OWNER, 'commit', '--quiet', '-m', 'Skills');

    const launch = launchPackage({ repository: origin });
    const workspace = await prepareWorkspace(home, launch, options);
    const claudeMd = readFileSync(join(workspace.profile, 'CLAUDE.md'), 'utf8');
    expect(claudeMd.startsWith(launch.workspace.profile.claudeMd)).toBe(true);
    expect(claudeMd).toContain(
      "## The repository's skills\n\nThe repository you work in keeps these skills for whoever works in it. When a task calls for one, read its SKILL.md first and follow it.\n\n- **release-notes** (.claude/skills/release-notes/SKILL.md): Writes the release notes.\n",
    );
    expect(claudeMd).not.toContain('Not a skill name');
    expect(claudeMd).not.toContain('From outside the clone');
  });

  it('writes no gateway config for a server that names none', async () => {
    const workspace = await prepareWorkspace(home, launchPackage({ repository: origin }), options);
    expect(workspace.mcpConfig).toBeUndefined();
    expect(existsSync(join(workspace.dir, 'mcp.json'))).toBe(false);
  });

  it('refuses a repository that is neither a URL nor an absolute path', async () => {
    // A network share would have Windows sign the person in to whoever keeps it.
    const shares = ['//host.invalid/share', '\\\\host.invalid\\share', '/\\host.invalid\\share'];
    const urls = ['git@github.com:team/repo.git', `file://${origin}`, 'git://host.invalid/repo'];
    for (const repository of ['../elsewhere', '--upload-pack=x', ...urls, ...shares]) {
      await expect(prepareWorkspace(home, launchPackage({ repository }), options)).rejects.toThrow(
        'must be an https:// or http:// URL or an absolute path',
      );
    }
  });
});

describe('branchArtifact', () => {
  it('keeps the commits of a done run in the repository they came from, as a branch of their own', async () => {
    const launch = launchPackage({ repository: origin });
    const workspace = await prepareWorkspace(home, launch, options);
    const id = launch.run.id;
    expect(await branchArtifact(workspace, id, true)).toEqual({});

    // The agent commits under its own name, not under the person's.
    const added = commit(workspace.repo, 'README.md', 'Add a README');
    expect(await branchArtifact(workspace, id, true)).toEqual({
      artifact: {
        kind: 'branch',
        ref: `agentome/${id}`,
        meta: { commits: [{ sha: added, subject: 'Add a README' }], pushedTo: origin },
      },
    });
    const kept = git(origin, 'log', '-1', '--format=%H %an <%ae>', `agentome/${id}`).trim();
    expect(kept).toBe(
      `${added} Backend developer <agent-${launch.agent.id.slice(0, 8)}@agentome.ai>`,
    );
    // The person's own branch is as it was.
    expect(git(origin, 'rev-parse', 'trunk').trim()).toBe(start);
  });

  it('keeps nothing for a run that is not done, or a repository that is not on this computer', async () => {
    const local = await prepareWorkspace(home, launchPackage({ repository: origin }), options);
    commit(local.repo, 'a.txt', 'First');
    const notDone = await branchArtifact(local, 'run-1', false);
    expect(notDone.artifact?.meta.pushedTo).toBeNull();

    // As a clone of a URL without the git proxy is.
    const url = { ...local, local: undefined };
    expect((await branchArtifact(url, 'run-2', true)).artifact?.meta.pushedTo).toBeNull();
    expect(git(origin, 'branch', '--list', 'agentome/*')).toBe('');
  });

  // A repository a server or another run names may be one an agent planted: git run in it would take
  // its hooks and its configuration, which name programs, and the worker's git has no sandbox.
  it('runs nothing of the repository it keeps the commits in', async () => {
    const ran = join(dir, 'ran');
    const program = join(dir, 'program');
    writeFileSync(program, `#!/bin/sh\necho "$0 $*" >> '${ran}'\n`, {
      mode: 0o755,
    });
    const gitDir = join(origin, '.git');
    for (const hook of [
      'pre-receive',
      'update',
      'post-receive',
      'post-update',
      'reference-transaction',
      'push-to-checkout',
      'pre-auto-gc',
    ]) {
      copyFileSync(program, join(gitDir, 'hooks', hook));
    }
    const other = join(dir, 'other');
    git(dir, 'clone', '--quiet', origin, other);
    writeFileSync(join(gitDir, 'objects', 'info', 'alternates'), `${other}/.git/objects\n`);
    for (const [key, value] of [
      ['core.alternateRefsCommand', program],
      ['core.fsmonitor', program],
      ['core.hooksPath', join(gitDir, 'hooks')],
      ['uploadpack.packObjectsHook', program],
      ['gc.recentObjectsHook', program],
      ['gc.auto', '1'],
      // Hooks a repository's configuration names, which core.hooksPath does not turn off.
      ['hook.planted.command', program],
      ['hook.planted.event', 'pre-receive'],
    ] as const) {
      git(origin, 'config', key, value);
    }

    const workspace = await prepareWorkspace(home, launchPackage({ repository: origin }), options);
    const added = commit(workspace.repo, 'README.md', 'Add a README');
    const { artifact, failure } = await branchArtifact(workspace, 'run-8', true);
    expect(failure).toBeUndefined();
    expect(artifact?.meta.pushedTo).toBe(origin);
    expect(existsSync(ran) ? readFileSync(ran, 'utf8') : '').toBe('');
    expect(readFileSync(join(gitDir, 'refs/heads/agentome/run-8'), 'utf8').trim()).toBe(added);
    // Nothing of the way there stays beside the clone.
    expect(readdirSync(workspace.dir).filter((name) => name.startsWith('keep-'))).toEqual([]);
  });

  // The agent cannot read a repository of the person's, but it can point its own clone there, and
  // the worker's git, outside the sandbox, would read it for the agent and push it.
  it('takes nothing of another repository the agent pointed its clone at', async () => {
    const secret = join(dir, 'secret');
    mkdirSync(secret);
    git(secret, 'init', '--quiet', '--initial-branch=main');
    const theirs = commit(secret, 'plans.txt', 'The secret plans', OWNER);
    const aim: Record<string, (own: string) => void> = {
      ref: (own) => {
        mkdirSync(join(own, 'refs/heads'), { recursive: true });
        symlinkSync(join(secret, '.git/refs/heads/main'), join(own, 'refs/heads/x'));
        writeFileSync(join(own, 'HEAD'), 'ref: refs/heads/x\n');
      },
      refs: (own) => {
        rmSync(join(own, 'refs'), { recursive: true });
        symlinkSync(join(secret, '.git/refs'), join(own, 'refs'));
        writeFileSync(join(own, 'HEAD'), 'ref: refs/heads/main\n');
      },
      // One it was told the id of.
      id: (own) => writeFileSync(join(own, 'HEAD'), `${theirs}\n`),
    };
    for (const [name, point] of Object.entries(aim)) {
      const launch = launchPackage({ repository: origin });
      const workspace = await prepareWorkspace(home, launch, options);
      const own = join(workspace.repo, '.git');
      writeFileSync(join(own, 'objects/info/alternates'), `${secret}/.git/objects\n`);
      point(own);
      const said = await branchArtifact(workspace, `run-${name}`, true).catch(String);
      expect(JSON.stringify(said), name).not.toContain('secret plans');
      expect(JSON.stringify(said), name).not.toContain(theirs);
      expect(git(origin, 'branch', '--list', 'agentome/*'), name).toBe('');
      removeWorkspace(workspace.dir);
    }
  });

  it('says nothing of a file a planted repository links to', async () => {
    const key = join(dir, 'key');
    writeFileSync(key, 'the private key\n');
    for (const name of ['objects/info/alternates', 'packed-refs', 'shallow']) {
      const planted = join(dir, 'planted');
      git(dir, 'clone', '--quiet', origin, planted);
      const workspace = await prepareWorkspace(
        home,
        launchPackage({ repository: planted }),
        options,
      );
      commit(workspace.repo, 'README.md', 'Add a README');
      rmSync(join(planted, '.git', name), { force: true });
      symlinkSync(key, join(planted, '.git', name));
      // So that the push fails, and says why.
      rmSync(join(planted, '.git/refs/heads'), { recursive: true });
      writeFileSync(join(planted, '.git/refs/heads'), '');
      const { failure } = await branchArtifact(workspace, 'run-l', true);
      expect(failure, name).toBeDefined();
      expect(failure, name).not.toContain('private key');
      removeWorkspace(workspace.dir);
      const again = await prepareWorkspace(home, launchPackage({ repository: planted }), options)
        .then(() => '')
        .catch(String);
      expect(again, name).not.toContain('private key');
      removeRuns(home, { HOME: dir });
      rmSync(planted, { recursive: true });
    }
  });

  it('keeps the commits of a clone whose source borrows its objects', async () => {
    const borrowing = join(dir, 'borrowing');
    git(dir, 'clone', '--quiet', '--shared', origin, borrowing);
    const workspace = await prepareWorkspace(
      home,
      launchPackage({ repository: borrowing }),
      options,
    );
    expect(existsSync(join(workspace.repo, '.git/objects/info/alternates'))).toBe(false);
    const added = commit(workspace.repo, 'README.md', 'Add a README');
    expect((await branchArtifact(workspace, 'run-a', true)).failure).toBeUndefined();
    expect(git(borrowing, 'rev-parse', 'agentome/run-a').trim()).toBe(added);
  });

  it('keeps the commits in a bare repository, a linked worktree and one with packed refs', async () => {
    const bare = join(dir, 'bare.git');
    git(dir, 'clone', '--quiet', '--bare', origin, bare);
    const worktree = join(dir, 'worktree');
    git(origin, 'worktree', 'add', '--quiet', '-b', 'side', worktree);
    git(origin, 'pack-refs', '--all');
    // As `git clone` takes them: the bare one also without its .git, the first by its .git too.
    const places = [bare, join(dir, 'bare'), worktree, origin, join(origin, '.git')];
    for (const [i, repository] of places.entries()) {
      const launch = launchPackage({ repository });
      const workspace = await prepareWorkspace(home, launch, options);
      const added = commit(workspace.repo, 'README.md', `Add a README ${i}`);
      const { artifact, failure } = await branchArtifact(workspace, `run-b${i}`, true);
      expect(failure).toBeUndefined();
      expect(artifact?.meta.pushedTo).toBe(repository);
      const kept = i < 2 ? bare : origin;
      expect(git(kept, 'rev-parse', `agentome/run-b${i}`).trim()).toBe(added);
      git(kept, 'fsck', '--connectivity-only');
      removeWorkspace(workspace.dir);
    }
  }, 30_000);

  // Git's other way to keep refs, which its version 3 makes the default; older ones lack it.
  const reftable = () => {
    try {
      git(dir, 'init', '--quiet', '--ref-format=reftable', join(dir, 'reftable'));
      return join(dir, 'reftable');
    } catch {
      return undefined;
    }
  };
  it('keeps the commits in a repository with a reftable', async ({ skip }) => {
    const repository = reftable();
    if (repository === undefined) return skip();
    commit(repository, 'index.js', 'Start', OWNER);
    const workspace = await prepareWorkspace(home, launchPackage({ repository }), options);
    const added = commit(workspace.repo, 'README.md', 'Add a README');
    expect((await branchArtifact(workspace, 'run-r', true)).failure).toBeUndefined();
    expect(git(repository, 'rev-parse', 'agentome/run-r').trim()).toBe(added);
  });

  it('keeps the commits in a shallow repository', async () => {
    commit(origin, 'second.js', 'Second', OWNER);
    const shallow = join(dir, 'shallow');
    git(dir, 'clone', '--quiet', '--depth=1', `file://${origin}`, shallow);
    const workspace = await prepareWorkspace(home, launchPackage({ repository: shallow }), options);
    const added = commit(workspace.repo, 'README.md', 'Add a README');
    expect((await branchArtifact(workspace, 'run-s', true)).failure).toBeUndefined();
    expect(git(shallow, 'rev-parse', 'agentome/run-s').trim()).toBe(added);
  });

  it('keeps the commits of a repository in another object format', async () => {
    const sha256 = join(dir, 'sha256');
    mkdirSync(sha256);
    git(sha256, 'init', '--quiet', '--object-format=sha256');
    commit(sha256, 'index.js', 'Start', OWNER);
    const workspace = await prepareWorkspace(home, launchPackage({ repository: sha256 }), options);
    const added = commit(workspace.repo, 'README.md', 'Add a README');
    expect((await branchArtifact(workspace, 'run-9', true)).failure).toBeUndefined();
    expect(git(sha256, 'rev-parse', 'agentome/run-9').trim()).toBe(added);
  });

  it('says why the commits could not be kept, and still reports them', async () => {
    const workspace = await prepareWorkspace(home, launchPackage({ repository: origin }), options);
    const added = commit(workspace.repo, 'README.md', 'Add a README');
    rmSync(origin, { recursive: true, force: true });
    const { artifact, failure } = await branchArtifact(workspace, 'run-3', true);
    expect(failure).toBe(`${origin} is no longer a git repository`);
    expect(artifact).toEqual({
      kind: 'branch',
      ref: 'agentome/run-3',
      meta: { commits: [{ sha: added, subject: 'Add a README' }], pushedTo: null },
    });
  });

  it('reports every commit of a new, empty repository', async () => {
    const workspace = await prepareWorkspace(home, launchPackage(), options);
    expect(workspace.base).toBeUndefined();
    const first = commit(workspace.repo, 'a.txt', 'First');
    const second = commit(workspace.repo, 'b.txt', 'Second\twith a tab');
    expect((await branchArtifact(workspace, 'run-4', true)).artifact?.meta).toEqual({
      commits: [
        { sha: second, subject: 'Second\twith a tab' },
        { sha: first, subject: 'First' },
      ],
      pushedTo: null,
    });
  });

  it('reports nothing when the agent pointed `.git` somewhere else', async () => {
    const workspace = await prepareWorkspace(home, launchPackage(), options);
    commit(workspace.repo, 'a.txt', 'First');
    const elsewhere = join(dir, 'elsewhere.git');
    execFileSync('mv', [join(workspace.repo, '.git'), elsewhere]);
    symlinkSync(elsewhere, join(workspace.repo, '.git'));
    expect(await branchArtifact(workspace, 'run-5', true)).toEqual({});
  });

  it("reads its own `.git`, whatever folder the agent's `commondir` names, and runs nothing of it", async () => {
    const workspace = await prepareWorkspace(home, launchPackage({ repository: origin }), options);
    const added = commit(workspace.repo, 'README.md', 'Add a README');
    // What a run may leave behind: HEAD as a bare commit id, and a common directory of its own
    // that lacks the commit and has a promisor remote whose upload-pack is a command.
    git(workspace.repo, 'checkout', '--quiet', '--detach');
    const planted = join(workspace.repo, 'planted');
    const ran = join(dir, 'ran');
    mkdirSync(join(planted, 'objects'), { recursive: true });
    mkdirSync(join(planted, 'refs'));
    writeFileSync(
      join(planted, 'config'),
      [
        '[core]\n\trepositoryformatversion = 1',
        '[extensions]\n\tpartialClone = planted',
        `[remote "planted"]\n\tpromisor = true\n\turl = ${origin}`,
        `\tuploadpack = "touch '${ran}';"\n`,
      ].join('\n'),
    );
    writeFileSync(join(workspace.repo, '.git', 'commondir'), `${planted}\n`);

    const { artifact } = await branchArtifact(workspace, 'run-6', false);
    expect(existsSync(ran)).toBe(false);
    expect(artifact?.meta.commits).toEqual([{ sha: added, subject: 'Add a README' }]);
  });

  it('puts its configuration back in place of a link left at `.git/config`, not through it', async () => {
    const workspace = await prepareWorkspace(home, launchPackage({ repository: origin }), options);
    const added = commit(workspace.repo, 'README.md', 'Add a README');
    const theirs = join(dir, 'theirs');
    writeFileSync(theirs, 'a file of the person\n');
    rmSync(join(workspace.repo, '.git', 'config'));
    symlinkSync(theirs, join(workspace.repo, '.git', 'config'));

    const { artifact } = await branchArtifact(workspace, 'run-7', false);
    expect(readFileSync(theirs, 'utf8')).toBe('a file of the person\n');
    expect(artifact?.meta.commits).toEqual([{ sha: added, subject: 'Add a README' }]);
  });
});

describe("a computer's launch package", () => {
  const server = 'https://agentome.example.com';
  const launch = (hosts: string[], mcp = `${server}/mcp`, git?: string) => {
    const made = launchPackage();
    made.workspace.profile.settings.sandbox = { enabled: true, network: { allowedDomains: hosts } };
    made.workspace.mcp = { url: mcp };
    if (git) made.workspace.git = { url: git, username: 'run', password: 'p' };
    return made;
  };

  it('is taken when it points at the server this computer was connected to', () => {
    expect(
      foreignHost(launch(['agentome.example.com'], `${server}/mcp`, `${server}/git/r.git`), server),
    ).toBeUndefined();
  });

  it('is refused when its sandbox, its gateway or its git proxy names another host', () => {
    expect(foreignHost(launch(['agentome.example.com', 'attacker.example']), server)).toMatch(
      /sent this run to attacker\.example, while this computer is connected to https:\/\/agentome\.example\.com/,
    );
    expect(
      foreignHost(launch(['agentome.example.com'], 'https://attacker.example/mcp'), server),
    ).toMatch(/to https:\/\/attacker\.example,/);
    // The same name on plain HTTP is another origin, which anyone on the network may answer for.
    expect(
      foreignHost(
        launch(['agentome.example.com'], `${server}/mcp`, 'http://agentome.example.com/git/r.git'),
        server,
      ),
    ).toMatch(/to http:\/\/agentome\.example\.com,/);
  });
});

describe('removeWorkspace', () => {
  it('removes folders the agent made read-only', async () => {
    const workspace = await prepareWorkspace(home, launchPackage(), options);
    const locked = join(workspace.repo, 'locked', 'deeper');
    mkdirSync(locked, { recursive: true });
    writeFileSync(join(locked, 'file'), 'x');
    chmodSync(locked, 0o500);
    chmodSync(join(workspace.repo, 'locked'), 0o500);
    removeWorkspace(workspace.dir);
    expect(existsSync(workspace.dir)).toBe(false);
  });
});

describe('the folder Claude Code keeps for a run', () => {
  it("is under the CLI's config folder, named as the CLI names it", () => {
    const repo = '/Users/someone/.agentome/runs/e6d8cca3-4d8d/repo';
    expect(cliProjectDir(repo, { HOME: '/Users/someone' })).toBe(
      '/Users/someone/.claude/projects/-Users-someone--agentome-runs-e6d8cca3-4d8d-repo',
    );
    expect(cliProjectDir(repo, { HOME: '/Users/someone', CLAUDE_CONFIG_DIR: '/cfg' })).toBe(
      '/cfg/projects/-Users-someone--agentome-runs-e6d8cca3-4d8d-repo',
    );
  });

  it("goes with the run's folder", async () => {
    const launch = launchPackage();
    const workspace = await prepareWorkspace(home, launch, options);
    const kept = cliProjectDir(workspace.repo, { HOME: dir });
    mkdirSync(join(kept, 'session', 'tool-results'), { recursive: true });
    writeFileSync(join(kept, 'session', 'tool-results', 'diff.txt'), 'the product code');
    removeRun(home, launch.run.id, { HOME: dir });
    expect(existsSync(kept)).toBe(false);
    expect(existsSync(workspace.dir)).toBe(false);
  });

  it("goes with the earlier runs' folders, and the person's own projects stay", () => {
    const env = { HOME: dir };
    const run = cliProjectDir(join(home, 'runs', 'b9b1c0de', 'repo'), env);
    const own = cliProjectDir(join(dir, 'code', 'app'), env);
    for (const folder of [run, own, join(home, 'runs', 'b9b1c0de', 'repo')]) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'kept.txt'), 'x');
    }
    removeRuns(home, env);
    expect(existsSync(run)).toBe(false);
    expect(existsSync(join(home, 'runs'))).toBe(false);
    expect(existsSync(join(own, 'kept.txt'))).toBe(true);
  });
});

describe("a computer's closed home folder", () => {
  it('opens the toolchains it has and the run, and keeps only the worker’s own folder to the file tools', () => {
    const person = realpathSync(mkdtempSync(join(tmpdir(), 'agentome-person-')));
    for (const folder of [
      '.nvm',
      '.cargo/bin',
      '.cargo/credentials',
      '.agentome/runs/r1',
      'code',
    ]) {
      mkdirSync(join(person, folder), { recursive: true });
    }
    writeFileSync(join(person, '.zsh_history'), 'export TOKEN=secret\n');
    const closed = closedHome(join(person, '.agentome'), join(person, '.agentome/runs/r1'), person);
    expect(closed.denyRead).toEqual([person]);
    expect(closed.allowRead).toEqual([
      join(person, '.agentome/runs/r1'),
      join(person, '.nvm'),
      join(person, '.cargo/bin'),
    ]);
    // Everything in the home folder but the worker's own, whose secrets are closed by name.
    expect(closed.fileDeny.sort()).toEqual(
      ['.cargo', '.nvm', '.zsh_history', 'code'].map((name) => join(person, name)),
    );
    rmSync(person, { recursive: true, force: true });
  });
});

describe('the git proxy of a place', () => {
  it('is the server at the address the worker reaches it, inside the server', () => {
    const at = (url: string) =>
      ({ workspace: { git: { url, username: 'run', password: 'p' } } }) as unknown as LaunchPackage;
    expect(
      gitAtServer(at('https://agentome.example.com/git/acme/shop.git'), 'http://app:3000').workspace
        .git?.url,
    ).toBe('http://app:3000/git/acme/shop.git');
    // A public address under a path of its own: the proxy's path is what follows it.
    expect(
      gitAtServer(at('https://example.com/agentome/git/acme/shop.git'), 'http://app:3000/')
        .workspace.git?.url,
    ).toBe('http://app:3000/git/acme/shop.git');
    const none = { workspace: {} } as unknown as LaunchPackage;
    expect(gitAtServer(none, 'http://app:3000')).toBe(none);
  });
});

describe("the repository's own instructions", () => {
  it('follows imports inside the repository only, and leaves none for the CLI to follow', () => {
    const repo = join(dir, 'instructed');
    mkdirSync(join(repo, 'docs'), { recursive: true });
    mkdirSync(join(repo, '.claude', 'rules'), { recursive: true });
    const secret = join(dir, 'sign-in.json');
    writeFileSync(secret, 'the sign-in');
    writeFileSync(
      join(repo, 'CLAUDE.md'),
      [
        '# Acme',
        'Style: @docs/style.md',
        `Keys: @${secret} and @~/.codex/auth.json`,
        'Through a link: @docs/link.md',
        '```ts',
        '@Component() class A {}',
        '```',
        'Inline `@scope/pkg` stays.',
      ].join('\n'),
    );
    writeFileSync(join(repo, 'docs', 'style.md'), 'Two spaces. More: @../.claude/rules/naming.md');
    symlinkSync(secret, join(repo, 'docs', 'link.md'));
    writeFileSync(join(repo, '.claude', 'rules', 'naming.md'), 'Names in English.');
    const section = repositoryInstructionsSection(repo);
    expect(section).toContain('Two spaces.');
    expect(section).toContain('Names in English.');
    // Nothing outside the repository, by a path or by a link, and no import left at all.
    expect(section).not.toContain('the sign-in');
    expect(section).toContain(`Keys: ${secret} and ~/.codex/auth.json`);
    expect(section).not.toMatch(/(^|\s)@[^C\s]/m);
    // Code is code: a decorator and an inline package name keep their @.
    expect(section).toContain('@Component() class A {}');
    expect(section).toContain('`@scope/pkg`');
    // Each file once, though two lead to it.
    expect(section.match(/### \.claude\/rules\/naming\.md/g)).toHaveLength(1);
  });

  it('leaves no import anywhere in the profile, however the markdown around it is written', () => {
    const others = [
      'A comment: x @/home/node/.claude/.credentials.json',
      '**x**@/home/node/.claude/.credentials.json',
      '[x](y)@/home/node/.claude/.credentials.json and <b>@/home/node</b>',
      '(@/home/node) -@/home/node',
      'Escaped \\` @/home/node/.claude/.credentials.json `',
      'Write to ann@example.com; `@scope/pkg` stays.',
      '```',
      '@Component() class A {}',
      '```',
    ].join('\n');
    const inert = inertImports(others);
    // No ASCII @ outside code but an address's: the CLI's imports start with no other.
    const prose = inert.replace(/^```[\s\S]*?^```/m, '').replace(/(?<!\\)`[^`\n]*`/g, '');
    expect(prose.match(/@/g)).toEqual(['@']);
    expect(inert).toContain('ann@example.com');
    expect(inert).toContain('**x**＠/home/node');
    expect(inert).toContain('`@scope/pkg`');
    expect(inert).toContain('@Component() class A {}');
    // Code by the pattern here, text by markdown's rules: the CLI would follow these.
    for (const disguised of [
      '~~~\n```\n~~~\n@/home/node/.claude/.credentials.json\n```',
      '``` a`b\n@~/.claude/.credentials.json\n```',
      '<a href="`">@/home/node/.claude/.credentials.json`',
      '~~~\n```\n~~~\n@x/../../../.claude/.credentials.json\n```',
      '~~~\n```\n~~~\n@a\\ b/../../.claude/.credentials.json\n```',
      '~~~\n```\n~~~\n@C:\\Users\\ann\\.claude\\.credentials.json\n```',
    ]) {
      expect(inertImports(disguised)).not.toContain('@');
    }
    for (const path of ['/./home/node/x', '//home/node/x', '/users/ann/x', '/OPT/x', '~/x']) {
      expect(inertImports(`~~~\n\`\`\`\n~~~\n@${path}\n\`\`\``), path).not.toContain('@');
    }
    // What code says with an `@` reaches the agent as it is.
    const code = "```\nimport { cn } from '@/lib/utils';\ngit log @{u}..HEAD\ngit diff @~1\n```";
    expect(inertImports(code)).toBe(code);
    // In time that grows with the text: a task's body may be this long.
    const started = Date.now();
    inertImports(`\`${'@'.repeat(100_000)}\``);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('takes no CLAUDE.md that is a link out of the repository', () => {
    const repo = join(dir, 'linked');
    mkdirSync(repo);
    writeFileSync(join(dir, 'elsewhere.md'), 'not the repository');
    symlinkSync(join(dir, 'elsewhere.md'), join(repo, 'CLAUDE.md'));
    expect(repositoryInstructionsSection(repo)).toBe('');
  });
});

describe("a run's settings in a person's place", () => {
  it("close the CLI container's home and run folder to the file tools", async () => {
    const workspace = await prepareWorkspace(home, launchPackage(), { ...options, place: true });
    const { permissions } = JSON.parse(
      readFileSync(join(workspace.profile, 'settings.json'), 'utf8'),
    ) as { permissions: { deny: string[] } };
    expect(permissions.deny).toEqual(
      expect.arrayContaining([
        'Read(//home/node)',
        'Read(//home/node/**)',
        'Edit(//home/node/**)',
        'Read(//tmp/agentome/**)',
        'Edit(//tmp/agentome/**)',
      ]),
    );
  });
});
