import { useCallback, useEffect, useRef, useState } from 'react';
import { type ApiError, api, asApiError } from '../api';
import type { TeamSummary } from '../teams/teams-data';

// Team chat (beta) as the pages read it: one conversation of a team. A person writes, the agent
// they name with @ answers, or the lead, also while it works, and starts a task only for work; the comments in those tasks show here too, each with its task.

/** An agent of the team as the chat names it: `key` is what the lead calls it by. */
export type ChatAgent = { id: string; key: string; name: string };

export type ChatTeam = {
  id: string;
  name: string;
  lead: ChatAgent;
  members: ChatAgent[];
  owner: { id: string; name: string };
  /** False for an admin reading someone else's chat; absent from an older server. */
  canEdit?: boolean;
};

export type ChatMessage = {
  id: string;
  /** `comment`: written in the thread of a task the chat started; `task` names it. */
  kind: 'chat' | 'comment';
  author: { kind: 'person' | 'agent'; id: string; name: string };
  /** The agent it was written to: one a person picked with @, or a member the lead spoke to. */
  to: { id: string; name: string } | null;
  body: string;
  createdAt: string;
  task: { id: string; title: string; status: string } | null;
  /** A person's message: waiting until the agent it is for (or a task's run) reads it, then delivered. */
  delivery: 'waiting' | 'delivered' | null;
  /** The lead reads it, also when it is to a member: one archived, or not the writer's to use. */
  forLead: boolean;
};

export type ChatView = {
  team: ChatTeam;
  /** Oldest first within the page; the API pages newest first. */
  messages: ChatMessage[];
  nextBefore: string | null;
  /** Who is preparing an answer now, the lead first, and the agent of each task at work. */
  typing: { agentId: string; name: string }[];
  /** Whose last answer failed, with its run, which says why, when the person may see it. */
  failed: { agentId: string; name: string; runId: string | null }[];
  /** The answers going now that the person may stop: their own agents'. */
  stoppable: { agentId: string; name: string; runId: string }[];
  /** What the answers cost this month, in dollars; the tasks count apart. */
  spentThisMonth: number;
};

/**
 * The teams whose chat is on, the sidebar's channels: asked for only while Team chat is open,
 * so no other page waits on them. `error` is the failed request, for /chat to say so: an empty
 * list there would read as no team having its chat on.
 */
export function useChatTeams(open: boolean) {
  const [teams, setTeams] = useState<TeamSummary[]>();
  const [error, setError] = useState<ApiError>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setError(undefined);
    api<{ teams: TeamSummary[] }>('/api/teams')
      .then((found) => current && setTeams(found.teams.filter((team) => team.chatEnabled)))
      .catch((caught: unknown) => current && setError(asApiError(caught)));
    return () => {
      current = false;
    };
  }, [open, attempt]);
  const retry = useCallback(() => setAttempt((was) => was + 1), []);
  return { teams: open ? teams : undefined, error: open ? error : undefined, retry };
}

// While someone writes an answer, or a message waits to be read, the chat is asked again this
// often.
const pollMs = 4_000;

type Earlier = { messages: ChatMessage[]; nextBefore: string | null };

/**
 * A team's chat as the page and the dock show it: the newest page, asked again while someone is
 * typing or a message waits, and the earlier pages the person loads. Oldest first.
 */
export function useChatRoom(teamId: string) {
  const [view, setView] = useState<ChatView>();
  const [error, setError] = useState<ApiError>();
  // The pages past the first, asked for by the person. The poll asks for the first page only.
  const [earlier, setEarlier] = useState<Earlier>();
  const [earlierPending, setEarlierPending] = useState(false);
  const [earlierError, setEarlierError] = useState<ApiError>();
  // Only the newest load's answer lands, and only in the team it was asked for: after a switch of
  // team, or a send during a poll, an older answer would put back what has gone.
  const room = useRef(teamId);
  const latest = useRef(0);
  const inFlight = useRef(0);
  // The first page as last shown: a message that new ones push off it stays among the earlier
  // ones once those are loaded, so the conversation has no gap.
  const shown = useRef<ChatMessage[]>([]);
  useEffect(() => {
    shown.current = view?.messages ?? [];
  }, [view]);

  const load = useCallback(async () => {
    const mine = ++latest.current;
    inFlight.current += 1;
    try {
      const fresh = await api<ChatView>(`/api/teams/${teamId}/chat`);
      if (mine !== latest.current || room.current !== teamId) return;
      const dropped = shown.current.filter(
        (was) => !fresh.messages.some((message) => message.id === was.id),
      );
      setEarlier((was) => was && { ...was, messages: [...was.messages, ...dropped] });
      setView(fresh);
      setError(undefined);
    } catch (caught) {
      if (mine === latest.current && room.current === teamId) setError(asApiError(caught));
    } finally {
      inFlight.current -= 1;
    }
  }, [teamId]);
  useEffect(() => {
    room.current = teamId;
    setView(undefined);
    setError(undefined);
    setEarlier(undefined);
    setEarlierError(undefined);
    setEarlierPending(false);
    void load();
  }, [teamId, load]);

  /** The person's own message, shown at once; the load after it brings the answers. */
  const add = useCallback(
    (message: ChatMessage) => {
      setView((was) =>
        was && was.team.id === teamId && !was.messages.some((one) => one.id === message.id)
          ? { ...was, messages: [...was.messages, message] }
          : was,
      );
      return load();
    },
    [teamId, load],
  );

  const live =
    (view?.typing.length ?? 0) > 0 ||
    (view?.stoppable.length ?? 0) > 0 ||
    (view?.messages.some((message) => message.delivery === 'waiting') ?? false);
  useEffect(() => {
    if (!live) return;
    // A slow answer is not asked for again on top of itself.
    const timer = window.setInterval(() => {
      if (inFlight.current === 0) void load();
    }, pollMs);
    return () => window.clearInterval(timer);
  }, [live, load]);

  const before = earlier ? earlier.nextBefore : (view?.nextBefore ?? null);
  async function loadEarlier() {
    if (!before || earlierPending) return;
    const asked = teamId;
    setEarlierPending(true);
    setEarlierError(undefined);
    try {
      const page = await api<ChatView>(
        `/api/teams/${asked}/chat?before=${encodeURIComponent(before)}`,
      );
      if (room.current !== asked) return;
      setEarlier((was) => ({
        messages: [...page.messages, ...(was?.messages ?? [])],
        nextBefore: page.nextBefore,
      }));
    } catch (caught) {
      if (room.current === asked) setEarlierError(asApiError(caught));
    } finally {
      if (room.current === asked) setEarlierPending(false);
    }
  }

  // Oldest first; a message on the first page wins over its older copy.
  const ready = view?.team.id === teamId ? view : undefined;
  const newest = ready?.messages ?? [];
  const messages = [
    ...(earlier?.messages ?? []).filter((old) => !newest.some((one) => one.id === old.id)),
    ...newest,
  ];
  return {
    view,
    ready,
    error,
    messages,
    load,
    add,
    earlier: { before, loadEarlier, pending: earlierPending, error: earlierError },
  };
}

export type ChatRoomState = ReturnType<typeof useChatRoom>;
