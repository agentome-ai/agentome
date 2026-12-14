import * as Icon from 'lucide-react';
import { PageHeader } from './page-header';
import { EmptyState } from './states';
import { type Key, t } from '../i18n';

export type Section = {
  path: string;
  label: Key;
  icon: Icon.LucideIcon;
  /** The heading of the group this section opens in the sidebar: work above, the people below. */
  group?: Key;
  /** Shown to an admin only: the server refuses everyone else, so a member never sees it. */
  adminOnly?: boolean;
  /**
   * Out of the sidebar's list: a page that Team or another page opens, still in the palette, on
   * More and at its address.
   */
  offMenu?: boolean;
  /** Other words the palette finds it by, as its old name. */
  keywords?: string;
  /** A feature still in beta: the sidebar says so beside its name. */
  beta?: boolean;
  empty: { title: Key; text: Key };
};

/** The sections a person sees: an admin's own ones only to an admin. */
export const sectionsFor = (sections: Section[], admin: boolean) =>
  sections.filter((section) => admin || !section.adminOnly);

/** A member's one admin page: they connect their own computer there. */
export const computersPath = '/admin/computers';

// Below 768 px the sidebar is a tab bar at the thumb: the pages a push opens and the ones used
// on the go. More opens the rest as a screen of its own (/more), as an app's More tab does.
export const tabPaths = ['/teams', '/approvals', '/tasks', '/runs'];

export const paletteKey = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K';

// One list feeds the sidebar, the palette and the routes, so a page has one name everywhere.
// The work comes first, then who does it.
// An empty page says, in one sentence, what it is for and the first thing to do.
export const mainSections: Section[] = [
  {
    path: '/teams',
    label: 'section.teams',
    keywords: 'Home Team',
    icon: Icon.UsersRound,
    empty: {
      title: 'section.teamsHome.empty.title',
      text: 'section.teamsHome.empty.text',
    },
  },
  {
    path: '/tasks',
    label: 'section.tasks',
    icon: Icon.ListChecks,
    empty: {
      title: 'section.tasks.empty.title',
      text: 'section.tasks.empty.text',
    },
  },
  {
    path: '/approvals',
    label: 'section.approvals',
    icon: Icon.Inbox,
    empty: {
      title: 'section.approvals.empty.title',
      text: 'section.approvals.empty.text',
    },
  },
  {
    path: '/chat',
    label: 'section.chat',
    keywords: 'Chat Channels Beta',
    icon: Icon.MessagesSquare,
    beta: true,
    empty: {
      title: 'section.chat.empty.title',
      text: 'section.chat.empty.text',
    },
  },
  {
    path: '/projects',
    label: 'section.projects',
    icon: Icon.Folder,
    empty: {
      title: 'section.projects.empty.title',
      text: 'section.projects.empty.text',
    },
  },
  {
    path: '/skills',
    label: 'section.skills',
    icon: Icon.BookOpenText,
    empty: {
      title: 'section.skills.empty.title',
      text: 'section.skills.empty.text',
    },
  },
  {
    // Tools are the MCP servers agents use; the address stays, as OAuth sign-ins come back to it.
    path: '/mcp-servers',
    label: 'section.tools',
    keywords: 'MCP servers',
    icon: Icon.Plug,
    empty: {
      title: 'section.mcpServers.empty.title',
      text: 'section.mcpServers.empty.text',
    },
  },
  {
    path: '/dashboard',
    label: 'section.dashboard',
    icon: Icon.Activity,
    offMenu: true,
    empty: {
      title: 'section.dashboard.empty.title',
      text: 'section.dashboard.empty.text',
    },
  },
  {
    path: '/runs',
    label: 'section.runs',
    icon: Icon.ScrollText,
    offMenu: true,
    empty: {
      title: 'section.runs.empty.title',
      text: 'section.runs.empty.text',
    },
  },
  {
    path: '/agents',
    label: 'section.agents',
    icon: Icon.IdCard,
    offMenu: true,
    empty: {
      title: 'section.agents.empty.title',
      text: 'section.agents.empty.text',
    },
  },
  {
    path: '/teams/chart',
    label: 'section.teamsChart',
    keywords: 'Org chart',
    icon: Icon.Network,
    offMenu: true,
    empty: {
      title: 'section.teams.empty.title',
      text: 'section.teams.empty.text',
    },
  },
];

export const footerSections: Section[] = [
  {
    path: '/admin',
    label: 'section.admin',
    icon: Icon.SlidersHorizontal,
    adminOnly: true,
    empty: {
      title: 'section.admin.empty.title',
      text: 'section.admin.empty.text',
    },
  },
  {
    path: '/help',
    label: 'section.help',
    icon: Icon.CircleQuestionMark,
    empty: {
      title: 'section.help.empty.title',
      text: 'section.help.empty.text',
    },
  },
];

export function SectionPage({ section }: { section: Section }) {
  return (
    <>
      <PageHeader title={t(section.label)} />
      <EmptyState title={t(section.empty.title)}>
        {t(section.empty.text, { key: paletteKey })}
      </EmptyState>
    </>
  );
}
