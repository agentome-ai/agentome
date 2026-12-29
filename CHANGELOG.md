# Changelog

What changed in each release of Agentome. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.5.2] - 2026-12-29

A security release: it closes the findings of an outside review of 0.5.1, on the server, on the
computers that run agents and in the installers. **Update the server and every computer's worker
soon.** Approving from Slack or Telegram now takes a token made for it. The database has two forward
migrations.

### Upgrading from 0.5.1

- **Docker Engine 28 or later is needed.** The installers and `agentome update` check it first and change nothing on an older one.
- **Back up first.** `agentome update --version 0.5.2` takes a backup itself; an update by hand runs `agentome backup` before it. Going back to 0.5.1 needs that backup. Nobody is signed out.
- **Update the worker on every computer**: `npx -y agentome@latest connect update https://<your server>`. Part of the fixes is in the worker, and an old one goes on without them. Computers marks it **Worker out of date**. Places on the server and the server seat take theirs with the server.
- **Claude Code 2.1.280 or later** on a computer: a run on an older one ends and says to run `claude update`.
- **On a Windows computer**, which has no sandbox, the person at it has to agree to runs too, beside the admin. The update of the worker asks; until then the computer takes no runs, and Computers says why.
- **A token no longer approves** agents' calls, unless it is made for that: a bot or an n8n workflow that approves needs a new token with the access **Read, write and approve**. Claude Code and Codex, connected to Agentome, can deny and answer, not approve.
- **Port 3000 answers the server's own machine only.** `agentome update` keeps it open where it was in use without a proxy on the same machine, and says so. An update by hand needs `AGENTOME_HTTP_PORT=0.0.0.0:3000` in `.env` for that.
- **The server seat needs gVisor**, or an admin's word that it may run without: `AGENTOME_SEAT_RUNTIME=runc`. `agentome update` writes it for a seat that ran so before, and says so.
- **On Kubernetes**, apply `deploy/kubernetes/places` again: a run is two pods now.

### Added

- **A token that approves.** API tokens have a third access, **Read, write and approve**, for your own bot in Slack or Telegram, or for n8n with the Agentome node as it is. It approves one call at a time. **Always allow**, letting a tool run without asking, new instructions an agent proposes and importing a team file stay in the browser. Whoever holds such a token approves as you: do not give it to an assistant.
- **Checked downloads.** The installers and `agentome update` check the files and the images of a release against its signatures before they start anything, and leave the installation as it was when a check fails. `--no-verify` is for a server that cannot reach what the check needs. A computer checks the worker its server hands out against the release on GitHub.
- The sidebar's right edge is dragged to any width from 200 to 400 px, or moved with the arrow keys; a double click resets it.

### Changed

- A project's **Development** network mode asks before it opens, as **Open** does, and says where code could go. **Closed** stays the default.
- Admin asks GitHub about a newer release when you select **Check for updates**, not each day by itself. `AGENTOME_UPDATE_CHECK=true` brings the daily check back, `false` takes the button away.
- `agentome update` gives a database with the default password one of its own.
- A run is stopped within about a minute when its agent's folder outgrows `AGENTOME_AGENT_DISK_GB`, and says so.
- An agent finds the documents of its task's project in the knowledge base, not of every project it is on.
- `/openapi.json` answers people who are signed in and API tokens.

### Security

- The worker keeps an agent's commits and reads its folder without running or following anything the agent could have put there.
- The networks of places, of the server seat and of their runs are closed to the server's own machine as well.
- On Kubernetes, the CLI with the person's sign-in and the agent's commands run in separate pods that network policies keep apart.
- Sign-in counts wrong passwords by account and takes each authenticator code once. Disabling a person ends their API tokens and disconnects their computers for good. The database keeps only hashes of sessions and of links for a new password.
- The record of what a run reached over the network is kept for each run apart.
- Every dependency with a known vulnerability is updated, and a release stops when an image has a high one that has a fix.

## [0.5.1] - 2026-12-24

Agents answer in the team chat live, beside the tasks they work on; admins read everyone's work;
a team goes into a file and back; Agents and Runs are back in the sidebar; and a set of fixes for
manual teams, gateway models and places on the server. The database has one forward migration.

### Upgrading from 0.5.0

- **Back up first.** `agentome update --version 0.5.1` takes one itself; an update by hand runs `agentome backup` before it. The server applies one migration at its start, forward only: which team's chat a run answers in. Going back to 0.5.0 needs that backup.
- **Update the workers with the server.** A place on the server and the server seat take the server's image as they start again. A computer's worker from 0.5.0 still works, but answers in a chat only between its runs, one at a time; update it with `agentome connect update` on the computer (Computers marks it **Worker out of date**) for answers beside a task.
- `POST /api/seats/:id/remove` is gone: a revoked seat leaves the list by itself.

### Added

- **Admins read everyone's work.** **Mine / Everyone's** on Teams, Agents, Tasks and Runs, for admins only, kept in the address as `?who=all`, with the owner beside each item. Someone else's team and its chat, agent, task and run open read only, and the server refuses to change them as before; **Transfer ownership** stays. `GET /api/teams?all=true`; teams, tasks and runs answer with `owner`, and one of them, or an agent, with `canEdit`. An agent's memory and its Approvals stay its owner's.
- **A team as a file.** **Export** on a team's page downloads `<name>.team.json`: the team's name, mode, steps and chat switch, with its lead and active members as agent files. **Import** on Teams shows the agents and the tools that will run without asking, then makes them and their team. Unlike an agent's import, a team's keeps the file's tool policies. Room on Free, budgets, steps and every skill are checked before the first agent is made. `GET /api/teams/:id/export`, `POST /api/teams/import`.

### Changed

- **Team chat, beta, answers live.** The agent named with **@** answers itself, with its own instructions and memory, and the lead answers the rest; neither waits for a task it works on. A worker asks for tasks and chat answers apart (`GET /api/seats/claim?lane=tasks|chat`), one of each at a time; a server seat without its docker guard still takes one run at a time. Chat answers are no longer listed in Runs, the dashboard, agents' cards, Computers and notifications; they still count in the agent's budget, and the chat shows what they cost this month. When an answer fails, the chat says whose and links the reason, and an owner stops an answer from the chat. A member answers only people with a grant on it; the lead answers for it otherwise.
- **Agents** and **Runs** are back in the sidebar: Teams, Agents, Tasks, Approvals, Runs, Team chat, Projects, Skills, Tools. The box at the foot of an agent's or a team's work on Teams is gone; a task starts from **New task** on Tasks, a project or an agent.
- Teams has **New team** in its header, also before the first team. On a phone it is left out, as on Teams chart.
- The guide describes and shows the interface of 0.5.x: Tasks, the task page, Teams as the home page, Tools, an agent's Model section, a project's Services and network modes, and the interface language, with every picture taken anew.

### Fixed

- A lead of a manual team gives work to a member its owner put in no step: each such assignment waits for the owner's approval, and the lead's instructions name these members. The worker refused them for the whole run with "works in step 0".
- An agent on a gateway connection such as LiteLLM saves with any model the gateway lists, for either engine: the editor offered Qwen, GLM or GPT for Claude Code, but the server refused to save it. Anthropic's and OpenAI's own APIs keep their models to their own engine, and the refusal names the model.
- An admin revokes another person's place on the server in **Admin → Computers**, in the browser only: the row offered it and the server answered "Seat not found". The place's container and volumes go, unless the person has a newer place. The row says whose place it is and offers only what the server takes.
- A revoked seat leaves Computers at once, with the ones revoked before; **Remove from the list** is gone.
- A place no longer says "Worker out of date" with the server seat's command: it takes the server's image when it wakes. **Connect the server seat** opens on the seat's own two commands, and `connect` in the seat's container names the second.

## [0.5.0] - 2026-12-14

Teams get a home page and a chat, each agent keeps its folders in a volume of its own, a project
picks how much of the internet its runs reach, Jira Data Center signs in with OAuth 2.0, and the
interface speaks Russian. The server seat runs each run in containers of its own. **Take a backup
first**: the database has four forward migrations,
and the server seat needs the new `seat-guard` service (see Upgrading from 0.4.9 below).

### Upgrading from 0.4.9

- **Back up first.** `agentome update --version 0.5.0` takes one itself, into `backups/before-update-<time>.tar.gz`; an update by hand runs `agentome backup` before it. The server applies four migrations at its start, forward only: a project's network mode, team chat, each person's language and Jira's sign-ins. Going back to 0.4.9 needs that backup.
- **Server seat:** take the new `compose.yaml`, with its `seat-guard` service and volume, and start the profile again (`docker compose --profile server-seat up -d`). Update the seat's image together with the server: a seat from before this release reports its runs by their own tokens, which the server now refuses. A seat without its guard runs no agent with a shell; its run fails with `sandbox_unavailable`. A `compose.local.yaml` that overrides the seat keeps `AGENTOME_SEAT_GUARD`. Where Docker has no gVisor, the runs go under runc and say so; `AGENTOME_SEAT_RUNTIME=runc` says it outright.
- **Places and the server seat:** each agent's folders move into a Docker volume of its own at its first run, copied from where they were; `AGENTOME_AGENT_DISK_GB` (default 20) bounds it, so plan the disk for it. One run of an agent goes at a time. Pull the new seat image ahead (`docker pull agentome/agentome-seat:0.5.0`) so the first runs do not wait for it.
- **Kubernetes:** apply the new manifests; there is no seat guard there, and the folders stay where they were.

### Security

- **The server seat runs each run's CLI and the agent's commands in containers of their own.** An agent with a shell on the server seat ran its commands beside the seat's connection, whose token takes the server agents of everyone: it could read the token and take another person's agent's run. Now the seat makes two containers for each run through its own docker guard, the new `seat-guard` service, as a person's place does: they mount only the run's folders and the CLI, never the seat's connection, and run under gVisor where Docker has it. Where it has not they run under runc, apart from the seat but on the host's kernel, and the run says so in its transcript (`weaker_isolation`). `AGENTOME_SEAT_RUNTIME` names the runtime instead (deploy/OPERATIONS.md, The seat's runs in containers of their own).
- A server seat's runs are reported by the seat's token only: the run's token, which the agent holds as its model key, no longer writes the run's transcript or ends it.
- The seat image's npm is 11, which has no cross-spawn, in place of the base image's npm 10 with cross-spawn 7.0.6 (CVE-2026-137199, exploitable on Windows alone).

### Added

- **Team chat, beta.** A team's page turns on its chat: one conversation with the team, where the lead answers, hands work to its members and starts a task only for real work. **@** writes to one agent of the team. A comment on a task while its run goes waits for the run to read it instead of being refused. **Keep open on other pages** docks the chat at the bottom right. The management MCP reads and writes it (`read_team_chat`, `write_team_chat`). Off, a team works as before.
- **A project's network mode**, set by an admin in the project's settings: **Closed**, as before; **Development** also opens PyPI, npm, GitHub, GitHub Container Registry and Docker Hub; **Open** any public host on any port. It applies to runs in places on the server. The company's addresses still open only by an exact host of the list. The egress proxy picks a change up within 15 seconds.
- **Each agent keeps its working folders in a Docker volume of its own**, in a person's place and on the server seat: it goes with the agent when the agent is given to someone else, a copy starts empty, and **Start fresh** on the agent's page deletes it. Each run still has containers of its own, deleted at its end. The volume holds no token, sign-in or key; `AGENTOME_AGENT_DISK_GB` (default 20) bounds it, dropping the repositories a run does not use, oldest first.
- **The interface in Russian**, first part: each person picks their language under **Account → Language** (the browser's, English or Russian), kept on their account and used on every device. Translated so far: navigation and ⌘K, sign-in and setup, Account, Help, and all of Admin. The rest follows in the next releases.
- **Jira Data Center with OAuth 2.0.** A Jira connection signs in with a personal access token, as before, or through an incoming application link of Jira: its client ID and secret, and the redirect URL to copy into Jira. The owner of the connection's agent (for a project's team, the lead's owner) signs in under **Settings → Jira accounts**, and the poll, the steps back to Jira and the agent's `jira_*` tools act as that person. A connection nobody signed in to says so, with who signs in and where. The guide's Integrations has the application link and the sign-in.
- **Coding plans of other vendors** in a person's place: GLM (Z.ai), Kimi, MiniMax and Qwen. `agentome-seat sign-in <plan> [--china]` in the place's terminal keeps the plan's key on the place's volume; an agent on Claude Code with the plan's model (`glm-5.4 · GLM Coding Plan` under **Model**) runs on it in its owner's place, straight to the vendor, never through the server. **Subscriptions** lists the plans signed in. The guide's _Coding plans of other vendors_ has the addresses and models.
- A place on the server says what each CLI there is signed in with: **Subscriptions** lists Claude Code (Claude Pro, Max, Team, Enterprise, or a long-lived token) and Codex (a ChatGPT account or an OpenAI API key), or that it is not signed in. The worker reads the plan from `claude auth status` and `codex login status`, never from the sign-in itself.
- A place and the server seat are told apart: **Admin → Computers** names each row's kind, **Place on the server** or **Server seat**, and while no server seat is connected an admin sees what it is and **Connect the server seat**. An agent set to **By itself** says its runs will wait while no seat is running.
- **Tasks filter by team**: **All teams** beside the project filter, kept in the address as `?team=`.
- The management MCP (`/mcp/manage`, `agentome mcp`) has 21 more of the API's routes as tools: archiving, bringing back and copying an agent; what a task changed; creating a project and taking an agent off one, and the hosts its runs were refused; which agents have a skill or an MCP server; code host connections; seats; people, the server's version and its log level. The API reference lists every tool.

### Changed

- **The web app's home is Teams** (`/teams`): the agents team by team, each folding, its lead first, with what waits on you; the picked agent's or team's work, where a step is approved, a result accepted and a task given as a message. The chart moved to `/teams/chart`. **Tasks** is one list grouped by Needs you, Working, Queue and Done, or by agent or project, with Accept and Retry in the row and a side panel on the result. The menu is Teams, Tasks, Approvals, Projects, Skills and Tools; the Dashboard is at `/dashboard`, and Runs and Agents are reached by address and ⌘K. Lists have search and filters kept in the address; Skills and Tools say which agents use each. Old links lead to their new place.
- A team a member leads shows inside the team above it, not as a team of its own in a list.
- An agent's **Model** section starts with what it runs on: **Claude subscription**, **ChatGPT subscription** or **API key or LiteLLM**. The coding agent (Claude Code or Codex) follows the connection and is asked only for a gateway such as LiteLLM, which serves both.
- A task's and a run's page fill the page's column, with the properties and results at its right edge.
- The sidebar's **Your agents** shows a failed agent until its run or task is opened, or for a day after the run ended.
- Teams chart opens folded, each lead's team opened from its arrow.

### Fixed

- An agent dragged or put under a lead whose team is in manual mode gets a step of its own after the others, as **Add an agent** gives it; it joined in no step and was never given work.
- A run's **Team** counts a member whose assignment is long: a tool input over 4,000 characters lost the member's name, and the member read as "Not called yet".
- A Jira connection's **Issues go to** lists the project's team only, not every agent left on the project.
- A queued run of an agent that works by itself says when it waits for the server seat, with the command that connects one; it said only "Waiting for a computer".
- An agent on a gateway connection, such as the company's LiteLLM, is offered every model the gateway serves, for Claude Code and Codex alike; a LiteLLM serving Qwen alone offered nothing. A connection that offers the engine nothing says so, with what to do.
- A model connection's models go by vendor, **Claude**, **GPT** or **Other**, in Admin → Models and under **Model**; a gateway's Qwen or GLM was listed under Codex.
- New model connection: **Connect** is no longer greyed out with nothing said; pressed with a field empty, it marks the field and says what to fill in.
- The code from the browser pastes into Claude Code's sign-in in a place's terminal: its prompt does not take a bracketed paste, so a one-line paste now goes without the marks. Ctrl+V pastes there too, and Ctrl+C copies what is selected.

## [0.4.9] - 2026-12-07

Admin is for admins only, and adding an MCP server says why it could not be reached. The database
does not change.

### Added

- Release notes: each release on GitHub carries its section of this changelog, and the documentation has a Release notes page made from the same file.

### Changed

- **Admin is shown to admins only.** A member no longer sees it in the sidebar, in ⌘K or on a phone's More, and an address of Admin, People, Connections, Models, License or Logs takes them to the Dashboard. The server refused them these pages' data before as well.
- **Computers** is in the menu under your name, and on a phone's More, for everyone: a member connects their computer or makes their place there. An admin finds it in Admin too.

### Fixed

- Adding an MCP server with **OAuth in the browser** said "does not publish how to sign in to it" when Agentome could not reach the server at all. It now says it could not be reached, and why. A certificate signed by an authority the server does not know, such as a company's own, is named as such, with a token too, and the message points to the company's root certificate through `NODE_EXTRA_CA_CERTS` (OPERATIONS.md, A company certificate authority).
- The image builds again: the base image moved to an Alpine without the PostgreSQL 16 client that backups use, so the image now takes Alpine 3.22.

## [0.4.8] - 2026-12-01

Who may come in and who is an admin can follow the company's Keycloak groups, an admin changes a
person's role in People, and MCP servers are added by admins. The database does not change. There is
no 0.4.7: it was tagged and not published, because a vulnerability of a dependency became known that
day.

### Added

- Admin, People: **Make admin** and **Make member** in a person's menu. It applies at once. Nobody changes their own role, so the installation always keeps an admin; a new admin who signs in with a password sets up two-step sign-in before they continue.
- Sign-in with Keycloak: `AGENTOME_KEYCLOAK_ADMIN_GROUP` names the realm's group whose people are admins, `AGENTOME_KEYCLOAK_USER_GROUP` the group whose people may come in. A group is named by its whole path, such as `/agentome/admins`, and read at each sign-in. Whoever is in neither is refused and gets no account. Without the settings nothing changes.
- An agent's **Tools & policies** says which of its MCP servers you have not signed in to, with a **Sign in** that comes back to the agent.
- Adding an MCP server asks **Who can use it**. With OAuth it is everyone until you change it, since each person signs in as themselves; with a token it is you alone.

### Changed

- **MCP servers are added and changed by admins.** Members sign in to the shared ones and give them to their own agents, as before. The servers members added for themselves keep working: their author can check and delete them, and an admin adds them anew to change them. `POST` and `PATCH /api/library/mcp` answer 403 to a member; an OAuth server added through the API without `visibility` is shared with everyone.
- The guide has the whole setup of Keycloak: the client, the groups, Keycloak alone without passwords, people who have a password already, and what to do when it does not work.
- A Keycloak sign-in whose ID token cannot be verified by the realm's keys is refused.

### Fixed

- Two admins who disabled each other at the same moment could leave the installation without one.
- A server seat can be revoked by any admin, not only by whoever connected it. If somebody who connected one has left or is an admin no longer, look in Admin, Computers.
- An invitation no longer works once whoever made it is not an admin.
- A check of an MCP server that answered late could bring back the address an admin had changed meanwhile, and people's sign-ins to the new address would have gone to the old one.

### Security

- cross-spawn 7.1.2 in the server (CVE-2026-137199, command injection on Windows). Agentome's images are Linux, where it does not work, and the server starts nothing through it. The npm in the seat image brings an affected copy too, until npm has one without it.

## [0.4.6] - 2026-11-30

An update takes a backup first, and says how to go back. The database does not change, and
neither do the server and the web app.

### Changed

- `agentome update` of the install script backs the database up into `backups/before-update-<time>.tar.gz` of the server's folder before anything else, and updates nothing when that fails; `--no-backup` goes without. The last ten of these stay. It prints the version, where the backup is and how to go back, also when the new release does not start, in place of the address of the setup. It works from your next update on: the command you have already takes the new script. The `agentome` program of npm does the same.
- `agentome backup` of the install script has the time in the file's name, backs up a stopped server too, and refuses a link, a device or a folder in the file's place.
- After an install, the script says how to show the secret key, to keep a copy of it.
- OPERATIONS and the guide say where a backup goes, that the installation ID, and so a license made out to it, comes from the secret key, how to put the key back, and that `docker compose down -v` needs a backup and a copy of the key.
- OPERATIONS: an installation from the repository with places runs the launcher, the guard, the egress proxy and the places' image from the source too, and how to update it.

### Fixed

- A backup that fails no longer empties the file of that name: it is written beside it and put in its place once it is whole. If you took two backups on one day with an earlier release, check that the file is not empty.

## [0.4.5] - 2026-11-30

Sign-in with Keycloak works from `.env` alone, and the documentation describes an update step by
step. The database does not change.

### Changed

- Updating and Rolling back in OPERATIONS say what an admin does each time: the `agentome` command, what an update interrupts, the place image's room on the disk, the other ways to update, and when going back needs the backup.
- CONFIG has the steps of sign-in with Keycloak for Docker and Kubernetes, and says which settings `.env` reaches.
- The README and the guide name Jira Cloud administration through jira-cloud-admin-mcp.

### Fixed

- With Docker Compose, `AGENTOME_KEYCLOAK_ISSUER`, `AGENTOME_KEYCLOAK_CLIENT_ID`, `AGENTOME_KEYCLOAK_CLIENT_SECRET` and `AGENTOME_PASSWORD_SIGN_IN` in `.env` reach the server. Before, `compose.yaml` did not pass them on, and nothing said so. If you passed them in `compose.local.yaml`, those lines may go.

## [0.4.4] - 2026-11-26

A skill can bring its files, the Library becomes two pages, and runs have no limits unless you
set them. The update adds one table to the database; it applies itself on start.

### Added

- A skill brings its files: scripts, templates and references beside its SKILL.md. **Upload a skill folder** on Skills, or `files` in `POST /api/library/skills` and in a new version (up to 3,000 files, 25 MB in all, 5 MB a file); a version without files keeps the previous one's. A run gets them read only beside the skill. An exported agent says its skills' files stay behind.
- Guide, Integrations: a Jira Cloud administrator agent with the open-source `jira-cloud-admin-mcp` server.

### Changed

- **Skills** and **MCP servers** are two pages in the sidebar and in ⌘K instead of the Library; old `/library` links lead to the page they name. An item's facts and the agents that use it stand in one line under its name. A server's tools are a line each, opening to the whole description, with a filter past eight.
- Run limits are off by default. `AGENTOME_RUN_MAX_MINUTES`, `AGENTOME_RUN_MAX_TURNS` and `AGENTOME_RUN_MAX_TOKENS` have no default, and an agent's Budget shows **No limit** where neither sets one; set, they work as before. Workers of earlier versions run such runs unchanged.
- The token limit no longer counts cache reads, for Claude Code and Codex: on a long run they were nearly all of the count.

### Fixed

- An MCP server with OAuth sign-in is added only when it says how to sign in to it; one that publishes no OAuth metadata is refused with that reason instead of staying in the list unusable.

## [0.4.3] - 2026-11-24

Tasks can be deleted, alone or several at once, and a place on the server checks its Claude Code
before a run. The update adds one column to the database; it applies itself on start.

### Added

- Delete a task from its page. It leaves the lists and takes no more runs; its runs and what they cost stay in the history and the budgets. A task from Jira does not come back when its issue changes. A task whose run is queued or going is not deleted: cancel the run first. Also `DELETE /api/tasks/:id` and `delete_task` in the management MCP server.
- Change or delete several tasks at once: on Tasks, select tasks with the boxes before them (or X on a row), then Mark as done, Move to review, Reopen or Delete. A task that cannot be changed stays selected, with the reason.

### Changed

- The task, project and team pages show Delete task, Delete project and Delete team as a button instead of in a menu of one item.

### Security

- A place on the server runs no Claude Code older than 2.1.280; such a run fails with `sandbox_unavailable` before it starts. That version and later were checked against links to the sign-in and file swaps racing a read or a write, with the place's own deny rules, and the check is part of the image's build checks.

## [0.4.2] - 2026-11-23

A fix release: since 0.4.0 a new place on the server could not start. **Update before you make
places**; places made before 0.4.0 were not affected. On Kubernetes, apply both
`deploy/kubernetes` and `deploy/kubernetes/places` (OPERATIONS, Updating on Kubernetes).

### Fixed

- A new place on the server connects to the server again. Since 0.4.0 the launcher gave it the app's address inside the installation, which the place refused as plain HTTP across a network, so making a place failed, with compose and on Kubernetes. Places connected before 0.4.0 kept working.
- A request's log lines no longer carry the fields of its earlier lines: a refused host's egress line showed the list entry and the bytes of the connection logged before it.

### Changed

- OPERATIONS, Updating on Kubernetes: take the release's manifests and apply the places' too, then wait for both rollouts; before, the section changed the app's tag alone and left the places' launcher, proxy, policies and roles on the old release. The image check names `<version>` instead of an old release.

## [0.4.1] - 2026-11-23

A security release: the fourth review's fixes that need no change in how you run Agentome. Every
connection a place makes through the egress proxy is now in the log, releases are signed and
scanned before they go out, and the docker guard, the egress proxy, the profile an agent reads and
the approval of new instructions hold harder. **On Kubernetes, apply `deploy/kubernetes/places`
with this release**: the launcher's new rights come with it.

### Security

- The egress proxy logs every connection it lets out, as it ends, with the entry of the project's list that let it out, the bytes each way and how long it lasted, and for plain HTTP the method, the path and the status; every refusal says why. Before, a host it let out was logged once a minute. HTTPS stays a host: the proxy does not decrypt TLS.
- Each release's images carry their build provenance and a software bill of materials, the npm package names the workflow run that published it, and the GitHub Release has `install.sh` and `compose.yaml` with signed `SHA256SUMS`. A release goes out only when gitleaks finds no secret in the tree and trivy finds no critical vulnerability with a fix in either image. How to check each is in OPERATIONS, Checking an image.
- The docker guard passes an image pull only by the image's name and tag, never an import from an address that could take the name of Agentome's own image. A container must name the places' runtime unless the installation chose `runc`, may carry only the security options a launcher sets, and runs as the place's user or its image's own.
- Approving an agent's proposal to rewrite its own instructions takes the browser: a personal token, such as the management MCP's, may deny one but not approve it. The self-review task marks what others wrote in it (task titles, run reasons, past reports, comments) as data, as the gateway does.
- No `@` in the profile's CLAUDE.md outside code can be read by Claude Code as an import, wherever it comes from (a task's thread, a past report, a skill's description) and whatever markdown is around it: one that is not part of an address becomes a full-width `＠`.
- A Codex agent in a place gives its commands the sandbox's environment only, never its own container's way out and its token.
- A host allowed from the refusals in a project's Network section reaches public addresses only (the list shows it as public only): a run chose its name, and its owner may point it at the company's network. A host an admin adds by its name keeps reaching the company's network. The egress proxy never reaches Google Cloud's metadata over IPv6 or AWS's pod identity agent, whatever name leads there.
- One event of the egress proxy the app cannot read (a host name with `_`) no longer drops the whole report with other runs' lines; the proxy also refuses such a name before it counts it.
- undici, through which the server reaches MCP servers, is 6.29.1, with the fixes for a server that crashes the process with a certificate it changes mid-connection. A run's own Docker is Docker 29.9.3.
- The git proxy's CI check follows an action in `.github` to one it uses outside it, and refuses a GitLab child pipeline made from a job's artifact or an include of the same project by its address. A `*.` host may no longer cover atlassian.net, ngrok.app, cloudfunctions.net, nip.io and similar shared domains. The MCP library reaches no cloud's metadata service, as the egress proxy does not. Proposed instructions with invisible characters or ones that turn text around are refused. The worker keeps no unread output of a Codex executor and closes a run server's connection on a line without end. The egress proxy counts a refused token asked again against its limit.
- On Kubernetes, a run's pod takes a connection only from its own place: before, any place reached any run's CLI container, with only the run's key between them. The places' namespace denies every connection no policy allows, the launcher checks that the RuntimeClass it is given runs gVisor, and the quota counts CPU and memory. **Apply `deploy/kubernetes/places` with this release**: the launcher's new rights (a run's NetworkPolicy, reading a RuntimeClass) come with it.

## [0.4.0] - 2026-11-22

A person's place on the server may now work while they are away, when they choose so in the
browser and an admin allows it. An agent can review its own last month and propose better
instructions, which land only on its owner's approval. Codex agents run in people's places again,
every command on Codex's own executor in the sandbox. The third security review is closed: places
on Kubernetes move to a namespace of their own, and the egress proxy, the model relay, the docker
guard and the git proxy's CI check hold harder. **Read the update notes in Security before you
update a server with places.**

### Security

- **On Kubernetes**, places, their launcher and their egress proxy move to a namespace of their own, `agentome-places`, where the launcher can no longer reach the app's database or its secret; Pod Security there refuses privileged and host pods. The launcher gets a key of its own instead of the installation's, and the server takes the client's address from the ingress controller only. **When you update** with places: apply `deploy/kubernetes/places` on its own, give the places their keys with `agentome places-key` and `agentome egress-key`, and point `AGENTOME_PLACE_LAUNCHER_URL` at the launcher (see the deploy guide); places made before are made anew, and people sign in to their CLIs again.
- Places run under gVisor unless an admin chooses the host's kernel with `AGENTOME_PLACE_RUNTIME=runc`; the launcher checks that the runtime it is given really is gVisor's, and a run's own Docker is checked the same way. **When you update** a server with places and no `AGENTOME_PLACE_RUNTIME` in `.env`, set it to `runsc`, or to `runc`, before people's agents run again.
- A project's services beside a place on Docker, such as its database, run under the places' runtime too; before, on a server with gVisor they ran on the host's kernel. A service made under another runtime is made anew when its place next gets its project's services; its volume stays.
- The places' egress proxy proves itself to the server with a key of its own, so a run cannot write into a project's Network section or ask about tokens, and one run's flood of bad tokens no longer cuts every place off. Cloud metadata addresses are refused under any name. Allowing a refused host now shows its whole name and asks first. The proxy's log counts a run's reached and refused hosts apart, so a flood of refused names cannot hide where a run got through.
- A run's own Docker is on a network of its own with the run's sandbox and the egress proxy alone, no longer on the place's network, where the place's worker talks to the server.
- The docker guard checks each call's body field by field against the fields a launcher sends, and passes Docker its own writing of it; a container it acts on must be a place's. The server itself now deletes the containers of a place's run it closed, so a worker that died no longer leaves the CLI container with the person's sign-in behind.
- The model relay for server runs on an API key keeps its limits before it reads a call, stops a run's calls once its agent's or project's month is spent, and counts the calls a run hangs up on and those of runs the server closed, so they show in costs.
- Codex agents run in people's places again: every command, edit and image read of Codex runs in the run's sandbox, on Codex's own executor, never beside the person's ChatGPT sign-in. Before each Codex run the worker checks, without a subscription, that a command really lands in the sandbox, and fails the run otherwise.
- A person's place keeps only their sign-in in `~/.claude` and `~/.codex`, before and after each run of their agents: settings, MCP servers and hooks there are taken out, so nothing a run writes there runs with the sign-in.
- In a person's place on the server, an agent's commands can no longer end up beside the person's sign-in: the CLI's container is marked so that nothing inside can unmark it, the CLI's file tools are kept out of its home folder, and a repository's CLAUDE.md can import only its own files.
- The git proxy's CI check closes three gaps: a GitLab `include` or component that names its project with a variable, a project whose CI file path the token cannot see, and a GitHub local action outside `.github`, now compared as its whole folder.
- A project's Network section refuses a star over a domain strangers share, such as `*.co.uk`, `*.amazonaws.com` or `*.github.io`: name the host in full. A repository's devcontainer and compose files are read up to 256 KB each, and `agentome mcp` takes `http://` only on this machine.

### Added

- **Work while I'm away**, in a person's place on the server: off until they turn it on in the browser, after a warning that a personal plan's terms may not allow use with nobody at it. An admin turns it off for everyone in Admin, Computers, with **Let people's places work while they are away**, on by default.
- An agent reviews its own work: **Start a review** in Quality, on the agent's page, gives the agent a task written from its last 30 days, the tasks that came back most and what people wrote. It writes its lessons into its memory and may propose new instructions with the new gateway tool `agent_propose_instructions`, which always asks its owner; Approvals shows the proposal as a diff. The management MCP has `start_agent_review`.
- A run started by a failed pipeline is told what to do with a failure outside its change, such as a runner or a missing secret: not to fix it, and to tell its owner which job failed and what a person must do.
- **Edit connection** in a connection's menu changes where it reaches: GitHub's owner, a GitLab address and group, or a Jira address, project key, filter and statuses. The project, the agent and the token stay.
- New team can start from the Development team template: it creates a Development lead, a new role template, with Backend developer, Frontend developer, Code reviewer and QA engineer, in three steps: build, review and test. The five agents fit Free.
- Each agent in the site's catalog has its own page with its instructions and every skill in full, so you can read what you import before you download it.
- The site, the README and the guide link the npm package, the MCP Registry record and the n8n node, and show `npx agentome install` as a second way to install.

### Changed

- A team's members can be put in another order on its page, from a member's menu or by dragging; the chart and the lists show that order. The project and team pages are as wide as the rest of the app.
- Places know the app as `agentome.internal`: an installation whose address ends in `.app` was reached around the egress proxy, where nothing answers, so a project's `.app` hosts failed and Codex lost the gateway's tools. An awake place is made anew once after the update.
- Compose names the places' network by its project, `agentome_places`, so two installations on one host stay apart.
- A place's image has `ripgrep` and `ps`, which Codex needs to search code and to start interactively.
- **Create token** is enabled before a name is typed, and says so when the name is missing.
- Admin and License stand in the same column as Admin's other pages.

### Fixed

- The terminal of a person's place on Docker opens again.
- A Codex run in a place without a repository starts again.
- The places' egress proxy starts on an update or a fresh install: compose waits for the app, which writes the proxy's key.
- Deleting a person's place on Docker removes its networks as well; before, each deleted place left one behind, and a server with many places could run out of Docker's networks.
- A new place whose pairing fails leaves no volumes or network behind.
- A kept folder's `.git/config` is written anew, never through a link the last run left.

## [0.3.0] - 2026-11-16

A run on your server now keeps the person's subscription apart from the agent's commands. Each run
in a place is two containers: the CLI container, with the official Claude Code or Codex and the
person's sign-in, and the sandbox, where every command the agent runs goes. Places and runs get a
kernel of their own under gVisor, a run may have a Docker of its own for its tests, and an agent's
push reaches its branch only after a check. The guide has new pages for deploying on your server
and for security.

### Added

- A CLI container and a sandbox for each run in a place. The CLI's `bash` and `git` pass every
  command to the sandbox, which has the task's repository and nothing of the sign-in. The CLI goes
  out to the model vendors under a token of its own; commands reach only Agentome and the hosts the
  project allows.
- gVisor for places and runs: `AGENTOME_PLACE_RUNTIME=runsc` on Docker, or a RuntimeClass on
  Kubernetes, where a run is one pod with both containers and the project's services.
- A Docker of a run's own, for testcontainers and compose stacks: with
  `AGENTOME_PLACE_DOCKER_RUNTIME`, a dockerd inside gVisor beside the sandbox, pulling through the
  egress proxy and deleted with the run.
- A project's **Network** section: the hosts its runs may reach, the hosts the proxy refused them
  in the last week with **Allow** beside each, and **Add public package registries**.
- `agentome rotate-key`, which seals every secret the database keeps under a new key, for one that
  may have leaked, and keeps the installation's id for its license.
- A docker guard in front of Docker's socket: the place launcher no longer holds the socket or runs
  as root, and the guard passes only the calls that make places and runs.
- `AGENTOME_COMPUTERS=false`, for agents on the server only, with no person's computer connected.
- Two-step sign-in with an authenticator app, without Keycloak, required of every admin; with
  Keycloak, password sign-in can be turned off.
- `agentome`, one program on npm: `npx agentome install` sets up the server with Docker Compose,
  and `agentome mcp` connects an MCP client to the server's management tools.
- The API is documented at `/openapi.json` and in the guide's reference.
- The guide's **Deploy on your server** and **Security** pages.

### Changed

- An agent's push lands first on a ref of the git proxy's own, on which no pipeline runs, and moves
  its branch only when it keeps the branch's history and leaves the CI configuration as the default
  branch has it: on GitLab the CI file and every file it includes, child pipelines too; on GitHub
  the `.github` folder and the local actions its workflows use.
- The egress proxy reads the server name of each tunnel and lets through port 443 only, unless a
  host is listed with another; it connects only to the address it checked.
- Places on Docker each have a network of their own, and a backup holds the database without the
  secret key.

### Fixed

- A place clones its task's repository where the server has an HTTPS address.
- A run in a place under gVisor starts at once, not after up to a minute.
- A place takes runs again after Claude Code's token expired and a sign-in check left its lock.
- The server seat reaches the internet only through the egress proxy.
- A task's repository gets credentials only when its project lists it, and a computer runs only
  what points at the server it was connected to.
- The API has a rate limit, and the images are signed.

## [0.2.0] - 2026-11-13

Agents now run in containers on your server. Each person gets a place of their own, where their
agents work under their own Claude or ChatGPT subscription while they are at work in Agentome, in a
closed network, beside the services their project needs. Installing a worker on people's computers
becomes an option for small teams. This release also closes the findings of an external security
review.

### Added

- People's places on the server. A person makes their place in Computers: a container the platform
  makes for them, with no capabilities and a read-only root. They sign in once to Claude Code or
  Codex in a terminal in the browser, and their agents run in it only while they have Agentome open
  and in use. A place sleeps when nothing runs and wakes for the next task, keeping its sign-in.
  Turned on with the `places` profile of `compose.yaml`, or the `places` component of
  `deploy/kubernetes`, where a place is a pod with two volume claims.
- Working folders that stay. In a place, an agent keeps one folder per repository between runs,
  with its dependencies and builds; what a run left uncommitted is saved to a branch first.
- The common toolchains in the place's image: Python 3.11, Java 21 with Maven, Go 1.27, .NET 8,
  gcc and Node 22.
- Services from the repository's devcontainer. Agentome reads the services a project's main
  repository lists in `.devcontainer` (a database, a queue), an admin approves the list, and a
  person's place runs them beside the agent, by their names. Only images run as they are: nothing
  built, privileged or mounting the host.
- A closed network for places. A place reaches only Agentome, the model's vendor and the hosts an
  admin allows on a project, through an egress proxy; everything else is refused.
- Place events in Admin → Logs: a place made, woken, put to sleep and deleted, its terminal
  opened and closed, its services started, and every host its proxy let out or refused, under the
  run or the place.
- The model key stays on the server. An agent that works by itself on the server seat calls its
  model through the server, with the run's own token; the key never reaches the seat.

### Changed

- An agent's **Where it works** reads **With its owner** (in their place or on their computer)
  and **By itself** (on the server seat, with an API key).
- Defaults that ask more: replying on a change request asks the owner first, as opening one and
  commenting in Jira do. An imported agent starts with the default tool policies, whatever its
  file says, and the import shows its instructions.
- `AGENTOME_TRUST_PROXY=true` trusts the one proxy in front, not any `X-Forwarded-For`; a number
  trusts that many. With the HTTPS proxy, plain HTTP answers the server's own machine only. The
  install script gives a new installation a random database password.

### Fixed

- Security. Every page carries a Content Security Policy, `nosniff`, a refusal to be framed and,
  over HTTPS, HSTS. A saved token, model key or MCP header goes only to the address it was entered
  for, and routes that take or show a secret work in the browser only, never with an API token.
  Approvals show the call's arguments whole, as sent, with every web address in them listed, and
  no key approves. Text from Jira issues and change requests reaches an agent as marked data, not
  as its task. On a computer, the person's home folder is closed to the agent but for its
  workspace and toolchains, and Claude Code loads none of the person's own settings into a run.
- The server seat runs without capabilities and with limits.
- Windows: git is called by its full path.

## [0.1.0] - 2026-11-12

The first public release. Agentome as it stands is described in [README.md](README.md), and how
to install, configure and update it in [deploy/OPERATIONS.md](deploy/OPERATIONS.md) and
[deploy/CONFIG.md](deploy/CONFIG.md).

### Added

- Agents as employees: made from a role template or a file, with instructions, skills from the
  library, MCP servers, memory kept on the server, a policy per tool and schedules.
  An agent can be handed to another person for good or until a date.
- Runs on an employee's computer under their own Claude Code or Codex subscription, while they
  are at work, or on the server with an API key, directly or through LiteLLM.
- Every task is filed in a project. A project has its agents, its team, its GitLab or GitHub
  repositories, its Jira Data Center connection, and knowledge read from the repositories'
  docs. A task works in the project's repository or in a folder on the computer that runs it.
- Tools only through the server's MCP gateway with a token that lives as long as the run;
  `git push` only through the server's git proxy, to branches under `agent/`; approvals of
  the calls a policy marks "ask", on the web and on a phone. What Jira, the code host, the
  knowledge and MCP servers answer reaches the agent marked as data, not as instructions.
- Computers on macOS, Linux and Windows. On macOS and Linux the agent's commands run in a
  sandbox; Windows has none, so a Windows computer takes runs once an admin allows it.
- Teams with a lead that splits a task between its members, and nested teams.
- Limits per run, monthly budgets, the cost of every run, an agent's quality over 30 days,
  logs and traces for admins, backups and restores from the command line.
- Managing Agentome from Claude Code or Codex: its management MCP server, with a personal
  token, sets up agents, teams, projects and schedules from a chat.
- Install with Docker Compose, or on Kubernetes with the manifests in `deploy/kubernetes`.
- Admin shows the running version, and says when a newer release is out.
- Free without a license key: up to five active agents and one team, on people's computers. Agents on the
  server, monthly budgets, quality reports, Keycloak sign-in and more agents need a key.
- Images for amd64 and arm64 on Docker Hub: `agentome/agentome` and `agentome/agentome-seat`.

[Unreleased]: https://github.com/agentome-ai/agentome/compare/v0.5.2...HEAD
[0.5.2]: https://github.com/agentome-ai/agentome/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/agentome-ai/agentome/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/agentome-ai/agentome/compare/v0.4.9...v0.5.0
[0.4.9]: https://github.com/agentome-ai/agentome/compare/v0.4.8...v0.4.9
[0.4.8]: https://github.com/agentome-ai/agentome/compare/v0.4.6...v0.4.8
[0.4.6]: https://github.com/agentome-ai/agentome/compare/v0.4.5...v0.4.6
[0.4.5]: https://github.com/agentome-ai/agentome/compare/v0.4.4...v0.4.5
[0.4.4]: https://github.com/agentome-ai/agentome/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/agentome-ai/agentome/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/agentome-ai/agentome/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/agentome-ai/agentome/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/agentome-ai/agentome/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/agentome-ai/agentome/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/agentome-ai/agentome/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/agentome-ai/agentome/releases/tag/v0.1.0
