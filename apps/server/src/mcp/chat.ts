import { type Db, eq, projects } from '@agentome/db';
import { z } from 'zod';
import { RunTeam } from '../agents/team.js';
import { AppError } from '../errors.js';
import { chatRunOf, postAsAgent, readChat } from '../tasks/chat-run.js';
import { createTask } from '../tasks/service.js';
import { json, recipientOf, type Tool, tool, ToolRefusal } from './tools.js';

// The tools of an agent that answers in its team's chat (beta): it reads the chat, writes there,
// and starts a task for work. Apart from TOOLS: only the gateway, which offers them in a chat
// run alone, and its tests load them.

/**
 * The member of the run's team a key names, for the lead to write as it in the chat. Only the
 * run's own team: its record holds the members the lead runs.
 */
function memberOfRun(team: unknown, key: string): string {
  const parsed = RunTeam.safeParse(team);
  const member = parsed.success ? parsed.data.members.find((one) => one.key === key) : undefined;
  if (!member) {
    const keys = parsed.success ? parsed.data.members.map((one) => one.key).join(', ') : '';
    throw new ToolRefusal(
      keys
        ? `No member of your team has the key ${key}. Use one of: ${keys}.`
        : 'This run has no team members to write as: leave `as` out.',
    );
  }
  return member.agentId;
}

/** The chat a chat run answers in; refused to anyone but its own agent and on any other run. */
async function chatOfRun(db: Db, runId: string, agentId: string) {
  const run = await chatRunOf(db, runId);
  if (!run || run.agentId !== agentId) {
    throw new ToolRefusal(
      "Only the agent a run for the chat's messages is for writes in the chat.",
    );
  }
  return run;
}

/**
 * The tools of a chat run's own agent (beta), and only there: the gateway offers them to no one
 * else, and they are no agent's to allow or deny, as the chat is turned on for the team.
 */
export const CHAT_TOOLS: Tool[] = [
  tool({
    connector: 'Team chat',
    name: 'chat_read',
    title: 'Read the team chat',
    description:
      "What people and the team wrote in the team's chat since this run started (this run's own messages left out), oldest first. Pass the `next` of your last read as `after` to get only what is newer. Read it before you end the run, and answer what is marked forYou.",
    input: {
      after: z.iso
        .datetime()
        .optional()
        .describe('The next of your last read; leave it out for everything since the run started'),
    },
    readOnly: true,
    async run({ db, agentId, runId }, args) {
      await chatOfRun(db, runId, agentId);
      const read = await readChat(db, runId, args.after);
      if (!read) throw new ToolRefusal('This run is not for the team chat.');
      return {
        text: json(read),
        summary: `${read.messages.length} messages`,
        from: 'the team chat',
      };
    },
  }),
  tool({
    connector: 'Team chat',
    name: 'chat_reply',
    title: 'Write in the team chat',
    description:
      "Posts a message in your team's chat, where people read it: an answer, or a word to a member in the open (`to`). A lead may also write for a member it asked: with `as` set to a member's key it posts that member's answer as theirs, after you asked it with the Agent tool; write as a member only what it said.",
    input: {
      body: z.string().trim().min(1).max(20_000).describe('The message, in markdown'),
      to: z
        .string()
        .trim()
        .min(1)
        .max(60)
        .optional()
        .describe("A member's key, when the message is to that member"),
      as: z
        .string()
        .trim()
        .min(1)
        .max(60)
        .optional()
        .describe("A member's key, to post its answer as its own"),
    },
    readOnly: false,
    async run({ db, agentId, runId }, args) {
      const run = await chatOfRun(db, runId, agentId);
      const author = args.as ? memberOfRun(run.record, args.as) : agentId;
      const to = args.to ? recipientOf({ agentId: run.leadId, team: run.record }, args.to) : null;
      await postAsAgent(db, {
        teamId: run.teamId,
        runId,
        agentId: author,
        body: args.body,
        toAgentId: to,
      });
      return { text: 'Posted.', summary: args.body.slice(0, 200) };
    },
  }),
  tool({
    connector: 'Team chat',
    name: 'chat_create_task',
    title: 'Start a task from the chat',
    description:
      "Starts a task of your team for work a person asked for in the chat, and links it there; it runs as any task, yours unless you name an assignee. The title is short and says what the work is, in the person's language; never their whole message. The body is their request as they wrote it, with what the team needs from the chat.",
    input: {
      title: z.string().trim().min(1).max(80).describe('A short title, one line'),
      body: z.string().trim().min(1).max(20_000).describe("The person's request, in markdown"),
      project: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe("One of the team's projects, by name; needed when it has more than one"),
      assignee: z
        .string()
        .trim()
        .min(1)
        .max(60)
        .optional()
        .describe(
          "A member's key, for work of that member alone; leave it out for yourself, with your team if you lead one",
        ),
    },
    readOnly: false,
    async run({ db, agentId, runId }, args) {
      const run = await chatOfRun(db, runId, agentId);
      // One line, as a task list shows it.
      const title = args.title.replace(/\s+/g, ' ').trim();
      const listed = await db
        .select({ id: projects.id, name: projects.name, repositories: projects.repositories })
        .from(projects)
        .where(eq(projects.teamId, run.teamId));
      const wanted = args.project?.toLowerCase();
      const project = wanted
        ? listed.find((one) => one.id === wanted || one.name.toLowerCase() === wanted)
        : listed.length === 1
          ? listed[0]
          : undefined;
      if (!project) {
        throw new ToolRefusal(
          listed.length === 0
            ? 'Your team works in no project yet, so a task has nowhere to go. Say so in the chat: someone gives the team a project on its page.'
            : `Name the project: one of ${listed.map((one) => one.name).join(', ')}.`,
        );
      }
      if (!run.startedByUserId) {
        throw new ToolRefusal('Nobody started this run, so no task can be filed for them.');
      }
      const assignee =
        args.assignee === 'lead'
          ? run.leadId
          : args.assignee
            ? memberOfRun(run.record, args.assignee)
            : agentId;
      const made = await createTask(db, run.startedByUserId, {
        agentId: assignee,
        projectId: project.id,
        title,
        body: args.body,
        // The project's first repository, as a task the project takes in gets.
        repository: project.repositories[0] ?? null,
        run: true,
        source: 'chat',
      }).catch((error: unknown) => {
        if (error instanceof AppError) throw new ToolRefusal(error.message);
        throw error;
      });
      await postAsAgent(db, {
        teamId: run.teamId,
        runId,
        agentId,
        body: `Started a task: ${title}`,
        // A member's own task is to it.
        toAgentId: assignee === agentId ? null : assignee,
        taskId: made.task.id,
      });
      return {
        text: json({ task: { id: made.task.id, title }, run: made.run }),
        summary: title,
      };
    },
  }),
];
