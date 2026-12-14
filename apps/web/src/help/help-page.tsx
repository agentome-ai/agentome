import { type Key, t } from '../i18n';
import { frame, PageHeader } from '../shell/page-header';
import { cn } from '../ui/cn';

const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
const mod = mac ? '⌘' : 'Ctrl';

// Every key the app answers to, where it works. A new shortcut gets its line here.
const groups: { title: Key; keys: [string[], Key][] }[] = [
  {
    title: 'help.anywhere',
    keys: [
      [[mod, 'K'], 'help.search'],
      [['['], 'help.sidebar'],
      [['Esc'], 'help.close'],
    ],
  },
  {
    title: 'help.pickers',
    keys: [
      [['↑', '↓'], 'help.move'],
      [['Enter'], 'help.pick'],
      [['A–Z'], 'help.narrow'],
    ],
  },
  {
    title: 'help.editor',
    keys: [[[mod, 'S'], 'settings.saveChanges']],
  },
];

/** /help: the keyboard shortcuts, grouped by where they work. */
export function HelpPage() {
  return (
    <>
      <PageHeader title={t('section.help')} />
      <div className={cn(frame.wide, 'grid gap-8 pt-4 pb-24')}>
        <h2 className="text-section">{t('section.help.empty.title')}</h2>
        <div className="grid max-w-248 gap-8 lg:grid-cols-2">
          {groups.map((group, index) => (
            <section key={group.title} aria-labelledby={`keys-${index}`} className="grid gap-2">
              <h3 id={`keys-${index}`} className="text-small font-medium text-ink-3">
                {t(group.title)}
              </h3>
              <dl className="grid">
                {group.keys.map(([keys, action]) => (
                  <div
                    key={action}
                    className="flex h-10 items-center justify-between gap-4 border-b border-line"
                  >
                    <dt className="text-ink-2">{t(action)}</dt>
                    <dd className="flex shrink-0 gap-1">
                      {keys.map((key) => (
                        <kbd
                          key={key}
                          className="min-w-6 rounded-sm font-sans border border-line-strong bg-raised px-1.5 text-center text-small leading-5 font-medium text-ink"
                        >
                          {key}
                        </kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
