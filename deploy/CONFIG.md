# Configuration

Agentome reads its settings from environment variables. Every setting has a default, so a
fresh install needs no `.env` file. An empty value counts as unset.

With Docker Compose, a setting in `.env` reaches the server when `compose.yaml` names it: those
in `.env.example`, and the places' (`AGENTOME_PLACE_…`, `AGENTOME_PLACES_MAX`,
`AGENTOME_SERVICE_REGISTRIES`). Give any other one to the `app` service in `compose.local.yaml`
([Configuring](OPERATIONS.md#configuring)). On Kubernetes a setting goes into
`kustomization.yaml`, a secret one into the Secret.

## Server settings

| Variable                             | Purpose                                                                                                                                                                                                                                                                                                                   | Default                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `AGENTOME_DATABASE_URL`              | PostgreSQL 16 connection string (`postgres://` or `postgresql://`)                                                                                                                                                                                                                                                        | `postgres://agentome:agentome@localhost:5432/agentome`                         |
| `AGENTOME_DATABASE_URL_FILE`         | File that holds the connection string, for Docker secrets; surrounding whitespace is ignored                                                                                                                                                                                                                              | None                                                                           |
| `AGENTOME_LISTEN`                    | Address and port the server listens on, `host:port`; an IPv6 host in brackets, `[::]:3000`                                                                                                                                                                                                                                | `0.0.0.0:3000`                                                                 |
| `AGENTOME_PUBLIC_URL`                | Address at which people and seats reach the server, `http://` or `https://`, without a path                                                                                                                                                                                                                               | `http://localhost:3000`                                                        |
| `AGENTOME_OAUTH_RETURN_URL`          | Address an MCP server's sign-in returns the browser to, when its authorization server takes only some, such as `http://localhost:3100` on the machine that runs Agentome; on a localhost address the sign-in names the person, not the session                                                                            | `AGENTOME_PUBLIC_URL`                                                          |
| `AGENTOME_DATA_DIR`                  | Directory for the files the server keeps on disk, such as `secrets/secret.key`                                                                                                                                                                                                                                            | `./.data`, relative to the working directory; the Docker image sets `/data`    |
| `AGENTOME_SECRET_KEY`                | Key the server signs and encrypts its data with; at least 32 characters                                                                                                                                                                                                                                                   | Generated on the first start (see below)                                       |
| `AGENTOME_SECRET_KEY_FILE`           | File that holds the secret key, for Docker secrets; surrounding whitespace is ignored                                                                                                                                                                                                                                     | None                                                                           |
| `AGENTOME_PLACES_KEY_FILE`           | The place launcher's: the file of the places' key, which the app derives from its own and writes to `places/places.key` in its data folder at each start; the launcher reads nothing else of the app's keys                                                                                                               | `<data>/places/places.key`; compose.yaml mounts that folder alone at `/places` |
| `AGENTOME_EGRESS_KEY_FILE`           | The egress proxy's: the file of its key, which the app derives from its own and writes to `egress/egress.key` of its data folder; the app's egress routes take nobody else's word                                                                                                                                         | `/egress/egress.key`                                                           |
| `AGENTOME_EGRESS_KEY`                | The egress proxy's key itself, in place of the file, on a cluster: `agentome egress-key` prints it                                                                                                                                                                                                                        | unset                                                                          |
| `AGENTOME_WEB_DIR`                   | Directory with the built web app (`index.html` and `assets/`), which the server then serves                                                                                                                                                                                                                               | None, so Vite serves it in development; the Docker image sets `/app/web`       |
| `AGENTOME_LOG_LEVEL`                 | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`                                                                                                                                                                                                                                                            | `info`                                                                         |
| `AGENTOME_RUN_MAX_MINUTES`           | Longest a run may last, in minutes, unless the agent's budget sets its own                                                                                                                                                                                                                                                | None                                                                           |
| `AGENTOME_RUN_MAX_TURNS`             | Most turns a run may take, unless the agent's budget sets its own                                                                                                                                                                                                                                                         | None                                                                           |
| `AGENTOME_RUN_MAX_TOKENS`            | Most tokens a run may use, unless the agent's budget sets its own                                                                                                                                                                                                                                                         | None                                                                           |
| `AGENTOME_RUN_ORPHAN_MINUTES`        | Minutes without a heartbeat after which a running run is closed as failed (`orphaned`); also how long a run may go on past a stop request or its time limit                                                                                                                                                               | `3`                                                                            |
| `AGENTOME_KNOWLEDGE_SYNC_MINUTES`    | Minutes between two syncs of a project's knowledge source with its repository; Sync now on the project page does not wait                                                                                                                                                                                                 | `60`                                                                           |
| `AGENTOME_JIRA_POLL_MINUTES`         | Minutes between two polls of a Jira connection for changed issues; Sync issues now on Connections does not wait                                                                                                                                                                                                           | `5`                                                                            |
| `AGENTOME_LOG_RETENTION_DAYS`        | Days the log lines in Admin → Logs are kept; older ones are deleted each hour                                                                                                                                                                                                                                             | `30`                                                                           |
| `AGENTOME_SETUP_ADMIN_EMAIL`         | Email of the administrator that the first start creates instead of `/setup`; set it with a password                                                                                                                                                                                                                       | None                                                                           |
| `AGENTOME_SETUP_ADMIN_PASSWORD`      | That administrator's password, at least 12 characters                                                                                                                                                                                                                                                                     | None                                                                           |
| `AGENTOME_SETUP_ADMIN_PASSWORD_FILE` | File that holds that password, for Docker secrets; a trailing newline is ignored                                                                                                                                                                                                                                          | None                                                                           |
| `AGENTOME_SETUP_ORG_NAME`            | Company name for the setup that the first start completes                                                                                                                                                                                                                                                                 | `Agentome`                                                                     |
| `AGENTOME_TRUST_PROXY`               | The reverse proxy whose `X-Forwarded-For` gives the client's address: its names, addresses or networks, comma-separated, such as `proxy` (Caddy in compose) or `agentome-ingress.ingress-nginx` (Kubernetes); `true` takes the header from whoever connects, a number that many proxies in a row; see [Sign-in](#sign-in) | `false`; compose.yaml sets `proxy` with the proxy profile's domain             |
| `AGENTOME_KEYCLOAK_ISSUER`           | Address of the company's Keycloak realm, such as `https://sso.acme.com/realms/acme`; with the next two, the sign-in page offers Sign in with Keycloak; see [Keycloak](#keycloak)                                                                                                                                          | None: no Keycloak                                                              |
| `AGENTOME_KEYCLOAK_CLIENT_ID`        | Client ID of Agentome's client in that realm                                                                                                                                                                                                                                                                              | None                                                                           |
| `AGENTOME_KEYCLOAK_CLIENT_SECRET`    | That client's secret                                                                                                                                                                                                                                                                                                      | None                                                                           |
| `AGENTOME_KEYCLOAK_ADMIN_GROUP`      | The realm's group whose people are admins here, by its path, such as `/agentome/admins`; everyone else who signs in through Keycloak is a member; see [Groups of users and admins](../docs/guide/integrations.md#groups-of-users-and-admins)                                                                              | None: admins are made in Admin → People                                        |
| `AGENTOME_KEYCLOAK_USER_GROUP`       | The realm's group whose people may come in, by its path, such as `/agentome/users`; the group of admins may too, and nobody else gets an account                                                                                                                                                                          | None: anyone the realm lets in                                                 |
| `AGENTOME_PASSWORD_SIGN_IN`          | `false` turns password sign-in off: everyone signs in through Keycloak and the second factor its realm asks for; needs the three Keycloak settings; see [Keycloak](#keycloak)                                                                                                                                             | `true`                                                                         |
| `AGENTOME_UPDATE_CHECK`              | `true` has the admin's browser ask GitHub for the latest release once a day, `false` never; unset, when the admin presses the button; see [Version](#version)                                                                                                                                                             | unset                                                                          |
| `AGENTOME_COMPUTERS`                 | `false` runs agents only on the server, in places and on the server seat: no computer connects, and one connected earlier takes no run                                                                                                                                                                                    | `true`                                                                         |
| `AGENTOME_PLACE_LAUNCHER_URL`        | Address of the place launcher (`http://place-launcher:8080` with the `places` profile); unset, people have no place on the server                                                                                                                                                                                         | unset                                                                          |
| `AGENTOME_PLACE_IMAGE`               | The place launcher's: the seat image a person's place on the server runs; see OPERATIONS, Places on the server                                                                                                                                                                                                            | `agentome/agentome-seat` of this release                                       |
| `AGENTOME_PLACE_RUNTIME`             | The place launcher's: the runtime of places and their runs, `runsc` (or another name Docker runs with runsc) for gVisor on Docker, the name of a RuntimeClass on Kubernetes, or `runc` to run them on the host's kernel; checked before the first place; see OPERATIONS, Places on the server                             | unset: no place is made                                                        |
| `AGENTOME_PLACE_DOCKER_RUNTIME`      | The place launcher's: the runtime of a Docker of each run's own, beside its sandbox, for testcontainers and compose: gVisor's with `--net-raw`; never runc, where it would need the host's root; see OPERATIONS, Places on the server                                                                                     | unset: runs have no Docker                                                     |
| `AGENTOME_SEAT_RUNTIME`              | The server seat's guard's: the runtime of the seat's runs' containers, gVisor's under the name Docker has it (checked), or `runc` to run them on the host's kernel, which is never chosen for you; see OPERATIONS, The seat's runs in containers of their own                                                             | unset: gVisor's; without it no run starts                                      |
| `AGENTOME_PLACE_DISK_GB`             | What a person's place on Docker may hold on disk, in GB. Past it the place sleeps, its run with it, and wakes again once its person starts an agent's folders fresh; Docker's volumes have no size of their own, a cluster's claims do                                                                                    | `20`                                                                           |
| `AGENTOME_AGENT_DISK_GB`             | The most an agent's own volume holds on Docker, in GB, in a place and on the server seat: at a run, the repositories it does not use go, oldest first, until the volume fits, and a run that grows it past the limit is stopped; read by the place launcher and the seat; see OPERATIONS, Each agent's own volume         | `20`                                                                           |
| `AGENTOME_PLACES_MAX`                | How many places the server may have: anyone who can sign in can make one, Keycloak's newcomers too                                                                                                                                                                                                                        | `50`                                                                           |
| `AGENTOME_SERVICE_REGISTRIES`        | The registries a project's devcontainer services may come from, comma-separated. Each image is pinned to the digest its tag points at when the project is read, and approved as that; others are left out                                                                                                                 | `docker.io,ghcr.io,mcr.microsoft.com,quay.io,public.ecr.aws`                   |

The server stops at the start when its environment holds `AGENTOME_PORT`, the old name of
`AGENTOME_LISTEN`, or `AGENTOME_HTTP_PORT`, the host port that compose.yaml publishes: either
is a setting that would otherwise be lost. A value of the form `tcp://ip:port` passes, since
Kubernetes sets `<SERVICE>_PORT` that way in the pods next to a Service of that name.

`AGENTOME_RUN_MAX_TOKENS` is checked while a run goes, against the tokens of its turns: input,
output and cache writes. Cache reads, the context read again on each turn, are not counted. Claude
Code reports an answer's output tokens only at the end of the run, in its result, so during a run
the count holds the output of each answer at one or two tokens: a run stops later than the limit
says by about what its answers wrote. The cost of a run is priced from the result.

## Version

Admin → Installation shows the version the server runs and its build, such as "Agentome 0.2.0,
build 572776f". The release build sets them in the image (`AGENTOME_BUILD_VERSION`,
`AGENTOME_BUILD_COMMIT`, and `AGENTOME_BUILD_SEAT_DIGEST`, the seat image that places are made
of); an image built without them, from a checkout, is a development build.

When a newer release is out, Admin says so, with a link to what is new and to
[Updating](OPERATIONS.md#updating). The admin's browser asks GitHub when the admin presses **Check for updates**,
since the question tells GitHub the installation's address; the server itself asks nobody. With
`AGENTOME_UPDATE_CHECK=true` the browser asks by itself, at most once a day; with `false` it never
does, for an installation whose people must not reach outside.

## Secret key

The server takes the first of:

1. `AGENTOME_SECRET_KEY`;
2. the contents of the file named by `AGENTOME_SECRET_KEY_FILE`;
3. `<AGENTOME_DATA_DIR>/secrets/secret.key`, which the first start creates with 32 random
   bytes (hex-encoded), readable only by the server's user (mode `0600`).

Keep the key stable: sessions are signed with it, and features that encrypt data with it
cannot read that data under a different key. The setup stores a fingerprint of the key, so a
server started with another key refuses to start:

```text
The secret key changed; restore AGENTOME_SECRET_KEY or the secrets volume
```

`agentome backup` holds the database alone, never the key: keep a copy of it apart from the
backups (deploy/OPERATIONS.md, Backing up and restoring), whichever of the three it is.

## Setup

A new installation has no accounts. Until the setup is complete, the API answers
`409 setup_required` and the web app opens `/setup`, where the first person names the company
and becomes its administrator; everyone else joins by invitation. `/setup` asks for the setup
code, so whoever reaches the server first cannot take it: the installer prints the code, and so
do `docker compose exec app agentome setup-code` and the server's log until the setup is done.
The code comes from the secret key and changes with it.

For an automated install, set `AGENTOME_SETUP_ADMIN_EMAIL` and `AGENTOME_SETUP_ADMIN_PASSWORD`
(or `_PASSWORD_FILE`): the first start completes the setup with an administrator named
"Administrator" and the company `AGENTOME_SETUP_ORG_NAME`. Once the setup is complete, these
variables are ignored.

## Sign-in

`AGENTOME_PUBLIC_URL` must be the address people type in the browser:

- sign-in and sign-out accept requests only from that origin;
- the session cookie is `Secure` when the address is `https://`, so an `https://` address
  served over plain HTTP cannot keep anyone signed in;
- invitation links point to it.

Agents reach the server at the same address, for the git proxy, from inside Claude Code's
sandbox. Give it a hostname, such as `agentome.corp.example`, not a private IP address: the
sandbox connects to `10.x`, `172.16.x` and `192.168.x` addresses directly, around its own proxy,
and then refuses the connection. `localhost` works for a stand on the computer that runs the
agents, and only for that.

Sign-in allows 20 tries a minute from one address, 10 wrong passwords in 15 minutes from one
address for one account, and 100 in an hour for the account from all addresses, after which it
signs in only from an address where it is signed in already. The server counts in memory.
Behind a reverse proxy, name it in `AGENTOME_TRUST_PROXY` (compose.yaml sets `proxy`, Caddy's
service, with the proxy profile): otherwise every request comes from the proxy's address,
everyone shares one address, the limits by address protect less, sessions record the proxy, and
the server's log says so once. Name it rather than set `true`: places
and seats reach the server directly, and with `true` their header would be taken too, so one
could claim any address. On Kubernetes name the ingress controller's pods by the headless
Service `deploy/kubernetes/ingress-proxy.yaml` makes, `agentome-ingress.<its namespace>`: their
network is the places' too. Leave it `false` when clients reach the server directly.

## Keycloak

How to set it up, the groups of users and admins, and what to do when it does not work:
[Sign-in with Keycloak](../docs/guide/integrations.md#sign-in-with-keycloak). It is part of
Enterprise, so a license key goes first.

`AGENTOME_KEYCLOAK_ISSUER`, `AGENTOME_KEYCLOAK_CLIENT_ID` and `AGENTOME_KEYCLOAK_CLIENT_SECRET` are set
all or none; the two groups and `AGENTOME_PASSWORD_SIGN_IN=false` need them. With Docker Compose they
go into `.env`, then `docker compose up -d`. A `compose.yaml` from before 0.4.5 passes none of them on
to the server, and one from before 0.4.8 not the groups: update it, or name the missing ones under
`environment` of `app` in `compose.local.yaml` ([Configuring](OPERATIONS.md#configuring)), as
`AGENTOME_KEYCLOAK_ADMIN_GROUP: ${AGENTOME_KEYCLOAK_ADMIN_GROUP:-}`.

## Database

The server takes `AGENTOME_DATABASE_URL` or the contents of the file named by
`AGENTOME_DATABASE_URL_FILE`, not both, and otherwise the default. Like libpq, it reads the
password from `PGPASSWORD` when the URL has none, which is how compose.yaml passes it. In a
URL, characters such as `/ # ? @ %` in the password must be percent-encoded (`%` as `%25`).
Errors about the URL never print it.

The server applies pending migrations on start, before it accepts requests; several instances
starting at once apply them only once. The role must own a database of its own: the
migrations keep their history in the schema `drizzle`, the job queue (pg-boss) keeps its
tables in `pgboss`, and `agentome restore` replaces every schema of the database.

## Web app

With `AGENTOME_WEB_DIR` set, the server answers a `GET` that no route of its own takes with
the file of that name. When the last segment of the path has no extension and the request
accepts `text/html`, as a browser's does, the answer is `index.html`, so that the app's own
pages (`/setup`, `/agents/…`) load. Anything else gets the JSON `404`, and so does every path
below `/api`, `/health`, `/ready`, `/openapi.json`, `/webhooks`, `/git`, `/mcp` and `/connect`.
Files under `assets/` carry a hash of their contents in their names and are cached for a year;
everything else, `index.html` first of all, is revalidated on every load. The server does not
start if the directory has no `index.html`.

## Run limits

Every run takes a time, turn and token limit to the computer that runs it, and the computer
stops the run when it reaches one. The `AGENTOME_RUN_MAX_*` settings are the defaults, none
unless set; an agent's budget may set `maxMinutes`, `maxTurns` and `maxTokens` of its own. A
run with no limit goes until it ends; one whose computer goes quiet is still closed as orphaned. A running run that
sends no heartbeat for `AGENTOME_RUN_ORPHAN_MINUTES` is closed as failed with the code
`orphaned`; the server checks once a minute.

A project's knowledge (markdown of a connected repository, read through the code host's API)
is synced again once `AGENTOME_KNOWLEDGE_SYNC_MINUTES` have passed since its last sync; the
server looks once a minute, and an administrator can sync a source at once from the project
page.

## Compose and installer variables

These are read by [`compose.yaml`](../compose.yaml) and the scripts, from the shell or from a
`.env` next to compose.yaml ([`.env.example`](../.env.example) lists them); the server does
not read them.

| Variable                     | Purpose                                                                                                                                                                                            | Default                                   |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `AGENTOME_VERSION`           | Tag of `docker.io/agentome/agentome` to run; an update or a rollback changes it                                                                                                                    | The release this compose.yaml comes with  |
| `AGENTOME_HTTP_PORT`         | Where the app is published on the host, `address:port`: this machine only unless it names another; `0.0.0.0:3000`, or a port alone, opens plain HTTP to the network                                | `127.0.0.1:3000`                          |
| `AGENTOME_PUBLIC_URL`        | Passed to the server; set it with an `AGENTOME_HTTP_PORT` that is not a port alone                                                                                                                 | `http://localhost:<AGENTOME_HTTP_PORT>`   |
| `AGENTOME_POSTGRES_PASSWORD` | Password of the `agentome` database role, applied when the database volume is created; the install script puts a random one in `.env`, and an update replaces the default one                      | `agentome`                                |
| `AGENTOME_PROXY_HOST`        | The domain, without `https://`, that the `proxy` profile serves and gets a certificate for                                                                                                         | None; the proxy does not start without it |
| `AGENTOME_LOG_LEVEL`         | Passed to the server                                                                                                                                                                               | `info`                                    |
| `AGENTOME_OAUTH_RETURN_URL`  | Passed to the server                                                                                                                                                                               | `AGENTOME_PUBLIC_URL`                     |
| `AGENTOME_KEYCLOAK_…`        | Passed to the server                                                                                                                                                                               | None                                      |
| `AGENTOME_PASSWORD_SIGN_IN`  | Passed to the server                                                                                                                                                                               | `true`                                    |
| `AGENTOME_INSTALL_BASE`      | A mirror to install and update from: the files of a release under their paths in the repository, `compose.yaml` as the release's page has it, with its `SHA256SUMS` and `SHA256SUMS.sigstore.json` | GitHub, by the release                    |
| `COMPOSE_PROFILES`           | Compose's own: `proxy` adds Caddy with HTTPS to every command                                                                                                                                      | None                                      |
| `COMPOSE_FILE`               | Compose's own: `compose.yaml:compose.local.yaml` adds a file of your own changes                                                                                                                   | None                                      |
| `NODE_EXTRA_CA_CERTS`        | Node's own, set on the app in `compose.local.yaml`: a PEM file of the company's certificate authority (OPERATIONS.md)                                                                              | None                                      |

compose.yaml sets `AGENTOME_DATABASE_URL` to its own `postgres` service, without the password,
and `PGPASSWORD` to `AGENTOME_POSTGRES_PASSWORD`. With `AGENTOME_PROXY_HOST` set it also tells
the server to take Caddy's `X-Forwarded-For`, and nobody else's (`AGENTOME_TRUST_PROXY=proxy`). The image sets
`AGENTOME_LISTEN`, `AGENTOME_DATA_DIR` and `AGENTOME_WEB_DIR`.

Your own changes go into `.env` or into a `compose.local.yaml` (`COMPOSE_FILE` above), not
into compose.yaml or compose.override.yaml: both belong to the repository, and the second one
is what builds `agentome:local` in a checkout. `deploy/smoke.sh` publishes the app on
`AGENTOME_HTTP_PORT` and ignores `.env`.

## Invalid settings

If a value is invalid, the server prints the problems it found and exits with code 1:

```text
Invalid configuration:
  AGENTOME_LISTEN: Expected host:port, such as 0.0.0.0:3000
```

## Worker

The worker on an employee's computer (`apps/worker`) reads three settings of its own from its
environment. `install-service` copies the ones that are set into the service, so run it again
after changing one. An invalid value stops the command with a message that names the setting.

| Variable                          | Purpose                                                                                                                                                                                                      | Default       |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| `AGENTOME_WORKER_HOME`            | Folder of the connection (`config.json`, with the seat token), the state, the log and the runs                                                                                                               | `~/.agentome` |
| `AGENTOME_WORKER_IDLE_MINUTES`    | Minutes without keyboard or mouse after which the computer takes no runs; a whole number ≥ 1                                                                                                                 | `15`          |
| `AGENTOME_WORKER_KEEP_WORKSPACES` | `1` keeps the folders of finished runs, to look into one; otherwise each is removed at finish                                                                                                                | Unset         |
| `AGENTOME_SEAT_GUARD`             | A server seat's guard's socket: each run's CLI and commands run in two containers made through it. Unset, an agent with a shell does not run on the server seat (`sandbox_unavailable`). Set by compose.yaml | Unset         |
| `AGENTOME_WORKER_SERVER`          | `1` makes the worker a server seat: it pairs as one, takes runs with nobody at a keyboard, uses only the model connection's key and exits after each run. Set by the seat image                              | Unset         |
