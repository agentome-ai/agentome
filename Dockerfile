# The Agentome image: the server, the built web app and the `agentome` CLI.
#   docker compose up -d --build      (from a checkout: compose.override.yaml builds it)

# The build runs on the machine's own platform even for an arm64 image: what it produces is
# JavaScript (no dependency of the server has a native addon), so only the last stage runs
# on the target platform and a multi-platform release does not compile under emulation.
# Alpine pinned to 3.22, which ships postgresql16-client: the plain tag's 3.25 has 17 and up.
FROM --platform=$BUILDPLATFORM node:22-alpine3.22 AS build
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
# The lockfile alone fills the store, so a change to the code downloads nothing again.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch --store-dir=/pnpm
COPY . .
# --ignore-scripts: the root `prepare` installs git hooks, and the context has no .git.
RUN pnpm install --frozen-lockfile --prefer-offline --ignore-scripts --store-dir=/pnpm
RUN pnpm build
# The server with its production dependencies only; the workspace packages come as their
# `files` (dist/, and the migrations of @agentome/db). Not --offline: pnpm checks the
# release age of each package again, and that needs registry metadata the store lacks.
# Then out go the optional peers of better-auth (vitest, react, react-dom, drizzle-kit),
# which the lockfile links because the workspace has them: with vite, esbuild and their
# native binaries, some 90 MB that the server never imports. Source maps and type
# declarations are for tools, not for node.
RUN pnpm --filter @agentome/server deploy --prod --prefer-offline --ignore-scripts \
      --store-dir=/pnpm /out \
 && cd /out/node_modules/.pnpm \
 && rm -rf vitest@* @vitest+* vite@* rolldown@* @rolldown+* esbuild@* @esbuild+* \
      @esbuild-kit+* lightningcss* jsdom@* react@* react-dom@* drizzle-kit@* tsx@* jiti@* \
 && find /out/node_modules -type l ! -exec test -e {} \; -delete \
 && find /out/node_modules -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.cts' \
      -o -name '*.d.mts' \) -delete

# The server seat: the worker with Codex, for agents on the server, and the list of
# what to install for Claude Code, whose license is not open: the pinned version and
# the checksum of each package, from which the seat installs it at its start (seat-start.sh).
#   docker build --target seat -t agentome-seat:local .
# Debian, not Alpine: Claude Code's binary is built for glibc. A person's place runs this image
# too, and its agents build the company's projects with what is below.
FROM node:22-bookworm-slim AS seat
ARG TARGETARCH
# The common toolchains, so that an agent builds most projects without installing anything:
# Python, Java 21 with Maven, Go, .NET 8 and a C compiler; and the docker CLI with compose, for a
# run's own Docker where the installation gives runs one. From Debian and Adoptium's signed
# repositories, and Go's and .NET's archives by their checksums; versions are pinned here.
# procps: interactive Codex records its background app server with `ps` and stops without it.
# ripgrep: Codex searches code with `rg` first; Claude Code ships its own.
ARG GO_VERSION=1.27.5
ARG GO_SHA256_AMD64=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91
ARG GO_SHA256_ARM64=6646f0fca41f88090aef3ebbfc2b93a80b33c329f16f8a140302809eea0ebbdb
ARG DOTNET_SDK_VERSION=8.0.428
ARG DOTNET_SHA512_AMD64=33212bb99a2bf003973d41106c7e8fe94208a12958ff601d4a476be379403c85a7dc9183a6ec64dfb44ded7102965be09f35add1758e68e9251bae7891d7b7bf
ARG DOTNET_SHA512_ARM64=bcc10091e404baaec01d538be8bd7125a33a8338594a6a795b1036128ace747a450d3f1482f16210b6a7ee937b911488676109156ec2c905ce31030badb1b0f2
# The base image's own packages first: it is rebuilt less often than Debian fixes them.
RUN apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends git ca-certificates curl gnupg \
      python3 python3-pip python3-venv build-essential pkg-config unzip zip jq maven libicu72 \
      procps ripgrep \
 && curl -fsSL https://packages.adoptium.net/artifactory/api/gpg/key/public \
      | gpg --dearmor -o /usr/share/keyrings/adoptium.gpg \
 && echo 'deb [signed-by=/usr/share/keyrings/adoptium.gpg] https://packages.adoptium.net/artifactory/deb bookworm main' \
      > /etc/apt/sources.list.d/adoptium.list \
 && curl -fsSL https://download.docker.com/linux/debian/gpg \
      | gpg --dearmor -o /usr/share/keyrings/docker.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/docker.gpg] https://download.docker.com/linux/debian bookworm stable" \
      > /etc/apt/sources.list.d/docker.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends temurin-21-jdk docker-ce-cli docker-compose-plugin \
 && rm -rf /var/lib/apt/lists/* \
 && case "$TARGETARCH" in \
      amd64) go=$GO_SHA256_AMD64; net=$DOTNET_SHA512_AMD64; rid=x64 ;; \
      arm64) go=$GO_SHA256_ARM64; net=$DOTNET_SHA512_ARM64; rid=arm64 ;; \
      *) echo "no toolchains for $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && curl -fsSLo /tmp/go.tgz "https://go.dev/dl/go${GO_VERSION}.linux-${TARGETARCH}.tar.gz" \
 && echo "$go  /tmp/go.tgz" | sha256sum -c - \
 && tar -C /usr/local -xzf /tmp/go.tgz \
 && curl -fsSLo /tmp/dotnet.tgz \
      "https://builds.dotnet.microsoft.com/dotnet/Sdk/${DOTNET_SDK_VERSION}/dotnet-sdk-${DOTNET_SDK_VERSION}-linux-${rid}.tar.gz" \
 && echo "$net  /tmp/dotnet.tgz" | sha512sum -c - \
 && mkdir /usr/local/dotnet && tar -C /usr/local/dotnet -xzf /tmp/dotnet.tgz \
 && ln -s /usr/local/dotnet/dotnet /usr/local/bin/dotnet \
 && rm /tmp/go.tgz /tmp/dotnet.tgz
ENV PATH=/usr/local/go/bin:$PATH \
    DOTNET_ROOT=/usr/local/dotnet \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1
ARG CLAUDE_CODE_VERSION=2.1.280
ARG CODEX_VERSION=0.163.0
# npm 11 in place of the base image's npm 10, which bundles cross-spawn 7.0.6 (CVE-2026-137199,
# Windows alone, but critical with a fix, so it stops the release's gate); npm 11 bundles none.
ARG NPM_VERSION=11.21.3
RUN npm install -g npm@${NPM_VERSION} \
 && npm install -g @openai/codex@${CODEX_VERSION} \
 && mkdir -p /usr/local/lib/agentome/claude-code \
 && cd /usr/local/lib/agentome/claude-code \
 && printf '{ "name": "agentome-seat-claude-code", "private": true }\n' > package.json \
 && npm install --package-lock-only --save-exact --no-audit --no-fund \
      @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} \
 && npm cache clean --force
COPY --from=build /repo/apps/worker/dist/agentome-worker.mjs /usr/local/lib/agentome/
COPY deploy/seat-start.sh /usr/local/bin/agentome-seat
# bash and git pass the commands of a run's CLI container to its sandbox; /bin is /usr/bin on bookworm.
COPY deploy/sandbox-shim.sh /usr/local/lib/agentome/sandbox-shim
RUN for p in bash git; do cp "/usr/bin/$p" "/usr/local/lib/agentome/$p.real" \
      && install -m 755 /usr/local/lib/agentome/sandbox-shim "/usr/bin/$p"; done
# The connection and npm's cache are kept in /seat (a volume); the runs, Claude Code and the
# CLI's home are in memory, so a restart leaves nothing of the last run (compose.yaml).
ENV AGENTOME_WORKER_SERVER=1 \
    AGENTOME_WORKER_HOME=/seat \
    HOME=/home/node
# The volume takes the folder's owner when it is first mounted: the worker's.
# /agent: where a run's containers mount their agent's volume. Docker gives a new volume
# this folder's owner the first time it is mounted, so the node user writes it.
RUN mkdir /seat /agent && chown node:node /seat /agent && chmod 0700 /agent
LABEL org.opencontainers.image.source=https://github.com/agentome-ai/agentome
USER node
ENTRYPOINT ["agentome-seat"]
CMD ["run"]

# Alpine pinned to 3.22, as the build stage: the plain tag's 3.25 has no postgresql16-client.
FROM node:22-alpine3.22
# postgresql16-client: pg_dump, pg_restore and psql for `agentome backup` and `restore`, of
# the server's major version. npm, corepack and yarn go: nothing installs packages at run time.
# The base image's own packages are upgraded: it is rebuilt less often than Alpine fixes them.
RUN apk upgrade --no-cache \
 && apk add --no-cache postgresql16-client \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
 && mkdir /data && chown node:node /data
WORKDIR /app
# Root owns the application and the server only reads it; what it writes goes to /data.
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
COPY --from=build /out/skills ./skills
# The worker as one file, for `curl <server>/connect | sh` (src/connect.ts): no npm on computers.
COPY --from=build /repo/apps/worker/dist/agentome-worker.mjs ./dist/connect/
COPY --from=build /repo/apps/web/dist ./web
# The CLI under the condition the server runs under (see CMD): `agentome reset-password` reads
# the workspace packages, and without it they would resolve to sources the image does not have.
RUN chmod 755 dist/cli.js \
 && printf '#!/bin/sh\nexec node --conditions=agentome-dist /app/dist/cli.js "$@"\n' > /usr/local/bin/agentome \
 && chmod 755 /usr/local/bin/agentome
ENV NODE_ENV=production \
    AGENTOME_LISTEN=0.0.0.0:3000 \
    AGENTOME_DATA_DIR=/data \
    AGENTOME_WEB_DIR=/app/web
# What Admin shows: the release and the commit, given by the release build; without them the
# image is a development build. Last, so that a new commit rebuilds none of the layers above.
ARG AGENTOME_BUILD_VERSION=""
ARG AGENTOME_BUILD_COMMIT=""
# The seat image built just before it: the one the launcher makes places of.
ARG AGENTOME_BUILD_SEAT_DIGEST=""
ENV AGENTOME_BUILD_VERSION=$AGENTOME_BUILD_VERSION \
    AGENTOME_BUILD_COMMIT=$AGENTOME_BUILD_COMMIT \
    AGENTOME_BUILD_SEAT_DIGEST=$AGENTOME_BUILD_SEAT_DIGEST
LABEL org.opencontainers.image.source=https://github.com/agentome-ai/agentome
USER node
VOLUME /data
EXPOSE 3000
# /health answers while the process lives; the migrations of a first start delay it.
HEALTHCHECK --interval=30s --timeout=3s --start-period=30s --start-interval=1s \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/health || exit 1
# The workspace packages export their TypeScript sources to the dev tools and their build
# under the condition agentome-dist. A flag, not NODE_OPTIONS, which an operator may set.
CMD ["node", "--conditions=agentome-dist", "dist/main.js"]
