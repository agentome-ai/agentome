import { PictureInPicture2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { t } from '../i18n';
import { formatUsd } from '../runs/run-data';
import { ApiErrorState } from '../session';
import { ViewOnly } from '../shell/everyone';
import { frame, PageHeader } from '../shell/page-header';
import { EmptyState, LoadingState } from '../shell/states';
import { BetaBadge } from '../ui/beta-badge';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { ChatComposer } from './chat-composer';
import { useChatRoom, useChatTeams } from './chat-data';
import { setChatDock, useChatDock } from './chat-dock';
import { ChatFeed } from './chat-feed';

// Team chat (beta): a person writes to a team as in a messenger. The agent they name
// with @ answers, or its lead, and starts a task when there is work. The page is
// that one conversation, oldest first, with the message box at the bottom.

/** /chat: the first team whose chat is on, or how to turn one on. */
export function ChatIndex() {
  const { teams, error, retry } = useChatTeams(true);
  if (error) {
    return (
      <>
        <PageHeader title="Team chat" />
        <div className={cn(frame.wide, 'pt-8')}>
          <ApiErrorState title="Couldn't load the team chats" error={error} onRetry={retry} />
        </div>
      </>
    );
  }
  if (!teams) {
    return (
      <>
        <PageHeader title="Team chat" />
        <LoadingState label="Loading team chats" />
      </>
    );
  }
  const first = teams[0];
  if (first) return <Navigate to={`/chat/${first.id}`} replace />;
  return (
    <>
      <PageHeader title="Team chat" />
      <EmptyState
        title="No team chat yet"
        preview="rows"
        action={
          <Button asChild>
            <Link to="/teams">Open Teams</Link>
          </Button>
        }
      >
        {t('chat.none')}
      </EmptyState>
    </>
  );
}

/** /chat/:teamId: the team's conversation, and the message box. */
export function ChatRoom() {
  const { teamId = '' } = useParams();
  const room = useChatRoom(teamId);
  const dock = useChatDock();
  const { ready, error } = room;

  const header = (title: string, actions?: ReactNode) => (
    <PageHeader
      title={title}
      titleIn="bar"
      crumbs={[{ label: 'Team chat', to: '/chat' }]}
      actions={actions}
    />
  );
  const signedOut = error?.code === 'unauthorized' || error?.code === 'two_factor_required';
  if (error && (!room.view || signedOut)) {
    return (
      <>
        {header('Team chat')}
        <div className={cn(frame.wide, 'pt-8')}>
          <ApiErrorState title="Couldn't load the team chat" error={error} onRetry={room.load} />
        </div>
      </>
    );
  }
  if (!ready) {
    return (
      <>
        {header('Team chat')}
        <LoadingState label="Loading the team chat" />
      </>
    );
  }

  const { team } = ready;
  const canWrite = team.canEdit !== false;
  const docked = dock?.teamId === team.id;
  return (
    <>
      {header(
        team.name,
        <>
          {/* The dock shows from 768 px, so the toggle does too; it holds one's own teams. */}
          {canWrite && (
            <Button
              variant="quiet"
              aria-pressed={docked}
              onClick={() => setChatDock(docked ? null : { teamId: team.id, collapsed: false })}
              className="aria-pressed:bg-selected aria-pressed:text-ink max-md:hidden"
            >
              <PictureInPicture2 aria-hidden="true" />
              Keep open on other pages
            </Button>
          )}
          <Button asChild variant="quiet">
            <Link to={canWrite ? `/teams?team=${team.id}` : `/teams/${team.id}`}>Team</Link>
          </Button>
        </>,
      )}
      <div className="flex min-h-[calc(100dvh-53px)] flex-col">
        <div className={cn(frame.wide, 'flex w-full flex-1 flex-col pt-4 pb-6')}>
          <div className="flex w-full max-w-190 flex-1 flex-col">
            <p className="mb-5 flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-ink-3">
              <BetaBadge />
              <span>
                {t(canWrite ? 'chat.answers' : 'chat.answers.read', { lead: team.lead.name })}
              </span>
              {ready.spentThisMonth > 0 && (
                <span className="tabular-nums">
                  {t('chat.spent', { usd: formatUsd(String(ready.spentThisMonth)) })}
                </span>
              )}
            </p>
            {/* Keyed by team: a switch of team arrives at its newest message. */}
            <ChatFeed key={team.id} room={room} view={ready} />
          </div>
        </div>
        {/* Pinned under the conversation; on a phone it stays above the tab bar, not under it. */}
        <div className="sticky bottom-0 z-10 border-t border-line bg-paper/85 backdrop-blur-md max-md:bottom-[calc(56px+env(safe-area-inset-bottom))]">
          <div className={cn(frame.wide, 'py-3')}>
            <div className="w-full max-w-190">
              {canWrite ? (
                <ChatComposer key={team.id} team={team} onSent={room.add} />
              ) : (
                <ViewOnly owner={team.owner} />
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
