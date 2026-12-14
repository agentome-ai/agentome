import { X } from 'lucide-react';
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { type ApiError, api, asApiError } from '../api';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { FormError } from '../ui/field';
import { Popover, PopoverAnchor, PopoverContent } from '../ui/popover';
import type { ChatAgent, ChatMessage, ChatTeam } from './chat-data';
import { AuthorAvatar } from './chat-feed';

// The chat's message box: Enter sends, @ picks an agent of the team to write to.

/**
 * Enter sends and Shift+Enter types a new line, as a messenger's; ⌘/Ctrl+Enter sends too. While
 * an input method composes a word (Japanese, Chinese, Korean), Enter picks the word and sends
 * nothing.
 */
export const sendOnEnter = (send: () => void) => (event: KeyboardEvent<HTMLTextAreaElement>) => {
  if (event.key !== 'Enter' || event.shiftKey || event.altKey) return;
  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  send();
};

/** An "@" being typed at the caret: where it starts, and the name written after it so far. */
type Mention = { start: number; query: string };

function mentionAt(text: string, caret: number): Mention | null {
  const found = /(^|\s)@([^\s@]{0,40})$/.exec(text.slice(0, caret));
  if (!found) return null;
  const query = found[2] ?? '';
  return { start: caret - query.length - 1, query };
}

/** The agents an "@" can name: the lead first, then the members, matched on any word's start. */
function candidates(team: ChatTeam, query: string) {
  const wanted = query.toLowerCase();
  const all: (ChatAgent & { role: string })[] = [
    { ...team.lead, role: 'Lead' },
    ...team.members.map((member) => ({ ...member, role: 'Agent' })),
  ];
  if (!wanted) return all;
  return all.filter(
    (agent) =>
      agent.key.toLowerCase().startsWith(wanted) ||
      agent.name
        .toLowerCase()
        .split(/\s+/)
        .some((word) => word.startsWith(wanted)) ||
      agent.name.toLowerCase().startsWith(wanted),
  );
}

export function ChatComposer(props: {
  team: ChatTeam;
  compact?: boolean;
  /** The message as the server kept it; the parent shows it and loads the answers. */
  onSent: (message: ChatMessage) => Promise<void>;
}) {
  const { team, compact } = props;
  const [body, setBody] = useState('');
  const [to, setTo] = useState<ChatAgent | null>(null);
  const [mention, setMention] = useState<Mention | null>(null);
  const [active, setActive] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError>();
  const field = useRef<HTMLTextAreaElement>(null);
  // The caret goes after a picked name before the browser paints, so that the next key lands
  // there: placed a frame later, keys typed in that frame went to the end of the box.
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const caret = pendingCaret.current;
    if (caret === null) return;
    pendingCaret.current = null;
    field.current?.focus();
    field.current?.setSelectionRange(caret, caret);
  });
  const hint = useId();
  const listId = useId();
  const options = mention ? candidates(team, mention.query) : [];
  const open = mention !== null && options.length > 0;
  const picked = options[Math.min(active, options.length - 1)];
  const optionId = (agent: ChatAgent) => `${listId}-${agent.id}`;
  const empty = !body.trim();

  // What is typed decides the list: an "@" at the caret opens it, and a mention that is gone
  // from the text no longer addresses its agent.
  function edit(text: string, caret: number) {
    setBody(text);
    const next = mentionAt(text, caret);
    if (next?.start !== mention?.start || next?.query !== mention?.query) setActive(0);
    setMention(next);
    if (to && !text.includes(`@${to.name}`)) setTo(null);
  }

  function pick(agent: ChatAgent) {
    if (!mention) return;
    const end = mention.start + 1 + mention.query.length;
    const insert = `@${agent.name} `;
    const text = body.slice(0, mention.start) + insert + body.slice(end).replace(/^ /, '');
    const caret = mention.start + insert.length;
    setBody(text);
    setTo(agent);
    setMention(null);
    pendingCaret.current = caret;
  }

  function unaddress() {
    if (!to) return;
    setBody((was) => was.replace(`@${to.name} `, '').replace(`@${to.name}`, ''));
    setTo(null);
    field.current?.focus();
  }

  async function send() {
    if (empty || pending) return;
    setPending(true);
    setError(undefined);
    try {
      const sent = await api<{ message: ChatMessage }>(`/api/teams/${team.id}/chat`, {
        body: to ? { body, to: to.id } : { body },
      });
      setBody('');
      setTo(null);
      setMention(null);
      await props.onSent(sent.message);
    } catch (caught) {
      setError(asApiError(caught));
    } finally {
      setPending(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (open && !event.nativeEvent.isComposing) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActive((was) => (was + step + options.length) % options.length);
        return;
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        if (picked) {
          event.preventDefault();
          pick(picked);
          return;
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMention(null);
        return;
      }
    }
    sendOnEnter(() => void send())(event);
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      className="grid grid-cols-[minmax(0,1fr)] gap-1.5"
    >
      <Popover open={open} onOpenChange={(next) => !next && setMention(null)}>
        <PopoverAnchor asChild>
          <div className="rounded-xl border border-line-control bg-raised has-[textarea:focus-visible]:border-ink has-[textarea:focus-visible]:outline-1 has-[textarea:focus-visible]:outline-offset-0">
            {to && (
              <div className="flex px-2 pt-2">
                <span className="inline-flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-md bg-hover pr-0.5 pl-1.5 text-small text-ink-2">
                  <AuthorAvatar
                    author={{ kind: 'agent', id: to.id, name: to.name }}
                    className="size-4 text-[8px]"
                  />
                  <span className="truncate">
                    To <b className="font-medium text-ink">{to.name}</b>
                  </span>
                  <button
                    type="button"
                    onClick={unaddress}
                    aria-label={`Remove ${to.name}`}
                    className="grid size-5 shrink-0 place-items-center rounded-sm text-ink-3 hover:bg-selected hover:text-ink"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </span>
              </div>
            )}
            <textarea
              ref={field}
              aria-label={`Message ${team.name}`}
              aria-describedby={hint}
              aria-autocomplete="list"
              aria-controls={open ? listId : undefined}
              aria-activedescendant={open && picked ? optionId(picked) : undefined}
              value={body}
              rows={compact ? 1 : 2}
              onChange={(event) => edit(event.target.value, event.target.selectionStart)}
              onSelect={(event) => {
                // The caret moved off the mention: the list follows it.
                const box = event.currentTarget;
                const at = mentionAt(box.value, box.selectionStart);
                if (at?.start !== mention?.start) setMention(at);
              }}
              onKeyDown={onKeyDown}
              placeholder={`Message ${team.name}`}
              className={cn(
                'block field-sizing-content w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-read text-ink outline-none placeholder:text-ink-3 focus-visible:outline-none',
                compact ? 'max-h-36 min-h-9' : 'max-h-60 min-h-14',
              )}
            />
            <div className="flex items-center gap-2 px-2 pb-2 pl-3">
              <span
                id={hint}
                className={cn(
                  'min-w-0 flex-1 truncate text-small text-ink-3 max-md:sr-only',
                  compact && 'sr-only',
                )}
              >
                Enter to send, Shift+Enter for a new line, @ to write to one agent
              </span>
              <Button
                type="submit"
                size="sm"
                variant="primary"
                className="ml-auto"
                disabled={pending || empty}
                aria-keyshortcuts="Enter"
              >
                {pending ? 'Sending…' : 'Send'}
              </Button>
            </div>
          </div>
        </PopoverAnchor>
        <PopoverContent
          side="top"
          align="start"
          sideOffset={6}
          // The caret stays in the message box: the list follows what is typed there.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="w-72 max-w-[calc(100vw-2rem)]"
        >
          <div
            id={listId}
            role="listbox"
            aria-label="Agents of the team"
            className="grid max-h-60 gap-px"
          >
            {options.map((agent) => (
              <div
                key={agent.id}
                id={optionId(agent)}
                role="option"
                aria-selected={agent.id === picked?.id}
                // A press keeps the caret in the message box.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(agent)}
                onMouseMove={() => setActive(options.indexOf(agent))}
                className="flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-ui aria-selected:bg-hover"
              >
                <AuthorAvatar author={{ kind: 'agent', id: agent.id, name: agent.name }} />
                <span className="min-w-0 truncate text-ink">{agent.name}</span>
                <span className="ml-auto text-small text-ink-3">{agent.role}</span>
              </div>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      {error && (
        <FormError>
          <span>
            {error.message}
            {error.code === 'chat_off' && (
              <>
                {' '}
                <Link to={`/teams/${team.id}`} className="underline underline-offset-2">
                  Open the team
                </Link>
              </>
            )}
          </span>
        </FormError>
      )}
    </form>
  );
}
