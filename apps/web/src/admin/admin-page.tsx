import {
  type LucideIcon,
  BadgeCheck,
  Boxes,
  Cable,
  ChevronRight,
  Laptop,
  Package,
  ScrollText,
  Users,
} from 'lucide-react';
import { Link } from 'react-router';
import { type Key, t, tn } from '../i18n';
import { frame, PageHeader } from '../shell/page-header';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { buildLabel, HOW_TO_UPDATE, useVersion } from './version';

// Admin grows a page at a time (people, seats, connections, settings). Every page is
// listed: a page reached only through another one's column was not found.
const groups: {
  id: string;
  title: Key;
  pages: { to: string; icon: LucideIcon; title: Key; text: Key }[];
}[] = [
  {
    id: 'access',
    title: 'admin.group.access',
    pages: [
      {
        to: '/admin/people',
        icon: Users,
        title: 'admin.people',
        text: 'admin.people.text',
      },
      {
        to: '/admin/computers',
        icon: Laptop,
        title: 'shell.computers',
        text: 'admin.computers.text',
      },
      {
        to: '/admin/connections',
        icon: Cable,
        title: 'admin.connections',
        text: 'admin.connections.text',
      },
      {
        to: '/admin/models',
        icon: Boxes,
        title: 'admin.models',
        text: 'admin.models.text',
      },
    ],
  },
  {
    id: 'installation',
    title: 'admin.group.installation',
    pages: [
      {
        to: '/admin/license',
        icon: BadgeCheck,
        title: 'admin.license',
        text: 'admin.license.text',
      },
    ],
  },
  {
    id: 'troubleshooting',
    title: 'admin.group.troubleshooting',
    pages: [
      {
        to: '/admin/logs',
        icon: ScrollText,
        title: 'admin.logs',
        text: 'admin.logs.text',
      },
    ],
  },
];

/**
 * Admin's pages in grouped lists, as the settings of More on a phone: a panel with a
 * hairline between its rows on a desk, the phone's raised groups on a phone.
 */
export function AdminPage() {
  const { build, newer, checked, unanswered, checking, check } = useVersion();
  const link = 'font-medium text-ink underline underline-offset-2';
  return (
    <>
      <PageHeader title={t('section.admin')} />
      <div className={cn('grid gap-8 pt-8 pb-24 max-md:gap-5.5 max-md:pt-4', frame.wide)}>
        {newer && build?.version && (
          <p
            role="status"
            className="rounded-lg border border-line-strong px-4 py-3 text-ink-2 max-md:mx-3.5"
          >
            <span className="font-medium text-ink">
              {t('admin.newVersion', { version: newer.version })}
            </span>{' '}
            {tn('admin.newVersionText', {
              running: build.version,
              news: (
                <a href={newer.url} target="_blank" rel="noreferrer" className={link}>
                  {t('admin.whatsNew')}
                </a>
              ),
              how: (
                <a href={HOW_TO_UPDATE} target="_blank" rel="noreferrer" className={link}>
                  {t('admin.howToUpdate')}
                </a>
              ),
            })}
          </p>
        )}
        {groups.map((group) => (
          <section key={group.id} aria-labelledby={`admin-${group.id}`}>
            <h2
              id={`admin-${group.id}`}
              className="mb-2 text-small text-ink-3 max-md:mx-3.5 max-md:mb-1.5"
            >
              {t(group.title)}
            </h2>
            <ul className="overflow-hidden rounded-lg border border-line max-md:rounded-xl max-md:border-0 max-md:bg-raised">
              {group.pages.map((page) => (
                <li
                  key={page.to}
                  className="relative not-first:before:absolute not-first:before:top-0 not-first:before:right-0 not-first:before:left-12 not-first:before:border-t not-first:before:border-line max-md:not-first:before:left-11.5"
                >
                  <Link
                    to={page.to}
                    className="flex items-center gap-4 px-4 py-3 hover:bg-hover max-md:gap-3 max-md:px-3.5 max-md:py-2.5 max-md:hover:bg-transparent max-md:active:bg-hover"
                  >
                    <page.icon aria-hidden="true" className="size-4.5 shrink-0 text-ink-2" />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium max-md:text-read">{t(page.title)}</span>
                      <span className="block text-ink-2 max-md:text-small max-md:text-ink-3">
                        {t(page.text)}
                      </span>
                    </span>
                    <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-ink-3" />
                  </Link>
                </li>
              ))}
              {/* The installation's version, always: what an admin names when asking for help. */}
              {group.id === 'installation' && build && (
                <li className="relative flex items-center gap-4 px-4 py-3 before:absolute before:top-0 before:right-0 before:left-12 before:border-t before:border-line max-md:gap-3 max-md:px-3.5 max-md:py-2.5 max-md:before:left-11.5">
                  <Package aria-hidden="true" className="size-4.5 shrink-0 text-ink-2" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium max-md:text-read">{t('admin.version')}</span>
                    <span className="block text-ink-2 max-md:text-small max-md:text-ink-3">
                      {buildLabel(build)}
                    </span>
                    {unanswered && (
                      <span role="status" className="block text-small text-ink-3">
                        {t('admin.checkUnanswered')}
                      </span>
                    )}
                  </span>
                  {newer ? (
                    <a
                      href={newer.url}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0 text-small font-medium text-ink underline underline-offset-2"
                    >
                      {t('admin.isOut', { version: newer.version })}
                    </a>
                  ) : checked ? (
                    <span role="status" className="shrink-0 text-small text-ink-3">
                      {t('admin.upToDate')}
                    </span>
                  ) : (
                    check && (
                      <Button variant="secondary" disabled={checking} onClick={() => void check()}>
                        {t(checking ? 'admin.checking' : 'admin.checkUpdates')}
                      </Button>
                    )
                  )}
                </li>
              )}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
