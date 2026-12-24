import { PROPOSE_INSTRUCTIONS } from '@agentome/shared';
import { type ChangeEvent, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, asApiError } from '../api';
import { useAgents } from '../agents/agents-data';
import { Button } from '../ui/button';
import * as D from '../ui/dialog';
import { FormError } from '../ui/field';
import type { TeamSummary } from './teams-data';

// Import a team from a file another Agentome exported: its agents are made with their skills
// and tool policies, then the team around them. The file is read here first, so the person sees
// the agents and what they are allowed to do without asking before anything is made.

type TeamFile = {
  format: 'agentome/team@1';
  team: { name: string; mode: 'auto' | 'manual'; steps: unknown[] };
  agents: {
    name: string;
    roleTitle: string;
    skills: { content?: string }[];
    tools: { name: string; policy: 'allow' | 'ask' | 'deny' }[];
    mcpServers: { name: string }[];
  }[];
};

type Imported = { team: TeamSummary; missingServers: string[] };

const skillName = (skill: { content?: string }) =>
  /^name:\s*(.+)$/m.exec(skill.content ?? '')?.[1]?.trim() ?? 'skill';

async function read(file: File): Promise<TeamFile> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new Error(`${file.name} isn't JSON. Pick the .team.json file of a team.`);
  }
  const candidate = parsed as Partial<TeamFile> | null;
  if (
    !candidate ||
    candidate.format !== 'agentome/team@1' ||
    typeof candidate.team?.name !== 'string' ||
    !Array.isArray(candidate.agents) ||
    candidate.agents.length === 0
  ) {
    throw new Error(`${file.name} isn't a team file. Pick the .team.json file of a team.`);
  }
  return candidate as TeamFile;
}

export function ImportTeamDialog() {
  const navigate = useNavigate();
  const { reload } = useAgents();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<TeamFile>();
  const [done, setDone] = useState<Imported>();
  const [failure, setFailure] = useState<string>();
  const [pending, setPending] = useState(false);

  function reset(next: boolean) {
    setOpen(next);
    setFile(undefined);
    setDone(undefined);
    setFailure(undefined);
  }

  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    // The same file picked again still reads.
    event.target.value = '';
    if (!chosen) return;
    setFailure(undefined);
    try {
      setFile(await read(chosen));
    } catch (caught) {
      setFile(undefined);
      setFailure(caught instanceof Error ? caught.message : String(caught));
    }
  }

  async function create() {
    if (!file) return;
    setPending(true);
    setFailure(undefined);
    try {
      const result = await api<Imported>('/api/teams/import', { body: file });
      void reload();
      // Servers it lacks are said before the team opens; with none, it opens at once.
      if (result.missingServers.length > 0) setDone(result);
      else {
        setOpen(false);
        await navigate(`/teams/${result.team.id}`);
      }
    } catch (caught) {
      setFailure(asApiError(caught).message);
    } finally {
      setPending(false);
    }
  }

  const [lead, ...members] = file?.agents ?? [];
  const skills = [...new Set(file?.agents.flatMap((agent) => agent.skills.map(skillName)))];
  const servers = [
    ...new Set(file?.agents.flatMap((agent) => agent.mcpServers.map((server) => server.name))),
  ];
  const allowed = (file?.agents ?? []).flatMap((agent) =>
    agent.tools
      // New instructions are asked about whatever the file says.
      .filter((tool) => tool.policy === 'allow' && tool.name !== PROPOSE_INSTRUCTIONS)
      .map((tool) => `${agent.name}: ${tool.name}`),
  );

  return (
    <D.Dialog open={open} onOpenChange={reset}>
      <D.DialogTrigger asChild>
        <Button size="sm">Import</Button>
      </D.DialogTrigger>
      <D.DialogContent>
        <div className="grid gap-4">
          <D.DialogTitle>{done ? `${done.team.name} is yours` : 'Import a team'}</D.DialogTitle>
          {done ? (
            <>
              <D.DialogDescription>
                Its agents use MCP servers you don't have yet:{' '}
                <span className="text-ink">{done.missingServers.join(', ')}</span>. An admin adds
                them in{' '}
                <Link to="/mcp-servers" className="underline underline-offset-2">
                  MCP servers
                </Link>
                , then you give them to each agent in its Tools &amp; policies.
              </D.DialogDescription>
              <D.DialogFooter>
                <Button variant="primary" onClick={() => void navigate(`/teams/${done.team.id}`)}>
                  Open the team
                </Button>
              </D.DialogFooter>
            </>
          ) : (
            <>
              <D.DialogDescription>
                From a .team.json file exported from Agentome. Its agents are made as yours, and
                their skills are added to your skills.
              </D.DialogDescription>
              <input
                ref={input}
                type="file"
                accept=".json,application/json"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(event) => void pick(event)}
              />
              {file && lead ? (
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-lg border border-line p-4">
                  <dt className="text-ink-2">Team</dt>
                  <dd className="font-medium">
                    {file.team.name}
                    <span className="font-normal text-ink-2">
                      {' '}
                      · {file.team.mode === 'manual' ? 'Manual' : 'Auto'}
                    </span>
                  </dd>
                  <dt className="text-ink-2">Lead</dt>
                  <dd>
                    {lead.name}
                    {lead.roleTitle && <span className="text-ink-2"> · {lead.roleTitle}</span>}
                  </dd>
                  <dt className="text-ink-2">Members</dt>
                  <dd>
                    {members.length > 0 ? members.map((member) => member.name).join(', ') : 'None'}
                  </dd>
                  <dt className="text-ink-2">Skills</dt>
                  <dd>{skills.length > 0 ? skills.join(', ') : 'None'}</dd>
                  {servers.length > 0 && (
                    <>
                      <dt className="text-ink-2">MCP servers</dt>
                      <dd>{servers.join(', ')}</dd>
                    </>
                  )}
                  <dt className="text-ink-2">Tool policies</dt>
                  <dd>
                    <span className="text-ink-2">
                      As in the file.{' '}
                      {allowed.length > 0
                        ? 'These run without asking you:'
                        : 'Nothing runs without asking you beyond the defaults.'}
                    </span>
                    {allowed.length > 0 && (
                      <ul
                        tabIndex={0}
                        aria-label="Tools allowed in the file"
                        className="mt-1 max-h-32 overflow-auto font-mono text-small"
                      >
                        {allowed.map((line) => (
                          <li key={line}>{line}</li>
                        ))}
                      </ul>
                    )}
                  </dd>
                </dl>
              ) : null}
              {failure && <FormError>{failure}</FormError>}
              <D.DialogFooter>
                <Button type="button" variant="quiet" onClick={() => input.current?.click()}>
                  {file ? 'Choose another file' : 'Choose a file'}
                </Button>
                <Button variant="primary" disabled={!file || pending} onClick={() => void create()}>
                  {pending ? 'Importing…' : 'Import team'}
                </Button>
              </D.DialogFooter>
            </>
          )}
        </div>
      </D.DialogContent>
    </D.Dialog>
  );
}
