import { Bot, ListTodo, MessagesSquare } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router';
import { api, type ApiError, asApiError, formatDate } from '../api';
import { t, tn } from '../i18n';
import { formatWhen } from '../runs/run-data';
import { useMe } from '../session';
import { Prose } from '../tasks/prose';
import { TaskStatusMark } from '../tasks/task-status';
import type { TaskStatus } from '../tasks/tasks-data';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { FormError } from '../ui/field';
import { AgentTile, PersonAvatar } from '../ui/tint';
import type { ChatMessage, ChatRoomState, ChatTeam, ChatView } from './chat-data';
import { DeliveryNote } from './delivery-note';

// Team chat (beta) as one conversation, on its page and in the dock: the messages of people,
// the lead and the members by time, as a messenger shows them. Who wrote, and to whom, heads
// each run of messages; a task the chat started is a link beside the messages about it.

/** Who wrote: a person on a round, an agent on a square tile with a robot beside its initials. */
export function AuthorAvatar(props: {
  author: ChatMessage['author'];
  /** The timeline's size, with the robot; the small one is for lists and chips. */
  large?: boolean;
  className?: string;
}) {
  const { author, large } = props;
  if (author.kind === 'person') {
    return (
      <PersonAvatar
        id={author.id}
        name={author.name}
        className={cn(large && 'size-7 text-[11px]', props.className)}
      />
    );
  }
  return (
    <span aria-hidden="true" className="relative inline-grid shrink-0">
      <AgentTile
        id={author.id}
        name={author.name}
        className={cn(large && 'size-7 rounded-lg text-[11px]', props.className)}
      />
      {large && (
        <span className="absolute -right-1 -bottom-1 grid size-3.5 place-items-center rounded-full bg-paper text-ink-2 ring-1 ring-line">
          <Bot className="size-2.5" />
        </span>
      )}
    </span>
  );
}

const pad = (value: number) => String(value).padStart(2, '0');
const clock = (iso: string) => {
  const date = new Date(iso);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const dayOf = (iso: string) => new Date(iso).toDateString();

/** "Today", "Yesterday", or the date: the line between two days of the conversation. */
function dayName(iso: string, now = new Date()) {
  if (dayOf(iso) === now.toDateString()) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayOf(iso) === yesterday.toDateString()) return 'Yesterday';
  return formatDate(iso);
}

// Messages of one author, to the same agent and about the same task, this close together read
// as one turn: the name heads the first only.
const turnMs = 5 * 60_000;

/** The lead's message that links the task it started, as chat_create_task writes it. */
const startedTask = (message: ChatMessage) =>
  message.kind === 'chat' &&
  message.author.kind === 'agent' &&
  message.task !== null &&
  message.body.startsWith('Started a task');

function sameTurn(a: ChatMessage | undefined, b: ChatMessage) {
  if (!a || startedTask(a) || startedTask(b)) return false;
  return (
    a.author.id === b.author.id &&
    a.to?.id === b.to?.id &&
    a.task?.id === b.task?.id &&
    dayOf(a.createdAt) === dayOf(b.createdAt) &&
    Date.parse(b.createdAt) - Date.parse(a.createdAt) < turnMs
  );
}

const taskStatuses: string[] = ['open', 'review', 'done'] satisfies TaskStatus[];

function TaskState({ status }: { status: string }) {
  return taskStatuses.includes(status) ? (
    <TaskStatusMark status={status as TaskStatus} className="text-small" />
  ) : (
    <span className="text-small text-ink-3">{status}</span>
  );
}

// How close to the newest message, in px, still counts as reading it.
const nearEnd = 96;

/**
 * The team's conversation, oldest first. The newest message comes into view on arrival, and as
 * new ones come while the person reads the end; earlier pages load above without moving what is
 * on the screen.
 */
export function ChatFeed(props: {
  room: ChatRoomState;
  view: ChatView;
  /** The box the conversation scrolls in; the window when there is none. */
  scroller?: RefObject<HTMLElement | null>;
  compact?: boolean;
}) {
  const { room, view, scroller, compact } = props;
  const { team, typing } = view;
  const { messages, earlier } = room;
  const me = useMe();
  const end = useRef<HTMLDivElement>(null);
  // Whether the person reads the newest message: only then does a new one scroll into view, so
  // reading back up is not pulled down by the poll.
  const atEnd = useRef(true);
  // Where the page stood before an earlier page loaded above it.
  const anchor = useRef<number | null>(null);
  const last = messages.at(-1);
  const first = messages[0]?.id;
  const typingKey = typing.map((one) => one.agentId).join();

  const height = () =>
    scroller?.current ? scroller.current.scrollHeight : document.documentElement.scrollHeight;

  useEffect(() => {
    const box = scroller?.current;
    const track = () => {
      const mark = end.current;
      if (!mark) return;
      atEnd.current = box
        ? box.scrollHeight - box.scrollTop - box.clientHeight < nearEnd
        : mark.getBoundingClientRect().bottom - window.innerHeight < nearEnd;
    };
    const target: HTMLElement | Window = box ?? window;
    target.addEventListener('scroll', track, { passive: true });
    return () => target.removeEventListener('scroll', track);
  }, [scroller]);

  // A new message at the end, or someone starting to type: into view while the person reads the
  // end, and always after their own message.
  const mine = last?.author.kind === 'person' && last.author.id === me.id;
  useEffect(() => {
    if (!atEnd.current && !mine) return;
    // To the very bottom: on the page the message box is pinned over the end of the window.
    const box = scroller?.current;
    if (box) box.scrollTop = box.scrollHeight;
    else window.scrollTo(0, document.documentElement.scrollHeight);
    atEnd.current = true;
  }, [last?.id, typingKey, mine, scroller]);

  // An earlier page above: the page moves down by what it added, so the same message stays put.
  useLayoutEffect(() => {
    if (anchor.current === null || earlier.pending) return;
    const added = height() - anchor.current;
    anchor.current = null;
    if (added <= 0) return;
    if (scroller?.current) scroller.current.scrollTop += added;
    else window.scrollBy(0, added);
  }, [first, earlier.pending]);

  const lastRead = messages.findLast(
    (message) => message.author.kind === 'person' && message.delivery !== null,
  )?.id;

  return (
    <>
      {room.error && (
        <p role="status" className="mb-3 flex flex-wrap items-center gap-x-2 text-small">
          <span className="text-ink-2">Couldn't refresh the chat. {room.error.message}</span>
          <Button variant="quiet" size="sm" onClick={() => void room.load()}>
            Retry
          </Button>
        </p>
      )}
      {earlier.before !== null && (
        <div className="mb-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
          <Button
            size="sm"
            variant="quiet"
            disabled={earlier.pending}
            onClick={() => {
              anchor.current = height();
              void earlier.loadEarlier();
            }}
          >
            {earlier.pending ? 'Loading…' : 'Load earlier messages'}
          </Button>
          {earlier.error && <FormError>{earlier.error.message}</FormError>}
        </div>
      )}
      <div
        role="log"
        aria-label={`Messages in ${team.name}`}
        className="flex flex-1 flex-col justify-end"
      >
        {messages.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center px-4 py-16 text-center">
            <span className="grid size-10 place-items-center rounded-full bg-hover text-ink-2">
              <MessagesSquare aria-hidden="true" className="size-5" />
            </span>
            <p className="mt-3 font-medium text-ink">Nothing written to {team.name} yet</p>
            <p className="mt-1 max-w-90 text-ink-3">{t('chat.first', { lead: team.lead.name })}</p>
          </div>
        ) : (
          <ol aria-label="Messages" className="grid content-start [&>li:first-child>p]:mt-0">
            {messages.map((message, index) => {
              const before = messages[index - 1];
              const newDay = !before || dayOf(before.createdAt) !== dayOf(message.createdAt);
              return (
                <MessageRow
                  key={message.id}
                  message={message}
                  team={team}
                  own={message.author.kind === 'person' && message.author.id === me.id}
                  day={newDay ? dayName(message.createdAt) : null}
                  continued={!newDay && sameTurn(before, message)}
                  showRead={message.id === lastRead}
                  compact={compact}
                />
              );
            })}
          </ol>
        )}
      </div>
      {/* Always in the page, so that a screen reader hears it come. */}
      <div role="status">
        {view.failed.map((one) => (
          <p key={one.agentId} className="mt-3 text-small text-failed">
            {one.runId === null
              ? t('chat.failed.plain', { name: one.name })
              : tn(team.canEdit === false ? 'chat.failed.read' : 'chat.failed', {
                  name: one.name,
                  why: (
                    <Link to={`/runs/${one.runId}`} className="underline underline-offset-2">
                      {t('chat.failed.why')}
                    </Link>
                  ),
                })}
          </p>
        ))}
      </div>
      <Typing team={team} typing={typing} compact={compact} />
      <Stops stoppable={view.stoppable} compact={compact} onStopped={room.load} />
      <div ref={end} />
    </>
  );
}

/** One message: headed by its author when it starts a turn, under a day's line when it starts one. */
function MessageRow(props: {
  message: ChatMessage;
  team: ChatTeam;
  own: boolean;
  day: string | null;
  continued: boolean;
  showRead: boolean;
  compact?: boolean;
}) {
  const { message, team, own, day, continued, compact } = props;
  const { author, task } = message;
  const role =
    author.kind === 'agent' ? (author.id === team.lead.id ? 'Lead' : 'Agent') : own ? 'You' : null;
  const started = startedTask(message);
  const reader = message.to && !message.forLead ? message.to.name : team.lead.name;
  const time = (
    <time dateTime={message.createdAt} title={formatWhen(message.createdAt)}>
      {clock(message.createdAt)}
    </time>
  );
  return (
    <li data-message={message.id} className={cn(day ? 'mt-0' : continued ? 'mt-1' : 'mt-4')}>
      {day && (
        <p className="mt-5 mb-3 flex items-center gap-3 text-small font-medium text-ink-3 before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
          {day}
        </p>
      )}
      <article
        aria-label={`${author.name}, ${clock(message.createdAt)}`}
        className={cn(
          'group/message grid gap-x-3',
          compact ? 'grid-cols-[28px_minmax(0,1fr)]' : 'grid-cols-[32px_minmax(0,1fr)]',
        )}
      >
        <div className="flex justify-center pt-0.5">
          {continued ? (
            // The turn's later messages keep their time, shown in the margin on a hover.
            <span className="pt-1 text-[10px] leading-3 text-ink-3 tabular-nums opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100">
              {time}
            </span>
          ) : (
            <AuthorAvatar author={author} large />
          )}
        </div>
        <div className="min-w-0">
          {continued ? (
            <span className="sr-only">{author.name}</span>
          ) : (
            <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-small text-ink-3">
              <b className="text-ui font-semibold text-ink">{author.name}</b>
              {/* In words, not only by the tile's shape: who is an agent, who leads, who is you. */}
              {role && <span>{role}</span>}
              {message.to && (
                <span className="text-ink-2">
                  <span aria-hidden="true">→ </span>
                  <span className="sr-only">to </span>
                  <span className="font-medium">{message.to.name}</span>
                </span>
              )}
              <span className="tabular-nums">{time}</span>
              {task && !started && (
                <span className="inline-flex max-w-full min-w-0 items-center gap-1.5">
                  <span>in</span>
                  <Link
                    to={`/tasks/${task.id}`}
                    className="min-w-0 truncate font-medium text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink hover:decoration-ink-3"
                  >
                    {task.title}
                  </Link>
                  <TaskState status={task.status} />
                </span>
              )}
            </p>
          )}
          {started && task ? (
            <div className="mt-0.5">
              <p className="text-read text-ink-2">Started a task</p>
              <Link
                to={`/tasks/${task.id}`}
                aria-label={`Task: ${task.title}`}
                className="mt-1.5 flex w-fit max-w-full min-w-0 items-center gap-3 rounded-lg border border-line bg-raised px-3 py-2 transition-colors duration-120 hover:border-line-strong hover:bg-hover"
              >
                <ListTodo aria-hidden="true" className="size-4 shrink-0 text-ink-3" />
                <span className="grid min-w-0 gap-0.5">
                  <span className="truncate font-medium text-ink">{task.title}</span>
                  <TaskState status={task.status} />
                </span>
              </Link>
            </div>
          ) : (
            <div
              className={cn(
                'text-ink',
                continued ? 'mt-0' : 'mt-0.5',
                own && 'w-fit max-w-full rounded-2xl rounded-tl-sm bg-hover px-3.5 py-2',
                own && !continued && 'mt-1',
              )}
            >
              <Prose>{message.body}</Prose>
            </div>
          )}
          {author.kind === 'person' &&
            (message.delivery === 'waiting' || props.showRead) &&
            (message.kind === 'chat' ? (
              <DeliveryNote
                delivery={message.delivery}
                by={reader}
                waiting={t('chat.waiting', { name: reader })}
                read="Read"
              />
            ) : (
              <DeliveryNote delivery={message.delivery} by="The team" read="Read" />
            ))}
        </div>
      </article>
    </li>
  );
}

/** Stops an answer that takes too long: the chat is the only page that shows it. */
function Stops(props: {
  stoppable: ChatView['stoppable'];
  compact?: boolean;
  onStopped: () => Promise<void>;
}) {
  const { stoppable, compact, onStopped } = props;
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<ApiError>();
  async function stop(runId: string) {
    setPending(runId);
    setError(undefined);
    try {
      await api(`/api/runs/${runId}/cancel`, { method: 'POST' });
      await onStopped();
    } catch (caught) {
      setError(asApiError(caught));
    } finally {
      setPending(undefined);
    }
  }
  if (stoppable.length === 0 && !error) return null;
  return (
    <div className={cn('mt-1 flex flex-wrap items-center gap-1', compact ? 'pl-8' : 'pl-9')}>
      {stoppable.map((one) => (
        <Button
          key={one.runId}
          size="sm"
          variant="quiet"
          disabled={pending !== undefined}
          onClick={() => void stop(one.runId)}
        >
          {t('chat.stop', { name: one.name })}
        </Button>
      ))}
      {error && <FormError>{t('chat.stop.failed', { why: error.message })}</FormError>}
    </div>
  );
}

/** Who is writing an answer now, at the end of the conversation. */
function Typing(props: { team: ChatTeam; typing: ChatView['typing']; compact?: boolean }) {
  const { typing, compact } = props;
  const [one, two] = typing;
  const words = !one
    ? ''
    : typing.length === 1
      ? `${one.name} is typing…`
      : typing.length === 2 && two
        ? `${one.name} and ${two.name} are typing…`
        : `${one.name} and ${typing.length - 1} others are typing…`;
  return (
    // Always in the page, so that a screen reader hears it start.
    <div role="status" className="min-h-0">
      {one && (
        <div
          className={cn(
            'mt-4 grid items-center gap-x-3 text-small text-ink-3',
            compact ? 'grid-cols-[28px_minmax(0,1fr)]' : 'grid-cols-[32px_minmax(0,1fr)]',
          )}
        >
          <span className="flex justify-center">
            <AuthorAvatar author={{ kind: 'agent', id: one.agentId, name: one.name }} large />
          </span>
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex h-6 items-center gap-1 rounded-full bg-hover px-2.5">
              {[0, 1, 2].map((dot) => (
                <span
                  key={dot}
                  aria-hidden="true"
                  className="size-1.5 animate-typing rounded-full bg-ink-3"
                  style={{ animationDelay: `${dot * 160}ms` }}
                />
              ))}
            </span>
            <span className="min-w-0 truncate">{words}</span>
          </span>
        </div>
      )}
    </div>
  );
}
