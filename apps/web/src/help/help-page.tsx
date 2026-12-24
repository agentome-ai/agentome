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

const guide = 'https://github.com/agentome-ai/agentome/blob/main/docs/guide';

// The guide's pages a newcomer needs first, on GitHub, where they stay current with the code.
const reading: [Key, string, Key][] = [
  ['help.guide.start', 'getting-started.md', 'help.guide.start.what'],
  ['help.guide.concepts', 'concepts.md', 'help.guide.concepts.what'],
  ['help.guide.control', 'approvals-and-control.md', 'help.guide.control.what'],
  ['help.guide.computers', 'computers.md', 'help.guide.computers.what'],
];

// The words a newcomer meets on the first screens, as concepts.md defines them, in one line each.
const words: [Key, Key][] = [
  ['help.word.agent', 'help.word.agent.what'],
  ['help.word.project', 'help.word.project.what'],
  ['help.word.task', 'help.word.task.what'],
  ['help.word.run', 'help.word.run.what'],
  ['help.word.runsOn', 'help.word.runsOn.what'],
  ['help.word.policy', 'help.word.policy.what'],
  ['help.word.approval', 'help.word.approval.what'],
  ['help.word.skill', 'help.word.skill.what'],
  ['help.word.cost', 'help.word.cost.what'],
];

/** /help: where to read more, the main words, and the keyboard shortcuts. */
export function HelpPage() {
  return (
    <>
      <PageHeader title={t('section.help')} />
      <div className={cn(frame.wide, 'grid gap-8 pt-4 pb-24')}>
        <section aria-labelledby="help-guide" className="grid max-w-248 gap-3">
          <h2 id="help-guide" className="text-section">
            {t('help.guide')}
          </h2>
          <ul className="grid gap-x-8 lg:grid-cols-2">
            {reading.map(([title, file, what]) => (
              <li key={file} className="grid gap-0.5 border-b border-line py-2.5">
                <a
                  href={`${guide}/${file}`}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-ink underline-offset-2 hover:underline"
                >
                  {t(title)}
                </a>
                <span className="text-small text-ink-3">{t(what)}</span>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="help-words" className="grid max-w-248 gap-3">
          <h2 id="help-words" className="text-section">
            {t('help.words')}
          </h2>
          <dl className="grid gap-x-8 lg:grid-cols-2">
            {words.map(([word, meaning]) => (
              <div key={word} className="grid gap-0.5 border-b border-line py-2.5">
                <dt className="font-medium text-ink">{t(word)}</dt>
                <dd className="text-small text-ink-2">{t(meaning)}</dd>
              </div>
            ))}
          </dl>
        </section>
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
