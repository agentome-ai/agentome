# Teams

A team is a lead agent with members. You give the team a task; the lead splits it, hands the parts
to its members, and they work at the same time.

- [How a team works](#how-a-team-works)
- [Create a team](#create-a-team)
- [Members](#members)
- [Who sets the order](#who-sets-the-order)
- [Waiting for you at a step](#waiting-for-you-at-a-step)
- [Nested teams](#nested-teams)
- [Teams in the sidebar](#teams-in-the-sidebar)
- [The teams chart](#the-teams-chart)
- [A project's team](#a-projects-team)
- [The team run on the run page](#the-team-run-on-the-run-page)
- [Team chat (beta)](#team-chat-beta)
- [Change, duplicate or delete a team](#change-duplicate-or-delete-a-team)
- [Export and import a team](#export-and-import-a-team)

Free includes one team. Needs a license key for more than one, and so for nested teams.

## How a team works

A team's work happens in its lead's run, on the computer of the lead's owner.

1. A task goes to the team: you pick the team as who the task is for in **New task**, or the task is
   filed in a project whose team takes its tasks.
2. The lead reads the task and decides how to split it.
3. The lead gives each member an assignment: the goal, what to hand back, and the limits. Members do
   not see the lead's conversation, so each assignment stands on its own.
4. Members given work in the same step work at the same time. Each works with its own instructions,
   tools, skills and memory, and its tool calls act as that member.
5. Each member finishes with a report. The lead reads the reports, gives more work if needed, and
   ends the run with the result.

Members share the run's workspace and its branch. They commit their work there, and the lead pushes
and opens the change request unless an assignment says otherwise. A lead splits the work by files
when members share the branch.

![The Refunds delivery team page: the lead Payments backend, the member Checkout QA, and how the team sets its order.](img/team.jpg)

## Create a team

1. Open **Teams** in the sidebar and click **New team**.
2. Pick **Your agents**.
3. Enter a **Name**.
4. Under **Lead**, pick one of your active agents. Its runs are where the team works.
5. Click **Create team**. The team's page opens.
6. Next to **Members**, click **Add an agent** and pick the agents for the lead to lead.

### From the Development team template

The template creates five agents from role templates, and their team:

- **Development lead** leads. It writes what done means, splits the work, checks every report and
  opens one change request at the end.
- **Backend developer** and **Frontend developer** build, then **Code reviewer** reviews, then
  **QA engineer** checks every acceptance criterion. These are the team's three steps, in manual
  mode.

1. Open **Teams** and click **New team**.
2. Pick **Development team**, and change the **Name** if you like.
3. Click **Create team**. The team's page opens, with its agents and steps.

The agents are yours, like any agent made from a role template: change their instructions, steps
or members as you would any other. Five agents are what Free holds, so on Free the template works
only while you have no other active agents.

You can also start from an agent's page: in its **Team** section, click **Create a team it leads**.
That section also lists the team the agent leads and the teams it is in.

An agent leads one team at most.

## Members

A team's members are its lead owner's own active agents, since they run on that owner's computer. A
team has up to 10 members. An agent cannot be in its own team.

To take a member out, open its menu in **Members** and choose **Remove from team**. The agent stays,
with its memory, tasks and runs.

An archived member stays out of the team's runs; the other members go on without it.

## Who sets the order

Once a team has members, a chip on its page says who sets the order. Click it to choose under **Who
sets the order**:

- **The lead decides**: the lead decides who works on what, and when.
- **Steps you set**: you set the steps, and the lead follows them.

On the **List** view of **Teams**, the **Order** column shows **The lead decides** or **Steps**.

### Steps

With **Steps you set**, the page shows **Steps**, numbered in order.

- Each step has one or more agents. Click a member's name in a step to add it to the step or take it
  out. A step needs at least one agent.
- **Done when** says what done looks like for the step. Click **Say what done looks like** to write
  it; the lead reads it with the step.
- **Add a step** adds one at the end. To take a step out, open **Actions for step** and choose
  **Remove step**.

A step opens once every agent of the step before it has reported. The agents of one step work at the
same time. The lead may send work back to an agent of an earlier step.

A team with steps keeps at least one. When you switch from **The lead decides** to **Steps you
set**, each member gets a step of its own, in the team's order. A member you add later gets a new
step at the end. A team has up to 10 steps.

## Waiting for you at a step

You can have a team wait for you before it moves on. This is the lead's **Start a team step**
policy, under the **Team** connector in the lead's tools. It is **ask** unless you change it. See
[Agents](agents.md) and [Approvals and control](approvals-and-control.md).

When the policy is **ask**:

- With **The lead decides**, after the lead's first assignments have reported, the work after them
  waits for your approval, once per task. Before it asks, the lead writes in its reply what the
  members found and what comes next, so that you can decide.
- With **Steps you set**, each step waits for your approval before it starts.

The chip's menu says which applies: for example **Each one waits for your approval** or **They start
without your approval**.

The waiting step shows in **Approvals** and on the run page, like any other call that asks.

## Nested teams

Needs a license key.

A team can have, among its members, an agent that leads a team of its own. That agent is not a
member the lead calls inside its run. It is a lead under it, and it takes work down as a whole task.

The lists show such a team as part of the one above it, not as a team of its own: on **Teams** and
in the chart's **List**, the agents it leads sit under it, inside the top team. Its own page, with its
order and steps, opens from its menu on the chart.

1. The lead sees the agents under it that lead teams, and hands each one a task with the
   `assign_task` tool: a title and a description that stands on its own.
2. Each assigned task is a new task in the same project and the same repository, given to that lead.
   It gets its own run, with its own team. Its run shows **Another agent** under **Started by**.
3. The lead does not wait. It says in its reply what went to whom and ends its run.
4. When every task it assigned has ended, Agentome runs the lead again on its task, with their
   reports.

On the task page:

- The lead's task shows **Assigned**: each task it handed down, its agent and its status. The lead
  runs again with their reports once every one has ended.
- An assigned task says which lead assigned it and as part of which task. When it ends, its summary
  goes back to that lead.

Limits:

- A task can be split three levels deep: the first task, a task assigned from it, and one assigned
  from that. Deeper, the lead does the work in its own run or with its team.
- One task can have up to 10 assigned tasks.
- A lead assigns only to the leads directly under it in its own team.
- All of them are the same owner's agents: a team's members are always its lead owner's.
- Agentome refuses a change that would put a lead under itself.

If the monthly budget is spent, an assigned task is made but does not start, and the lead is told.

## Teams in the sidebar

**Teams** is the home page, at `/teams`. On the left are your agents, team by team, the lead first and marked
**Lead**; the agents a member leads sit under that member, inside the same team, and an agent in two
teams is in both. **No team** holds the rest. Each team shows how many agents it has, down to the
last level, and how much waits on you.

- Click the arrow beside a team to fold or unfold it. Every team starts folded; one opens when
  you click it, or when the address names it or an agent in it; **Fold all** and **Unfold all** do every team at once. A search
  opens every team it finds, by an agent's name or role or by the team's name.
- Click a team's name to see its work on the right: its lead and members, what waits on you, and
  every task of the team, each with whose it is. Click a member to see that agent's work alone.
- To give the team a task, open **Tasks**, click **New task** and choose the team: it goes to the
  lead, who splits it between the members.
- **Team settings** opens the team's page; **Teams chart** at the top opens the chart.

## The teams chart

**Teams chart**, at `/teams/chart`, shows your teams two ways: **Chart** and **List**.

![The Teams chart: Billing reviewer over Payments backend, which leads Checkout QA and Docs site frontend, and an agent in no team below.](img/teams.jpg)

### Chart

The chart reads from the top lead down: a lead over its members, and a member that leads agents of
its own over them, each branch in its own colour. Only a top team shows its name.

You arrange your own agents on it. Other people's agents are shown, not changed.

- **Drag** one of your agents onto another: the first goes into the second's team. An agent that
  leads no team yet gets one, named after it, with **The lead decides** as its order.
- Click the add button beside an agent to **Put an agent under** it.
- Open an agent's menu for **Move under…**, **Open** its team, or **Remove from** its team (**Take
  out from under** the member it is under).

**Your agents in no team** lists the rest. Drag an agent there to take it out of its team.

### List

The list has a row per top team: **Team**, **Lead**, **Members** and **Order**. **Members** names
everyone under the lead, down to the agents its members lead. Click a row to open the team.

## A project's team

A project can have a team that takes its tasks. On the project's page, pick the team from the team
chip, and choose who starts a new task: **A person starts it** or **The lead takes it**. Issues from
Jira go to the same lead, unless the Jira connection has an agent of its own.

When you give a project a team, its lead and every agent under it join the project, so their runs
reach its repositories, connections and knowledge. See
[Projects and tasks](projects-and-tasks.md#the-projects-team-and-who-starts-a-task).

## The team run on the run page

A team's run is the lead's run. **Runs** lists the lead alone; the run page shows the team.

![A team run: the Team section with a lane for Payments backend and one for Checkout QA on the run's timeline.](img/run-team.jpg)

- In the facts at the top, **Team** shows the members that took part.
- The **Team** section shows how many members took part, for example **1 of 2 took part**, and a
  lane for the lead and each member on the run's timeline. A bar marks each stretch a member worked;
  hover over it to see the assignment and how long it took. Next to each lane are its number of
  assignments, steps and minutes.
- Members the lead did not call are listed under **Not called yet** while the run goes, and **Not
  called in this run** after.
- **Plan** counts what members did in each step of the lead's plan, and their calls are in the
  transcript.

A task a lead assigned to a team below has a run of its own, on that task's page.

## Team chat (beta)

Team chat is one conversation with a whole team. You write to the team as you would to a colleague:
the lead answers, or the agent you name.

- **Turn it on** with the **Team chat** switch on the team's page. It is off for every team until
  someone turns it on, and marked **Beta**.
- **Write** under **Team chat** in the sidebar. Type `@` to write to one agent; the message
  then shows → and its name, and that agent answers itself.
- **No waiting for work.** An agent answers in the chat while it works on a task. It answers where
  its tasks run, so its computer, place or server seat has to be on. When an answer fails, the chat
  says so and links the reason.
- **Talk or work.** A greeting or a question gets a short answer in the chat and no task. Real work
  becomes a task with a short title the agent writes, in one of the team's projects, with a link in
  the chat. The task runs as any other, and what the lead and members say about it shows in the
  same timeline.
- **Keep open on other pages** keeps the chat in a dock while you move around the app.
- **Cost.** An answer counts against the budget of the agent that gives it. The chat shows what its
  answers cost this month; **Runs**, the dashboard and the agent's week show tasks only.

While a task's run goes, a comment you write in its thread waits for the run, which reads it as it
works, or the next run starts with it.

## Change, duplicate or delete a team

On the team's page:

- Click the name to rename the team.
- Click the **Lead** chip to give the team another lead: another active agent of the same owner that
  is not a member.
- **Duplicate** copies the team, named after it with "(copy)", together with copies of its lead and
  its active members, owned by you. The copies have the agents' setup, not their memory, tasks or
  runs. The copy counts as a new team, so it needs a license key.
- **Delete team**, then **Delete team** in the dialog, removes the team. The lead works alone
  again; the agents stay, with their memory, tasks and runs.

## Export and import a team

**Export** on the team's page downloads the team as a `.team.json` file: its name, who sets the
order and the steps, with its lead and active members as agent files, each with its role,
instructions, engine, model, budget, skills and tool policies. It holds no memory, tasks, runs,
projects or secrets.

To bring a team into another Agentome:

1. Open **Teams** and click **Import**.
2. Click **Choose a file** and pick the `.team.json` file.
3. Check the team, its agents and skills, and the tools that will run without asking you. Unlike an
   agent's import, a team keeps the tool policies of its file, the lead's team step included.
4. Click **Import team**.

The agents are made as yours, their skills join your skills, and the team opens. MCP servers you
don't have yet are named: an admin adds them, then you give them to each agent in its Tools &
policies. On Free, the import needs room for every agent and the team.
