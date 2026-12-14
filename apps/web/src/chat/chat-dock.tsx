import { ChevronDown, ChevronUp, Maximize2, X } from 'lucide-react';
import { useRef, useSyncExternalStore } from 'react';
import { Link, useLocation } from 'react-router';
import type { TeamSummary } from '../teams/teams-data';
import { BetaBadge } from '../ui/beta-badge';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Tint } from '../ui/tint';
import { ChatComposer } from './chat-composer';
import { useChatRoom } from './chat-data';
import { ChatFeed } from './chat-feed';

// The team chat kept open on the other pages: a small window at the bottom right with the same
// conversation and message box as /chat. Which team it shows, and whether it is folded to its bar, are kept
// in the browser, so it stays across pages, reloads and tabs until the person closes it.

const storageKey = 'agentome-chat-dock';

export type ChatDockState = { teamId: string; collapsed: boolean };

// Reading localStorage throws when site data is blocked; the dock then stays closed.
function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function parse(raw: string | null): ChatDockState | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || !('teamId' in value)) return null;
    if (typeof value.teamId !== 'string') return null;
    return {
      teamId: value.teamId,
      collapsed: 'collapsed' in value && value.collapsed === true,
    };
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
// The same object while the stored text is the same: React compares snapshots by identity.
let seen: { raw: string | null; state: ChatDockState | null } = { raw: null, state: null };

function snapshot(): ChatDockState | null {
  const raw = storage()?.getItem(storageKey) ?? null;
  if (raw !== seen.raw) seen = { raw, state: parse(raw) };
  return seen.state;
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  // Another tab opened or closed it.
  window.addEventListener('storage', onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** Opens the dock on a team's chat, folds or unfolds it, or (with null) closes it. */
export function setChatDock(next: ChatDockState | null) {
  const store = storage();
  if (next) store?.setItem(storageKey, JSON.stringify(next));
  else store?.removeItem(storageKey);
  for (const listener of listeners) listener();
}

/** The dock as it stands: the team it shows, or null while it is closed. */
export function useChatDock() {
  return useSyncExternalStore(subscribe, snapshot);
}

export const onChatPage = (pathname: string) =>
  pathname === '/chat' || pathname.startsWith('/chat/');

/**
 * The dock, on every page but Team chat's own, where the same chat fills the page. A team whose
 * chat was turned off since, or that is gone, shows no dock.
 */
export function ChatDock({ teams }: { teams?: TeamSummary[] }) {
  const dock = useChatDock();
  const { pathname } = useLocation();
  if (!dock || onChatPage(pathname)) return null;
  const team = teams?.find((one) => one.id === dock.teamId);
  if (!team) return null;
  return <Dock key={team.id} team={team} collapsed={dock.collapsed} />;
}

function Dock({ team, collapsed }: { team: TeamSummary; collapsed: boolean }) {
  return (
    // A region beside the page, not a dialog: the page stays usable around it. Below 768 px it
    // would cover the page's own actions, and the tab bar reaches Team chat there.
    <section
      aria-label={`${team.name} chat`}
      className={cn(
        'fixed right-4 bottom-4 z-30 flex w-90 flex-col overflow-hidden rounded-xl border border-line-strong bg-paper shadow-overlay max-md:hidden',
        !collapsed && 'h-120 max-h-[calc(100dvh-2rem)]',
      )}
    >
      <div
        className={cn('flex h-11 shrink-0 items-center gap-1 pr-1.5 pl-3', {
          'border-b border-line': !collapsed,
        })}
      >
        <Tint id={team.id} kind="team" className="mr-1.5" />
        <h2 className="min-w-0 truncate font-medium">{team.name}</h2>
        <BetaBadge className="ml-1.5" />
        <span className="flex-1" />
        <Button
          asChild
          variant="quiet"
          size="icon-sm"
          aria-label={`Open the ${team.name} chat`}
          title="Open the full chat"
        >
          <Link to={`/chat/${team.id}`}>
            <Maximize2 aria-hidden="true" />
          </Link>
        </Button>
        <Button
          variant="quiet"
          size="icon-sm"
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand the chat' : 'Collapse the chat'}
          onClick={() => setChatDock({ teamId: team.id, collapsed: !collapsed })}
        >
          {collapsed ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
        </Button>
        <Button
          variant="quiet"
          size="icon-sm"
          aria-label={`Close the ${team.name} chat`}
          onClick={() => setChatDock(null)}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {!collapsed && <DockBody team={team} />}
    </section>
  );
}

/** The conversation and the message box, asked for only while the dock is unfolded. */
function DockBody({ team }: { team: TeamSummary }) {
  const room = useChatRoom(team.id);
  const scroller = useRef<HTMLDivElement>(null);
  const { ready } = room;
  if (!ready) {
    return (
      <div className="grid flex-1 place-items-center p-4 text-center text-ink-3">
        {room.error ? (
          <p role="status" className="grid justify-items-center gap-2">
            Couldn't load the chat. {room.error.message}
            <Button size="sm" onClick={() => void room.load()}>
              Retry
            </Button>
          </p>
        ) : (
          <p role="status">Loading the chat…</p>
        )}
      </div>
    );
  }
  return (
    <>
      <div ref={scroller} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pt-3 pb-2">
        <ChatFeed room={room} view={ready} scroller={scroller} compact />
      </div>
      <div className="shrink-0 border-t border-line p-2">
        <ChatComposer compact team={ready.team} onSent={room.add} />
      </div>
    </>
  );
}
