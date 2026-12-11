import { frame, PageHeader } from '../shell/page-header';
import { cn } from '../ui/cn';

const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
const mod = mac ? '⌘' : 'Ctrl';

// Every key the app answers to, where it works. A new shortcut gets its line here.
const groups: { title: string; keys: [string[], string][] }[] = [
  {
    title: 'Anywhere',
    keys: [
      [[mod, 'K'], 'Search and jump to a page'],
      [['['], 'Collapse or expand the sidebar'],
      [['Esc'], 'Close a dialog, a menu or search'],
    ],
  },
  {
    title: 'Search, menus and pickers',
    keys: [
      [['↑', '↓'], 'Move through the options'],
      [['Enter'], 'Open or pick the option'],
      [['A–Z'], 'Type to narrow a picker to what matches'],
    ],
  },
  {
    title: 'Agent editor',
    keys: [[[mod, 'S'], 'Save changes']],
  },
];

const guide = 'https://github.com/agentome-ai/agentome/blob/main/docs/guide';

// The guide's pages a newcomer needs first, on GitHub, where they stay current with the code.
const reading: [string, string, string][] = [
  ['Getting started', 'getting-started.md', 'From a fresh install to a first run, step by step.'],
  ['Concepts', 'concepts.md', 'Every word the app uses and how the things fit together.'],
  [
    'Approvals and control',
    'approvals-and-control.md',
    'Policies, approvals, budgets and what an agent can reach.',
  ],
  ['Computers', 'computers.md', 'Where agents run: a computer, a place or a server seat.'],
];

// The words a newcomer meets on the first screens, as concepts.md defines them, in one line each.
const words: [string, string][] = [
  ['Agent', 'An AI employee with a role, instructions, skills, tools and an owner.'],
  ['Project', 'Where tasks are filed, with the repositories its agents work in.'],
  ['Task', 'A piece of work for an agent or a team. Each attempt at it is a run.'],
  ['Run', 'One attempt of an agent at a task, with its plan, transcript and cost.'],
  [
    'Where it runs',
    'A computer of yours, your place on the server, or a server seat with an API key.',
  ],
  ['Policy', 'For each tool, Allow runs it, Ask waits for your approval, Deny refuses it.'],
  ['Approval', 'A tool call or a question that waits for you in Approvals.'],
  ['Skill', 'Know-how in a SKILL.md that an agent reads when a task needs it.'],
  [
    'Cost at API prices',
    'What runs would cost with an API key. On a subscription you pay only the subscription.',
  ],
];

/** /help: where to read more, the main words, and the keyboard shortcuts. */
export function HelpPage() {
  return (
    <>
      <PageHeader title="Help" />
      <div className={cn(frame.wide, 'grid gap-8 pt-4 pb-24')}>
        <section aria-labelledby="help-guide" className="grid max-w-248 gap-3">
          <h2 id="help-guide" className="text-section">
            The guide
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
                  {title}
                </a>
                <span className="text-small text-ink-3">{what}</span>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="help-words" className="grid max-w-248 gap-3">
          <h2 id="help-words" className="text-section">
            Main words
          </h2>
          <dl className="grid gap-x-8 lg:grid-cols-2">
            {words.map(([word, meaning]) => (
              <div key={word} className="grid gap-0.5 border-b border-line py-2.5">
                <dt className="font-medium text-ink">{word}</dt>
                <dd className="text-small text-ink-2">{meaning}</dd>
              </div>
            ))}
          </dl>
        </section>
        <h2 className="text-section">Keyboard shortcuts</h2>
        <div className="grid max-w-248 gap-8 lg:grid-cols-2">
          {groups.map((group, index) => (
            <section key={group.title} aria-labelledby={`keys-${index}`} className="grid gap-2">
              <h3 id={`keys-${index}`} className="text-small font-medium text-ink-3">
                {group.title}
              </h3>
              <dl className="grid">
                {group.keys.map(([keys, action]) => (
                  <div
                    key={action}
                    className="flex h-10 items-center justify-between gap-4 border-b border-line"
                  >
                    <dt className="text-ink-2">{action}</dt>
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
