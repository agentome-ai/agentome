<p align="center">
  <a href="https://agentome.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-dark.svg">
      <img src="docs/brand/logo-light.svg" alt="Agentome" width="260">
    </picture>
  </a>
</p>

<h3 align="center">Self-hosted AI employees on Claude Code and Codex.<br>Your servers, your tokens, your rules.</h3>

<p align="center">
  Hire an agent for any role, give it skills and tools, and assign it tasks.<br>
  It runs in a locked-down container on your server, asks a person before anything risky,<br>
  and keeps a record of every run with its cost.
</p>

<p align="center">
  <a href="https://github.com/agentome-ai/agentome/stargazers"><img src="https://img.shields.io/github/stars/agentome-ai/agentome?style=flat&color=111827" alt="GitHub stars"></a>
  <a href="https://github.com/agentome-ai/agentome/releases"><img src="https://img.shields.io/github/v/release/agentome-ai/agentome?label=release&color=111827" alt="Latest release"></a>
  <a href="https://hub.docker.com/r/agentome/agentome"><img src="https://img.shields.io/docker/pulls/agentome/agentome?color=111827" alt="Docker pulls"></a>
  <a href="https://www.npmjs.com/package/agentome"><img src="https://img.shields.io/npm/v/agentome?label=npm&color=111827" alt="npm package"></a>
  <a href="https://registry.modelcontextprotocol.io/v0/servers/io.github.agentome-ai%2Fagentome/versions/latest"><img src="https://img.shields.io/badge/MCP%20Registry-io.github.agentome--ai%2Fagentome-111827" alt="In the MCP Registry"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-111827" alt="License: Apache 2.0"></a>
</p>

<p align="center">
  <a href="#try-it-in-one-minute">Quick start</a> ·
  <a href="https://agentome.ai">Website</a> ·
  <a href="docs/guide/README.md">Documentation</a> ·
  <a href="https://agentome.ai/agents/">Agent catalog</a> ·
  <a href="#faq">FAQ</a>
</p>

<p align="center">
  <a href="https://agentome.ai"><img src="docs/img/run.gif" alt="Agentome at work: a backend developer agent is given a task, works through its plan, waits while a person approves its pull request, and leaves the result on the run." width="900"></a>
</p>

<p align="center"><sub>If Agentome looks useful to you, a ⭐ helps other teams find it.</sub></p>

## Try it in one minute

On Linux or macOS with Docker Engine 26+ and the Compose plugin:

```sh
curl -fsSL https://agentome.ai/install.sh | sh
```

Or with Node.js 20+:

```sh
npx agentome install
```

Open the address it prints, enter the setup code, create the administrator, and give your first
agent a task. Free for up to 5 agents and one team, with no time limit.
[Other ways to install](#install-options) · [Full guide](docs/guide/README.md)

## Why Agentome

Claude Code and Codex are great at doing the work. Agentome turns them into colleagues your
company owns.

- 🏢 **Agents belong to the company, not to one laptop.** Instructions, memory and history live on
  the platform. When the owner goes on holiday or leaves, the agent is handed over with its tasks
  and keeps working.
- 🔒 **Code and tokens stay in your network.** Agents reach GitLab, GitHub and Jira only through the
  server's MCP gateway, with a token that lives for one run. `git push` goes through a git proxy,
  only to branches under `agent/`.
- 🧱 **Closed containers.** No capabilities, a read-only root, resource limits, and a network that
  reaches only Agentome, the model vendor and hosts an admin allows. Everything else is refused and
  logged.
- ✋ **A person approves what matters.** Every tool is set to allow, ask or deny. "Ask" waits for
  approval on the web or on a phone.
- 🧾 **Every run is on the record.** Plan, transcript, tool calls, change requests and cost.
- 💳 **Uses what you already pay for.** Agents run on your people's own Claude or ChatGPT
  subscriptions. API keys are needed only for agents that work on their own.

### How it compares

|                               | Claude Code / Codex on a laptop | Agentome                                    |
| ----------------------------- | ------------------------------- | ------------------------------------------- |
| Where the agent's setup lives | One person's machine            | Your server, shared and versioned           |
| Integration tokens            | In the agent's environment      | On the server; agents get a one-run token   |
| Risky actions                 | Up to whoever is watching       | Allow / ask / deny per tool, with approvals |
| Several agents on one task    | Manual                          | Teams: a lead splits the work               |
| Record and cost of each run   | Local logs                      | Every run, with its plan, transcript, cost  |
| When the person leaves        | The agent leaves too            | Handed to someone else with its tasks       |

Unlike hosted agent platforms, the whole of Agentome runs in your network. Only the traffic to
the model leaves it, and the server never reports home.

## How it works

```mermaid
flowchart LR
  subgraph Company["Your network"]
    S["Agentome server<br/>agents, tasks, runs, approvals"]
    G["MCP gateway"]
    P["git proxy"]
    S --- G
    S --- P
    L["Person's place<br/>container: Claude Code or Codex<br/>under their subscription"]
    V["Server seat<br/>container: Claude Code or Codex<br/>with an API key"]
    J["Jira Data Center"]
    H["GitLab / GitHub"]
  end
  L -- "run, transcript" --> S
  V -- "run, transcript" --> S
  L -. "tools, by run token" .-> G
  V -. "tools, by run token" .-> G
  L -. "git push" .-> P
  G --> J
  G --> H
  P --> H
```

1. A task is filed in a project and goes to an agent, or to a team whose lead splits it.
2. The run starts in its owner's container while they are at work, or in the server seat when the
   agent works on its own.
3. The agent works in a clone of the project's repository, with the tools its policy allows.
4. Calls marked "ask" wait in Approvals. The run ends with a report, a branch and a change request,
   and the agent's memory carries what it learned to the next run.

## Features

<p align="center">
  <img src="docs/img/agent-dark.jpg" alt="The agent editor: an agent's instructions, its projects, the computer it runs on, its tools by policy, its cost this month and its skills." width="900">
</p>

- **Agents for any role:** developer, analyst, tester, technical writer, lawyer, manager. Start
  from a role template or the [catalog](https://agentome.ai/agents/), or import one from a file.
  Give it instructions, skills, MCP tools and memory, with every version kept.
- **Projects, tasks and runs:** each project has its agents, repositories, Jira connection and
  knowledge. Runs stream their plan and transcript live. Comments on a task go to its next run.
- **Teams:** a lead splits a task among members who work in parallel on the same branch. Teams can
  be nested and arranged by dragging on a chart.
- **Approvals and limits:** approvals with full context on the web and as phone push notifications,
  limits per run (time, turns, tokens), monthly budgets, and 30-day agent quality.
- **Schedules and handovers:** recurring tasks, and handing an agent to another person for good or
  until a date.
- **Integrations:** self-hosted GitLab, GitHub, Jira Data Center, Jira Cloud (through
  [jira-cloud-admin-mcp](https://github.com/agentome-ai/jira-cloud-admin-mcp)), any remote MCP
  server including OAuth ones, Anthropic and OpenAI keys or LiteLLM, and Keycloak sign-in.

<p align="center">
  <img src="docs/img/approvals-dark.jpg" alt="Approvals: an agent asks to open a pull request; the run so far, what the agent wrote, and Approve or Deny." width="900">
</p>

### Run it from Claude Code, Codex or n8n

Agentome is also an MCP server for the people who run it. Connect it and say what you want in
plain words: create an agent, give it skills and tools, build a team, file a task, approve what
waits.

```sh
claude mcp add --transport http agentome https://<your server>/mcp/manage --header "Authorization: Bearer <token>"
```

```sh
codex mcp add agentome --url https://<your server>/mcp/manage --bearer-token-env-var AGENTOME_TOKEN
```

For clients that start a program, such as Claude Desktop, use the
[`agentome`](https://www.npmjs.com/package/agentome) npm package, also in the
[MCP Registry](https://registry.modelcontextprotocol.io/v0/servers/io.github.agentome-ai%2Fagentome/versions/latest):

```sh
AGENTOME_URL=https://<your server> AGENTOME_TOKEN=<token> npx -y agentome mcp
```

In n8n, the community node [n8n-nodes-agentome](https://github.com/agentome-ai/n8n-nodes-agentome)
gives agents tasks, waits for results and decides approvals from a workflow.

<p align="center">
  <img src="docs/img/dashboard-dark.jpg" alt="The dashboard: agents at work, steps that wait for a person, projects with their week of runs and cost, work ready for review and runs that failed." width="900">
</p>

## Install options

The install script puts `compose.yaml` into `./agentome`, pulls
[`agentome/agentome`](https://hub.docker.com/r/agentome/agentome) and `postgres:16-alpine`, starts
them and prints the setup address with its code. `npx agentome install` does the same and adds
`agentome status`, `update`, `backup` and `logs`, but it does not turn on gVisor for places, so use
the script for a server with places.

By hand:

```sh
mkdir agentome && cd agentome
curl -fsSLO https://raw.githubusercontent.com/agentome-ai/agentome/main/compose.yaml
docker compose up -d
docker compose exec app agentome setup-code   # then open http://localhost:3000/setup
```

- **People's places** (a container per person, on the
  [`agentome/agentome-seat`](https://hub.docker.com/r/agentome/agentome-seat) image with Claude
  Code, Codex, Python, Java, Go, .NET and Node, for amd64 and arm64): put
  `AGENTOME_PLACE_LAUNCHER_URL=http://place-launcher:8080` in `.env` and run
  `docker compose --profile places up -d`.
- **Kubernetes:** manifests and a `places` component are in `deploy/kubernetes/`.
- **Operating it:** HTTPS, backups, updates and troubleshooting are in
  [deploy/OPERATIONS.md](deploy/OPERATIONS.md), every setting in [deploy/CONFIG.md](deploy/CONFIG.md).
  `agentome update` takes a backup first.

## Free and Enterprise

The core of Agentome is open source under the [Apache License 2.0](LICENSE): agents, projects,
tasks, runs, places and containers, approvals and policies, the MCP gateway and git proxy, every
integration. Free to install and use in any company, with no time limit. A license key adds what
larger teams need, and it is checked offline; the code that only a key unlocks is in
[`apps/server/src/ee/`](apps/server/src/ee/) under a commercial license.

|                                                 | Free    | Enterprise          |
| ----------------------------------------------- | ------- | ------------------- |
| Active agents                                   | up to 5 | as many as you need |
| Teams                                           | one     | any, nested         |
| People's places on your server, their computers | yes     | yes                 |
| Agents that work on their own, with an API key  |         | yes                 |
| GitLab, GitHub, Jira Data Center, MCP library   | yes     | yes                 |
| Approvals, per-run limits, cost of every run    | yes     | yes                 |
| Monthly budgets                                 |         | yes                 |
| Agent quality                                   |         | yes                 |
| Sign-in with Keycloak                           |         | yes                 |

To try Enterprise for 30 days, leave **Email me a 30-day trial key** ticked at the setup, or
select **Email me a trial key** in Admin → License: the key comes by email, with a button that puts
it in. To buy a key, write to [hello@agentome.ai](mailto:hello@agentome.ai) with the installation ID
from Admin → License.

## FAQ

<details>
<summary><b>Is Agentome open source?</b></summary>

Yes, open core. Everything outside the `ee/` folders is under the [Apache License 2.0](LICENSE), an
OSI-approved open-source license: use it, change it, ship it, also commercially. The Enterprise
edition in [`apps/server/src/ee/`](apps/server/src/ee/) is under a
[commercial license](apps/server/src/ee/LICENSE): free to run without a key, as Free, and its
features need a subscription. Delete that folder and the server builds and runs as the Community
edition, Apache 2.0 throughout.
</details>

<details>
<summary><b>Does my code leave my network?</b></summary>

The server, its database, integration tokens and the git proxy run in your network. What leaves is
what the agent sends to its model: prompts and the code it reads go to Anthropic or OpenAI, or to
your own gateway such as LiteLLM, just as with Claude Code or Codex used directly. The server itself
calls no service of ours.
</details>

<details>
<summary><b>Which models does it support?</b></summary>

Claude Code (Anthropic's models) and OpenAI Codex. In a person's place each runs on that person's
own subscription. An agent that works on its own uses an API key, directly or through LiteLLM, so
any model your gateway serves can be used.
</details>

<details>
<summary><b>Do I need an API key?</b></summary>

Not for agents that work with their owner: they use that person's subscription. Only agents that
work on their own need an API key.
</details>

<details>
<summary><b>Can it run behind a VPN?</b></summary>

Yes. It is built for networks where GitLab, Jira and the model gateway are reachable only inside the
company. The server needs to reach those and nothing else.
</details>

## Contributing

We read every issue. For now we take **issues, not pull requests**, so the code stays with one
copyright holder and the license stays simple. Bug reports, ideas ("here is the job I want done")
and questions are all welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities
privately as [SECURITY.md](SECURITY.md) says. Release notes are in [CHANGELOG.md](CHANGELOG.md).

<details>
<summary><b>Development</b></summary>

You need Node 22, pnpm (`corepack enable` picks the version from `package.json`) and Docker. Start
PostgreSQL 16 for the dev server:

```sh
docker run -d --name agentome-postgres -p 5432:5432 -e POSTGRES_USER=agentome \
  -e POSTGRES_PASSWORD=agentome -e POSTGRES_DB=agentome postgres:16
```

Then:

```sh
pnpm install
docker compose up -d --build                # the whole thing from this checkout, as agentome:local
pnpm --filter @agentome/server dev          # applies migrations, serves http://localhost:3000
pnpm --filter @agentome/web dev             # the web app on Vite, passing /api on to the server
pnpm typecheck && pnpm lint && pnpm test    # tests start their own PostgreSQL in Docker
pnpm --filter @agentome/db generate --name=<change>   # a migration after editing the schema
pnpm build                                  # the production build into dist/, as in the image
AGENTOME_HTTP_PORT=3100 deploy/smoke.sh     # builds the image and checks a fresh compose install
```

For the web app on Vite, start the server with `AGENTOME_PUBLIC_URL` set to Vite's address
(`AGENTOME_PUBLIC_URL=http://localhost:5173 pnpm --filter @agentome/server dev`): sign-in accepts
requests only from the public address. The server answers `/health`, `/ready` and `/openapi.json`.
The stack is Node 22 and TypeScript, Fastify, Drizzle on PostgreSQL 16, pg-boss, React with Vite and
Tailwind, Vitest and Playwright.
</details>

## Support the project

Agentome is a young project. If it saves you time, or you'd like to see where it goes:

- ⭐ **Star the repo.** It is the simplest way to help other teams find it.
- 💬 **Open an issue** with what you'd want an AI employee to do at your company.
- 📣 **Tell a colleague** who runs GitLab, Jira or Claude Code inside the company.

## License

Agentome is open core:

- Everything outside a directory named `ee` is under the [Apache License 2.0](LICENSE).
- The content of every `ee` directory, today [`apps/server/src/ee/`](apps/server/src/ee/), is the
  Enterprise edition, under the [Agentome Enterprise License](apps/server/src/ee/LICENSE).

[NOTICE](NOTICE) says the same. Parts taken from other projects keep their licenses; see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
