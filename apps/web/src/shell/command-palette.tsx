import { BookOpenText, ListChecks, Plug, UserRound } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../api';
import type { McpServer, SkillSummary } from '../library/skills-data';
import type { TaskPage, TaskSummary } from '../tasks/tasks-data';
import * as C from '../ui/command';
import { matches } from '../ui/search';
import { footerSections, mainSections, sectionsFor } from './sections';
import { t } from '../i18n';

// ⌘K: the pages, and the person's tasks, agents, skills and tools by name. The pages are there at
// once; the rest is read when the palette opens, and what cannot be read is left out.

type Found = {
  tasks: TaskSummary[];
  agents: { id: string; name: string; roleTitle: string }[];
  skills: SkillSummary[];
  servers: McpServer[];
};
const none: Found = { tasks: [], agents: [], skills: [], servers: [] };
const perGroup = 6;

const quietly = <T,>(path: string, pick: (data: T) => unknown[]) =>
  api<T>(path).then(pick, () => []);

export function CommandPalette({
  open,
  onOpenChange,
  admin,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  admin: boolean;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found>(none);
  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    let current = true;
    void Promise.all([
      quietly<TaskPage>('/api/tasks?status=open&limit=100', (data) => data.tasks),
      quietly<TaskPage>('/api/tasks?status=review&limit=100', (data) => data.tasks),
      quietly<{ agents: Found['agents'] }>('/api/agents', (data) => data.agents),
      quietly<{ skills: SkillSummary[] }>('/api/library/skills', (data) => data.skills),
      quietly<{ servers: McpServer[] }>('/api/library/mcp', (data) => data.servers),
    ]).then(([open, review, agents, skills, servers]) => {
      if (!current) return;
      setFound({
        tasks: [...review, ...open] as TaskSummary[],
        agents: agents as Found['agents'],
        skills: skills as SkillSummary[],
        servers: servers as McpServer[],
      });
    });
    return () => {
      current = false;
    };
  }, [open]);

  const go = (path: string) => {
    navigate(path);
    onOpenChange(false);
  };
  const searching = query.trim() !== '';
  const pages = [...mainSections, ...sectionsFor(footerSections, admin)].filter((section) =>
    matches(query, t(section.label), section.keywords),
  );
  // Until the person types, the palette is the list of pages it always was.
  const pick = <T,>(items: T[], fields: (item: T) => (string | null | undefined)[]) =>
    searching ? items.filter((item) => matches(query, ...fields(item))).slice(0, perGroup) : [];
  const tasks = pick(found.tasks, (task) => [task.title, task.agent.name, task.project?.name]);
  const agents = pick(found.agents, (agent) => [agent.name, agent.roleTitle]);
  const skills = pick(found.skills, (skill) => [skill.name, skill.description]);
  const servers = pick(found.servers, (server) => [server.name, server.description]);

  const group = (heading: string, items: ReactNode[]) =>
    items.length > 0 && <C.CommandGroup heading={heading}>{items}</C.CommandGroup>;

  return (
    <C.CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      shouldFilter={false}
      title={t('shell.palette.title')}
      description={t('shell.palette.description')}
    >
      <C.CommandInput
        placeholder={t('shell.palette.placeholder')}
        value={query}
        onValueChange={setQuery}
      />
      <C.CommandList>
        <C.CommandEmpty>{t('shell.palette.empty')}</C.CommandEmpty>
        {group(
          t('shell.palette.goTo'),
          pages.map((section) => (
            <C.CommandItem
              key={section.path}
              value={`page ${section.path}`}
              onSelect={() => go(section.path)}
            >
              <section.icon />
              {t(section.label)}
            </C.CommandItem>
          )),
        )}
        {group(
          t('section.tasks'),
          tasks.map((task) => (
            <C.CommandItem
              key={task.id}
              value={`task ${task.id}`}
              onSelect={() => go(`/tasks?task=${task.id}`)}
            >
              <ListChecks />
              <span className="truncate">{task.title}</span>
              <span className="ml-auto shrink-0 text-small text-ink-3">{task.agent.name}</span>
            </C.CommandItem>
          )),
        )}
        {group(
          t('section.agents'),
          agents.map((agent) => (
            <C.CommandItem
              key={agent.id}
              value={`agent ${agent.id}`}
              onSelect={() => go(`/teams?agent=${agent.id}`)}
            >
              <UserRound />
              <span className="truncate">{agent.name}</span>
              <span className="ml-auto shrink-0 text-small text-ink-3">{agent.roleTitle}</span>
            </C.CommandItem>
          )),
        )}
        {group(
          t('section.skills'),
          skills.map((skill) => (
            <C.CommandItem
              key={skill.id}
              value={`skill ${skill.id}`}
              onSelect={() => go(`/skills?skill=${skill.id}`)}
            >
              <BookOpenText />
              <span className="truncate">{skill.name}</span>
            </C.CommandItem>
          )),
        )}
        {group(
          t('section.tools'),
          servers.map((server) => (
            <C.CommandItem
              key={server.id}
              value={`tool ${server.id}`}
              onSelect={() => go(`/mcp-servers?server=${server.id}`)}
            >
              <Plug />
              <span className="truncate">{server.name}</span>
            </C.CommandItem>
          )),
        )}
      </C.CommandList>
    </C.CommandDialog>
  );
}
