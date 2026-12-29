# Integrations

Agents work in your own systems: GitLab and GitHub for code, Jira Data Center for issues, Jira Cloud
administration through an MCP server, any MCP server for the rest, and the model provider of your choice for agents on the server. This page shows
how to connect each one, and what agents can and cannot do through it.

- [How agents reach your systems](#how-agents-reach-your-systems)
- [GitLab and GitHub](#gitlab-and-github)
- [Webhooks for pipelines and reviews](#webhooks-for-pipelines-and-reviews)
- [Jira Data Center](#jira-data-center)
- [MCP servers](#mcp-servers)
  - [A Jira Cloud administrator](#a-jira-cloud-administrator)
- [Model connections](#model-connections)
- [Sign-in with Keycloak](#sign-in-with-keycloak)
- [n8n](#n8n)

## How agents reach your systems

Integration tokens stay on the server. An agent never holds them, on a person's computer or on the
server:

- Its tools (open a change request, read a pipeline's failures, comment on a Jira issue, call an MCP
  server) go through the server's MCP gateway, with a token that lives as long as one run.
- `git clone` and `git push` go through the server's git proxy, which adds the connection's token on
  the way to the host.

Each call goes by the agent's tool policy: allowed, asked, or denied. See
[Approvals and control](approvals-and-control.md#tool-policies).

## GitLab and GitHub

A connection belongs to a project. It gives the agents of that project access to the repositories
under one GitLab group or one GitHub owner, as the account the token belongs to. Only admins manage
connections, and a project must exist first (see [Projects and tasks](projects-and-tasks.md)).

![Admin, Connections: a GitLab group and a Jira project, each with its project, the account it acts as, and when it was checked.](img/connections.jpg)

### Prepare a token

Decide which account the agents act as. A bot account and a person's account both work. Whatever the
agents do (branches, change requests, comments) shows that account's name on the host.

- **GitLab** (self-hosted): a token with `api` scope for the group.
- **GitHub** (github.com): a fine-grained token with **Contents** and **Pull requests**, read and
  write, for the repositories the agents should reach. Leave out **Workflows**: without it GitHub
  refuses a push that changes `.github/workflows`, so an agent cannot rewrite what CI runs.

Give the account access only to what the agents need.

### Add the connection

1. Go to Admin → Connections and select **New connection**.
2. Under **Connect to**, pick **GitLab** or **GitHub**.
3. Pick the **Project**.
4. Under **For**, keep **Every agent of the project**, or pick one agent. An agent with a connection
   of its own acts as that account; the others use the project's.
5. For GitLab, fill in the **GitLab address**, such as `https://gitlab.acme.com`, and the **Group**,
   such as `acme/platform`. Subgroups are reached too. For GitHub, fill in the **Owner**: the user
   or organization, such as `acme`.
6. Paste the **Token** and select **Connect**.

The **Acts as** column shows the account the token belongs to once the token is checked. The row's
menu has:

- **Edit connection**, to change where it reaches: the owner, the address and group, or a Jira
  project, filter and statuses. The token stays unless the address changes;
- **Check the token**, to check it again and refresh the account;
- **Webhook settings**, for pipelines and reviews (see below);
- **Replace the token**, when it expires or is rotated;
- **Delete connection**. Agents of the project without a connection of their own then stop reaching
  its repositories.

The token is stored encrypted and never shown again.

### Cloning and pushing

A run clones the task's repository through the git proxy, on the computer that runs it. The agent
commits there and pushes back through the proxy. The proxy enforces four rules, whatever the agent
tries:

- It pushes only to branches named `agent/…`, such as `agent/add-readme`. It cannot push to `main`
  or any other branch.
- It cannot delete a branch.
- It cannot rewrite history. A push that does is refused, and the agent is told to rebase and push
  again.
- It cannot change what the pipeline runs. On GitLab that is the CI configuration file and every
  file of the repository it includes, the files of child pipelines (`trigger: include`) among them;
  on GitHub the `.github` folder and the local actions its workflows use (`uses: ./…`). The branch
  must carry them as the default branch has them now: an agent whose branch started before a person
  changed them there rebases onto it. A push that changes them is refused, and the agent says in its
  change request what a person should change.

The proxy checks a push before the branch moves. The commits land first on a ref of its own under
`refs/agentome/`, on which no pipeline runs; the branch moves to them only once they pass, and the
ref is deleted. So a pipeline never starts on a commit the proxy refused.

The proxy opens only for a run that is still working. When the run ends, is cancelled or reaches its
time limit, its access ends with it.

### What CI runs for an agent's push

A push to `agent/…` starts the repository's pipeline, as anyone's push does: that is how **Fix failed
pipelines** (below) learns the agent's change broke something. The pipeline is the one on your
default branch, but it runs the agent's code: its tests and the scripts its jobs call. So keep CI
secrets out of its reach:

- **GitLab**: mark every CI/CD variable a pipeline must not hand out **Protected**, and do not protect
  `agent/*`. Protected variables reach only pipelines of protected branches and tags.
- **GitHub**: keep deployment secrets in **environments** whose deployment branches are `main` or
  your release branches, not in repository secrets, which every workflow of every branch reads. With
  the token above, the agent cannot change the workflows themselves.

### Change requests

When its work is ready, the agent opens a change request: a merge request on GitLab, a pull request
on GitHub. It may open it as a draft.

**Open a change request** asks the owner first by default. The request waits in Approvals with the
title and description the agent wrote, and opens only when you approve it. You can change that in
the agent's **Tools & policies**.

The change request is linked on the task, with its state and its pipeline. With webhooks set up (see
below), the task follows it: when the change request is merged, the task is done.

The agent can also read a change request and its review, read a pipeline's failures, and reply on a
change request. Each is a tool with its own policy.

## Webhooks for pipelines and reviews

Webhooks tell Agentome when a change request or its pipeline changes. Without them, the task does
not learn that its change request was merged or its pipeline failed.

1. In Admin → Connections, open the connection's menu and select **Webhook settings**.
2. Copy the **Payload URL** and the **Secret**. The URL has the form
   `https://<your server>/webhooks/gitlab/<connection>` or `.../webhooks/github/<connection>`.
3. Add a webhook on the host with them.

**On GitLab**, in each repository's settings under Webhooks, or once in the group's settings where
your GitLab edition has group webhooks:

- URL: the **Payload URL**.
- Secret token: the **Secret**.
- Triggers: merge request events, pipeline events and comments.

**On GitHub**, in the organization's or the repository's settings, under Webhooks:

- Payload URL: the **Payload URL**.
- Content type: `application/json`.
- Secret: the **Secret**.
- Events: pull requests, pull request reviews, check suites and workflow runs.

The host must reach your Agentome server at its public address.

### What a project does with them

On the project page, **When something happens** has three settings:

- **Fix failed pipelines**: when the pipeline of an agent's change request fails, the agent runs its
  task again to fix it.
- **Address review comments**: when someone asks for changes on an agent's change request, or
  comments on it, the agent runs its task again.
- **Review people's change requests**: a change request a person opens becomes a review task for the
  agent you pick. It reads the change and leaves its review as comments, and pushes nothing.

A webhook starts at most three runs a day for one task, and only within the budgets.

## Jira Data Center

A Jira connection turns the issues of a Jira project into tasks of an agent or of the project's
team, and moves the issues as the work goes. Agentome polls Jira, so there is nothing to set up on
the Jira side. Jira Data Center 10 or newer is supported.

![The New connection dialog for Jira: the project, where issues go, the Jira address, the project key, a JQL filter, and the statuses to move the issue to.](img/connection-jira.jpg)

### Prepare a token or an application link

Agentome signs in to Jira in one of two ways:

- **Personal access token.** Make one for the account that may see, move and comment on the issues.
  Agentome moves issues and comments as that account.
- **OAuth 2.0.** No token of one person: the owner of the agent the issues go to signs in to Jira
  themselves, and Agentome acts as them. A Jira administrator creates the link once: in Jira, go to
  Administration → Applications → Application links, select **Create link**, pick **External
  application** and **Incoming**, give it a name, the **Redirect URL** that the New connection
  dialog shows (`<Agentome address>/api/connections/jira/oauth/callback`) and the **Write**
  permission. Jira shows a client ID and a client secret. Jira takes only an HTTPS redirect URL.

### Add the connection

1. Go to Admin → Connections and select **New connection**.
2. Under **Connect to**, pick **Jira**.
3. Pick the **Project**.
4. Under **Issues go to**, pick an agent, or **The project's team**: its lead gets the issues and
   splits them, and starts at once if the project says so.
5. Fill in the **Jira address**, such as `https://jira.acme.com`, and the **Project key**, such as
   `PAY`.
6. Optionally, fill in **Filter (optional)** with JQL that narrows the project's issues, such as
   `labels = ai-team`. Only issues that match become tasks.
7. Under **Move the issue to**, give the status names of your workflow for **On run start**, **On
   review** and **On merge**. The defaults are In Progress, In Review and Done. Use the names
   exactly as your workflow has them.
8. Under **Sign in with**, pick **Personal access token** and paste the **Token**, or pick **OAuth
   2.0** and paste the link's **Client ID** and **Client secret**. Select **Connect**.
9. With OAuth, the owner of the agent (for the project's team, the owner of its lead) opens
   **Jira accounts** in their menu and selects **Sign in**. Until they do, the connection's sync
   says who has to sign in, and nothing reaches Jira. Agentome renews the sign-in by itself; if
   Jira stops renewing it, it shows as **Not signed in** again.

An issue's summary and description reach the agent as data, not as its task: the run is told to do
the work the issue describes, with the issue's words in a marked block that it is told not to obey.
That makes a planted instruction much less likely to work, not impossible. When the project's lead
starts on new issues at once, anyone who can file an issue in the filter starts a run: keep the
tools that write outside on **Ask** for such an agent, or let a person start each task.

### How issues and tasks follow each other

- Every 5 minutes Agentome looks for new and changed issues under the filter. **Sync issues now** in
  the connection's menu does not wait. An admin can change the interval (see
  [Server settings](../../deploy/CONFIG.md#server-settings)).
- A new issue becomes a task, in the project's main repository. When the issue changes, the task's
  title and description follow.
- When a run starts, the issue moves to the **On run start** status.
- When the agent opens a change request, it is linked on the issue, and the issue moves to the **On
  review** status.
- When the change request is merged, the issue moves to the **On merge** status.
- When a run ends, its summary becomes a comment on the issue.

The agent can also read the issue and comment on it during a run. **Comment on the Jira issue** asks
the owner first by default.

If Jira refuses a step, the task shows the error, and later steps try again.

## MCP servers

Any remote MCP server can give agents more tools: a tracker, a wiki, a database. An admin adds it
once on the **Tools** page in the sidebar, then everyone gives it to their own agents. A member signs in
to a shared server, checks it again and picks it for their agents; adding a server, changing its
address or token, and sharing it are for admins.

### Add a server

1. Open **Tools** and select **Add an MCP server**.
2. Fill in the **Name**, in lowercase, such as `tracker`. Its tools reach the agent as
   `tracker__<tool>`.
3. Fill in the **Address** of the server, such as `https://mcp.acme.com/mcp`. It must be a remote
   server over streamable HTTP.
4. Under **Sign-in**, pick one:
   - **A token**: paste it in **Token**. Agentome sends it as `Authorization: Bearer` and the token.
     Another scheme, such as Basic, can be typed whole. The token is optional.
   - **OAuth in the browser**: each person signs in with their own account.
5. Under **Who can use it**, pick **Everyone** or **Only me**. With OAuth it is **Everyone** until you
   change it: each person signs in as themselves. With a token it is **Only me**; shared with
   **Everyone**, everyone's agents call the server with that one token.
6. Describe **What it does**, so others know when to use it.
7. Select **Add server**, or **Add and sign in** for OAuth.

Agentome checks the server and lists its tools, a line each; click a tool to read all of what it
says it does, and past eight tools **Filter tools** finds one.

![An MCP server open: its address, its sign-in, who added it, who it is shared with, which agents use it, and the tools it listed.](img/library-server.jpg)

### Secrets stay on the server

A server's token is kept on the Agentome server, encrypted, and is not shown again. It never reaches
a person's computer: an agent calls the server's tools through the MCP gateway, which adds the
token.

### Share it and give it to agents

A server added for **Only me** can be used only by the admin who added it, until they select **Share
with everyone** in its menu. Then everyone can give it to their agents.

To give a server to an agent, open the agent's **Tools & policies** and pick it in **Add an MCP
server**. Its tools then appear under its name, and each asks first until you set it otherwise.

The server's menu also has **Check again**, to read its tools again after it changed, and, for
whoever added it and for admins once it is shared, **Delete**.

Servers that members added for themselves before this was the admins' still work. Their author can
check and delete them, and an admin adds them anew to change them.

### OAuth sign-in per person

With **OAuth in the browser**, each person signs in once with **Sign in** on the server's page in
**Tools**, and their agents use their account. A person who has not signed in sees **Not signed
in**, and the server lists its tools after they sign in. An agent's **Tools & policies** says so too,
with a **Sign in** that comes back to the agent.

Sign-ins are personal. When an agent passes to another owner, the new owner signs in again to the
servers it uses.

The server's authorization server must accept Agentome's return address. If the sign-in stops at
once with `invalid_request`, see
[MCP servers that sign in with OAuth](../../deploy/OPERATIONS.md#mcp-servers-that-sign-in-with-oauth).

Adding a server says why it was refused. **does not publish how to sign in to it**: the server
answered but has no OAuth; add it with **A token**, such as a LiteLLM key for a server behind
LiteLLM. **could not be reached**: Agentome got no answer at all. When the reason is a
certificate **signed by an authority this server does not trust**, an admin gives Agentome the
company's root certificate: see
[A company certificate authority](../../deploy/OPERATIONS.md#a-company-certificate-authority).

### A Jira Cloud administrator

[jira-cloud-admin-mcp](https://github.com/agentome-ai/jira-cloud-admin-mcp) is an open-source MCP
server for Jira Cloud administration: projects, issue types, custom fields, screens, workflows,
schemes, permissions, groups and Automation rules. It has one read tool, and a change tool for
each area, such as `change_fields` or `change_permissions`. So the agent's policies can let it
edit fields while every permission change waits for you.

1. Run it over HTTP on a host the Agentome server reaches:
   `npx -y jira-cloud-admin-mcp --http --host 0.0.0.0 --port 8080`. It keeps no credentials;
   each call brings its own.
2. Make an API token for a Jira administrator's account at
   [id.atlassian.com](https://id.atlassian.com/manage-profile/security/api-tokens).
3. As an admin, in **Tools**, select **Add an MCP server**:
   - **Address**: `http://<host>:8080/mcp?site=<your site>.atlassian.net`.
   - **Sign-in**: **A token**, typed whole as `Basic ` and the base64 of `email:api-token`.
4. Add its three skills from its repository's `skills` folder with **Upload a skill folder**:
   `jira-cloud-admin`, `jira-automation-rules` and `jira-change-safety`.
5. Make the agent and give it the server and the skills. In **Tools & policies**, set the read
   tools to **Allow** and each `change_*` tool to **Ask**, or to **Allow** for an area you trust it
   with.

Each change then waits in **Approvals** with the operation, its body and the agent's reason.
Try it on a test site first: an approved change is live in Jira at once.

## Model connections

Agents on people's computers run under their owner's own Claude or ChatGPT subscription, and need no
model connection. An agent that works on the server, by itself, needs one: an API key that the
company pays for.

![Admin, Models: two model connections with their address, how many models each lists, and when they were checked.](img/models.jpg)

### Add a connection

1. Go to Admin → Models and select **New connection**.
2. Give it a name.
3. Pick the kind:
   - **Anthropic**: Claude models, for Claude Code.
   - **OpenAI**: GPT models, for Codex.
   - **Gateway**: a gateway such as LiteLLM, with every model it lists, for Claude Code and Codex
     alike. Fill in its address, such as `https://litellm.acme.com`.
4. Paste the **API key**. Use a key made for agents, with a spending limit at the provider: it is
   what a leak could cost.
5. Select **Connect**. Agentome lists the connection's models to check the key, and keeps the key
   encrypted.

![The New model connection dialog: a name, the kind Gateway, the gateway's address and an API key.](img/models-new.jpg)

The row's menu has **Models**, the models the connection offers, **Check now**, **Edit**
and **Delete**. Deleting a connection erases its key, and agents on its models cannot work on the
server until they get another one.

### Put an agent on the server

Needs a license key.

In the agent's **Model** section:

1. Under **Runs on**, pick **API key or LiteLLM**.
2. Pick the **Model connection** and the **Model**. For a gateway such as LiteLLM, **Coding agent**
   stays on **Claude Code** unless you want Codex.

The server needs a seat that runs the agents. An admin starts it once; see
[Agents on the server](../../deploy/OPERATIONS.md#agents-on-the-server) and
[Computers](computers.md).

## Sign-in with Keycloak

Needs a license key: without one the server logs a warning at start and people sign in with their
passwords. It works while the key holds and in its 14 days of grace.

People sign in with the company's Keycloak, beside their passwords or instead of them, and groups of
the realm can say who may come in and who is an admin.

### Set it up

1. Apply the license key in Admin → License.
2. In the realm, open **Clients** and create an OpenID Connect client, such as `agentome`:
   - **Client authentication** on, **Standard flow** alone;
   - **Valid redirect URIs**: `<AGENTOME_PUBLIC_URL>/api/auth/callback/keycloak`;
   - the default client scopes stay: `profile` and `email` are needed.

   Its secret is on the **Credentials** tab.

3. Give the server three settings, all or none. With Docker Compose, put them in `.env`:

   ```text
   AGENTOME_KEYCLOAK_ISSUER=https://sso.acme.com/realms/acme
   AGENTOME_KEYCLOAK_CLIENT_ID=agentome
   AGENTOME_KEYCLOAK_CLIENT_SECRET=<the client's secret>
   ```

   and run `docker compose up -d`, which makes the server anew with them. `docker compose restart`
   does not read `.env` again. The issuer is the one the realm gives itself, as `issuer` at
   `<issuer>/.well-known/openid-configuration`.

   On Kubernetes, add the issuer and the client ID to the settings in `kustomization.yaml`
   (`- AGENTOME_KEYCLOAK_ISSUER=https://…`), and the secret to the Secret `agentome`:

   ```sh
   kubectl -n agentome patch secret agentome --type merge \
     -p '{"stringData": {"AGENTOME_KEYCLOAK_CLIENT_SECRET": "<the client secret>"}}'
   kubectl apply -k deploy/kubernetes
   kubectl -n agentome rollout restart deploy/agentome
   ```

4. Open the sign-in page: it offers **Sign in with Keycloak**.

The server itself calls the issuer's address, so it must resolve and answer from the container. For a
certificate of the company's own authority, see
[A company certificate authority](../../deploy/OPERATIONS.md#a-company-certificate-authority).

### Groups of users and admins

There are two roles, member and admin. Without groups, anyone the realm lets in gets an account on
their first sign-in, as a member, and admins are made in Admin → People. With groups:

| In the realm the person is in | In Agentome            |
| ----------------------------- | ---------------------- |
| the group of admins           | comes in, as an admin  |
| the group of users            | comes in, as a member  |
| both                          | comes in, as an admin  |
| neither                       | is refused, no account |

1. In the realm, open **Groups** and make the two, such as `users` and `admins` in a group
   `agentome`. Put people in them. Include yourself in `admins`: your own role follows the group too.
2. Open **Clients**, `agentome`, **Client scopes**, `agentome-dedicated`. Select **Configure a new
   mapper** (**Add mapper**, **By configuration** where there is one already) and **Group
   Membership**. Give it a name, and:
   - **Token Claim Name**: `groups`;
   - **Full group path** and **Add to ID token** on.
3. To check it before anyone depends on it, open **Client scopes** of the client, **Evaluate**, pick a
   person and see **Generated ID token**: `groups` lists `/agentome/admins` or `/agentome/users`.
4. Add the settings beside the other three, and run `docker compose up -d`:

   ```text
   AGENTOME_KEYCLOAK_ADMIN_GROUP=/agentome/admins
   AGENTOME_KEYCLOAK_USER_GROUP=/agentome/users
   ```

   On Kubernetes, add them to the settings in `kustomization.yaml`.

Each works without the other. With the group of admins alone, anyone the realm lets in is at least a
member. With the group of users alone, roles stay as Admin → People has them, and everyone, admins
too, must be in it: check the path and the mapper first, since with a wrong one no admin with
Keycloak alone gets in.

- A group is compared by its whole path: a subgroup, or a group of the same name elsewhere, is not it.
- A token without the claim counts as in no group, since that is what a person in no group brings.
- Groups are read at each sign-in through Keycloak. Taken out of the group of admins, a person is a
  member from that sign-in on, also when it is refused. Until then, and for whoever does not try, a
  session, an API token, a computer and a password go on. To take everything away at once, use
  **Disable** in Admin → People; **Make member** takes the role alone.
- **Make admin** and **Make member** hold until the person's next sign-in through Keycloak, when there
  is a group of admins.
- A sign-in with a password asks no group.
- With a group of admins, the last admin who can sign in stays one and comes in, with a warning in the
  server's log: a wrong path takes the role from the others, not from the last. Put it right, and they
  are admins again at their next sign-in. An admin who has a password and never came through Keycloak
  comes in with the password.

### Keycloak alone, without passwords

To have everyone sign in through Keycloak, with the second factor the realm asks for (an OTP or
WebAuthn in its **Authentication** flows), set `AGENTOME_PASSWORD_SIGN_IN=false` the same way. Do it
once each admin has signed in through Keycloak at least once, so their accounts are joined. From then
on the server takes no password, the sign-in page offers Keycloak alone, and invitations are not made
or accepted.

When Keycloak is down, or the license that covers it lapses, set it back to `true`: whoever has a
password here comes in with it. Where a group makes the admins, keep one who has a password in it, the
first admin for one, so that an admin is among them.

### People who have a password already

A Keycloak sign-in joins an account of the same email only when both sides vouch for the address:
Keycloak has it as **Email verified**, and here it is the first admin's or one an invitation was made
out to. An account made from an open invitation, or whose owner changed its email, keeps its password
only, and its owner is told so. A disabled person stays out, whatever the realm says. Signing out of
Agentome does not sign a person out of Keycloak.

### When it does not work

| What you see                                                               | What it is                                                                                                                                                                                             |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| No **Sign in with Keycloak** on the sign-in page                           | No license key holds, or the settings did not reach the server: `docker compose exec app printenv AGENTOME_KEYCLOAK_ISSUER` prints the issuer when they did                                            |
| Keycloak says **Invalid parameter: redirect_uri**                          | The redirect URI of the client is not `<AGENTOME_PUBLIC_URL>/api/auth/callback/keycloak`, or `AGENTOME_PUBLIC_URL` is not the address people open                                                      |
| **in no group that may use Agentome**                                      | The person is in neither group, the path in the setting is not the group's, or the token has no `groups`: check the mapper with **Evaluate**. The server's log says whether the claim came (`"claim"`) |
| **An account with your email exists, but its address was never confirmed** | See [People who have a password already](#people-who-have-a-password-already)                                                                                                                          |
| An admin came in as a member                                               | They are not in the group of admins by its exact path, **Full group path** is off, or the mapper is missing                                                                                            |
| The server does not start: **must be the path of the group from the root** | The group's setting is not a path: it begins with `/` and has no `/` at its end                                                                                                                        |

## n8n

The community node [n8n-nodes-agentome](https://github.com/agentome-ai/n8n-nodes-agentome) lets an
n8n workflow give an agent a task when something happens elsewhere, wait for its result, approve or
deny a call, answer a question, and start when a run ends or an approval waits. With n8n's own Slack
or Telegram nodes, that brings approvals to your messenger.

1. In n8n, open **Settings → Community nodes → Install**, enter `n8n-nodes-agentome` and confirm.
2. In Agentome, make a personal API token: open the menu under your name and choose **API tokens**.
   The nodes act as you; a **Read only** token can only read. For **Approve**, pick the access **Read,
   write and approve**: any other token is refused. Leave **Always Allow This Tool** off, since a tool
   is allowed for good in the browser only.
3. In n8n, add an **Agentome API** credential with your server's address and the token.

The node's [README](https://github.com/agentome-ai/n8n-nodes-agentome#readme) lists its
operations.
