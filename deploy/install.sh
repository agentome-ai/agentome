#!/bin/sh
# Installs Agentome with Docker Compose on a machine that has Docker:
#
#   curl -fsSL https://agentome.ai/install.sh | sh
#
# At a terminal it asks for the folder, the address people open (a domain for HTTPS, or this
# machine only) and whether people's agents run here, in places on the server; flags answer the
# same without a terminal:
#
#   curl -fsSL https://agentome.ai/install.sh | sh -s -- --domain agentome.example.com --places
#
# It downloads compose.yaml, .env.example and deploy/Caddyfile of the release it names, writes
# .env, turns gVisor on for places when Docker has it, pulls the images, starts them and prints
# the address of the first-run setup. Run again in the same folder, it backs the database up into
# backups/, updates to its release and keeps .env and the Caddyfile.
#
# Nothing it downloads is taken on trust: the files must be the ones the release signed, and so
# must Agentome's images, checked by cosign in a container of its own. What does not pass, or
# cannot be checked, is not started; --no-verify goes on without. AGENTOME_INSTALL_BASE replaces
# where the files, SHA256SUMS and its signature come from, for a mirror.
set -eu

# The release this script installs; the release commit sets it with compose.yaml's.
RELEASE=0.5.2

usage() {
  cat <<'EOF'
Usage: curl -fsSL https://agentome.ai/install.sh | sh -s -- [options]

  --dir <folder>      where the server's files go (default ./agentome)
  --domain <name>     the domain people open, served over HTTPS with a Let's Encrypt certificate
  --local             no domain: plain HTTP on this machine only
  --port <port>       the port of a local server (default 3000)
  --places            run people's agents here, in places on the server (the default)
  --no-places         no places: agents run on people's computers or the server seat
  --version <x.y.z>   another release than this script's
  --no-backup         update without the backup that comes first
  --no-verify         do not check the release's signatures: only where you checked them yourself
  --yes               ask nothing; what no flag says takes its default
  --help              this text

Without a terminal, or with --yes, nothing is asked. Run again in the same folder to update.
EOF
}

fail() {
  printf 'agentome install: %s\n' "$1" >&2
  exit 1
}

say() {
  printf '%s\n' "$1"
}

# What checks a signature, the same here and in the agentome command, which is written with it.
verifier() {
  cat <<'EOF'
# cosign by its digest, so that no registry chooses what does the checking. It asks sigstore for
# its keys, through the machine's proxy where there is one.
COSIGN=gcr.io/projectsigstore/cosign@sha256:b29487e48205d875c324c79583e2806d9d269c0fa299e0861bbec023d8430c8b
WORKFLOW=https://github.com/agentome-ai/agentome/.github/workflows/release.yml
ISSUER=https://token.actions.githubusercontent.com
RELEASES=https://github.com/agentome-ai/agentome/releases

# Whether SHA256SUMS in a folder was signed by the release workflow; the rest names the tag.
signed_sums() {
  folder=$1
  shift
  chmod 644 "$folder/SHA256SUMS" "$folder/SHA256SUMS.sigstore.json"
  # Copied in rather than mounted: a mount needs the folder where Docker runs, and readable there.
  checker=$(docker create -e HTTPS_PROXY -e HTTP_PROXY -e NO_PROXY "$COSIGN" verify-blob \
    /tmp/SHA256SUMS --bundle /tmp/SHA256SUMS.sigstore.json --certificate-oidc-issuer "$ISSUER" "$@") ||
    return 1
  said=$(docker cp "$folder/SHA256SUMS" "$checker:/tmp/SHA256SUMS" 2>&1 &&
    docker cp "$folder/SHA256SUMS.sigstore.json" "$checker:/tmp/SHA256SUMS.sigstore.json" 2>&1 &&
    docker start -a "$checker" 2>&1) && passed=0 || passed=1
  docker rm -f "$checker" >/dev/null 2>&1 || true
  [ "$passed" = 0 ] || printf '%s\n' "$said" >&2
  return "$passed"
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1"
  else
    shasum -a 256 "$1"
  fi | cut -d ' ' -f 1
}

# Whether a file is the one a folder's SHA256SUMS names.
is_signed() {
  expected=$(awk -v name="$2" '$2 == name { print $1 }' "$1/SHA256SUMS")
  [ -n "$expected" ] && [ "$(sha256_of "$1/$2")" = "$expected" ]
}
EOF
}
eval "$(verifier)"

# The release's files, into .release until they are checked: what runs stays as it was if they
# do not pass.
get_release() {
  rm -rf .release
  mkdir -p .release/deploy .release/before
  chmod 700 .release
  [ ! -f compose.yaml ] || cp -p compose.yaml .release/before/
  [ ! -f .env ] || cp -p .env .release/before/
  files='compose.yaml .env.example'
  if [ -f deploy/Caddyfile ]; then
    say 'Keeping deploy/Caddyfile as it is.'
  else
    files="$files deploy/Caddyfile"
  fi
  for file in $files; do
    from=$base
    # The release's own compose.yaml, not the tag's: it names the seat's image by its digest.
    if [ "$file" = compose.yaml ] && [ "$verify" = 1 ]; then from=$sums; fi
    curl -fsSL "$from/$file" -o ".release/$file" || fail "cannot download $from/$file"
  done
  if [ "$verify" = 1 ]; then
    for file in SHA256SUMS SHA256SUMS.sigstore.json; do
      curl -fsSL "$sums/$file" -o ".release/$file" || fail "cannot download $sums/$file"
    done
    signed_sums .release --certificate-identity "$WORKFLOW@refs/tags/v$version" ||
      fail "cannot verify the signature of release $version, so nothing was changed. The words above
say why: a signature that does not match, or a machine that does not reach gcr.io and
tuf-repo-cdn.sigstore.dev. If you checked the release yourself, add --no-verify"
    for file in $files; do
      is_signed .release "$file" && continue
      # Releases up to 0.5.1 sign compose.yaml alone. The example is only read, once .env exists.
      if ! awk -v name="$file" '$2 == name { found = 1 } END { exit !found }' .release/SHA256SUMS; then
        if [ "$file" = .env.example ] && [ -f .env ]; then
          rm .release/.env.example
          continue
        fi
        fail "release $version did not sign $file, so nothing was changed. If you checked the release
yourself, add --no-verify"
      fi
      fail "$file is not the one release $version signed, so nothing was changed"
    done
  fi
  for file in $files; do
    [ ! -f ".release/$file" ] || mv ".release/$file" "$file"
  done
}

# Agentome's images as they were pulled, each against the release's signature. PostgreSQL and
# Caddy are named by their digests in compose.yaml, which is signed.
check_images() {
  for image in $(docker compose config --images | sort -u); do
    case $image in
      docker.io/agentome/agentome:* | docker.io/agentome/agentome@*) name=docker.io/agentome/agentome ;;
      docker.io/agentome/agentome-seat:* | docker.io/agentome/agentome-seat@*) name=docker.io/agentome/agentome-seat ;;
      *@sha256:*) continue ;;
      *) say "Not checked: $image, which is not this release's own name."; continue ;;
    esac
    digest=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image" |
      sed -n "s#^\(docker\.io/\)\{0,1\}${name#docker.io/}@##p" | head -n 1)
    if [ -z "$digest" ] || ! said=$(docker run --rm -e HTTPS_PROXY -e HTTP_PROXY -e NO_PROXY \
      "$COSIGN" verify "$name@$digest" --certificate-identity "$WORKFLOW@refs/tags/v$version" \
      --certificate-oidc-issuer "$ISSUER" 2>&1); then
      printf '%s\n' "${said:-}" >&2
      put_back
      docker image rm "$image" >/dev/null 2>&1 || true
      fail "$image does not have the signature of release $version, so it was not started and the
folder is as it was. If you checked the image yourself, add --no-verify"
    fi
  done
}

# The folder as it was before this run; a first install is left with nothing to start.
put_back() {
  for file in compose.yaml .env; do
    if [ -f ".release/before/$file" ]; then
      mv ".release/before/$file" "$file"
    else
      rm -f "$file"
    fi
  done
}

# The mark on its plate, one character a pixel: a to x are the 24 greys of the terminal's 256-colour
# ramp, dark to light, and a dot is no pixel. Two rows of pixels make one line, drawn with ▀.
MARK='
...bbbbbbbbbbbbbbbbbb...
.bbbbbbbbbbbbbbbbbbbbbb.
.bbbbbbbbbbbbbbbbbbbbbb.
bbbbbbbbbbbbbbbbbbbbbbbb
bbbbbbbbbbbbbbbbbbbbbbbb
bbbbbbbbbbempmdbbbbbbbbb
bbbbbbbbbixxxxxgbbbbbbbb
bbbbbbbbfxxxxxxvcbbbbbbb
bbbbbbbcvxxxxxxxobbbbbbb
bbbbbbbrxsquxxxxxfbbbbbb
bbbbbbmwnljhnxxxwrbbbbbb
bbbbbhwrpnljgqwwwvibbbbb
bbbbdvvtrpnjbduvvuscbbbb
bbbbtxxvtrncbbjuuutlbbbb
bbbnxxxxvsebbbbqttssebbb
bbbxxxxxxgbbbbbesssrmbbb
bbbxxxxxlbbbbbbbkrrrnbbb
bbbnxxxpbbbbbbbbcoqqhbbb
bbbbjqlbbbbbbbbbbcjhbbbb
bbbbbbbbbbbbbbbbbbbbbbbb
bbbbbbbbbbbbbbbbbbbbbbbb
.bbbbbbbbbbbbbbbbbbbbbb.
.bbbbbbbbbbbbbbbbbbbbbb.
...bbbbbbbbbbbbbbbbbb...
'

# Opens the install with the mark, the name typed beside it and what is about to happen. Only for
# a person at a terminal with colours: a log, CI or NO_COLOR gets one plain line.
banner() {
  if [ ! -t 1 ] || [ -n "${NO_COLOR:-}" ] || [ -n "${CI:-}" ] || [ "${TERM:-dumb}" = dumb ]; then
    echo 'Agentome: installing the server on this machine'
    return
  fi
  printf '\n'
  printf '%s\n' "$MARK" | awk '
    NF { rows[n++] = $0 }
    END {
      greys = "abcdefghijklmnopqrstuvwx"
      for (y = 0; y < n; y += 2) {
        top = rows[y]; low = (y + 1 < n) ? rows[y + 1] : ""
        line = "  "
        for (x = 1; x <= length(top); x++) {
          t = index(greys, substr(top, x, 1)); b = index(greys, substr(low, x, 1))
          if (!t && !b) line = line "\033[0m "
          else if (!b) line = line sprintf("\033[0m\033[38;5;%dm\342\226\200", 231 + t)
          else if (!t) line = line sprintf("\033[0m\033[38;5;%dm\342\226\204", 231 + b)
          else line = line sprintf("\033[38;5;%d;48;5;%dm\342\226\200", 231 + t, 231 + b)
        }
        print line "\033[0m"
      }
    }' | {
    row=0
    while IFS= read -r line; do
      printf '%s   ' "$line"
      case $row in
        4) type_out 'agentome' ;;
        5) printf '\033[2m%s\033[0m' 'AI employees, on your own servers' ;;
        7) printf '%s' 'Installing the server on this machine' ;;
      esac
      printf '\n'
      row=$((row + 1))
      pause 0.03
    done
  }
  printf '\n'
}

# Prints a word a letter at a time, in bold.
type_out() {
  word=$1
  printf '\033[1m'
  while [ -n "$word" ]; do
    rest=${word#?}
    printf '%s' "${word%"$rest"}"
    word=$rest
    pause 0.04
  done
  printf '\033[0m'
}

# A short wait where sleep takes fractions of a second, and none where it does not.
pause() {
  sleep "$1" 2>/dev/null || true
}

# Whether a person is at a terminal to answer: curl | sh reads the script from the pipe, so the
# answers come from the terminal itself.
can_ask() {
  [ "$yes" = 0 ] && [ -z "${CI:-}" ] && { : </dev/tty; } 2>/dev/null
}

# Asks a question at the terminal; Enter takes the default.
ask() {
  printf '%s' "$1" >/dev/tty
  [ -n "$2" ] && printf ' [%s]' "$2" >/dev/tty
  printf ': ' >/dev/tty
  read -r answer </dev/tty || answer=''
  [ -n "$answer" ] || answer=$2
}

# Asks a yes-or-no question; Enter takes the default, y or n.
ask_yes() {
  hint='Y/n'
  [ "$2" = y ] || hint='y/N'
  printf '%s [%s]: ' "$1" "$hint" >/dev/tty
  read -r answer </dev/tty || answer=''
  case $answer in
    [Yy]*) answer=y ;;
    [Nn]*) answer=n ;;
    *) answer=$2 ;;
  esac
}

# A setting's value in .env, empty when it is not there.
env_value() {
  sed -n "s/^$1=//p" .env | tail -n 1
}

# Sets a setting in .env: in place of its line, or added at the end.
set_env() {
  if grep -q "^$1=" .env; then
    awk -v name="$1" -v value="$2" 'index($0, name "=") == 1 { print name "=" value; next } { print }' \
      .env >.env.new
  else
    cat .env >.env.new
    printf '%s=%s\n' "$1" "$2" >>.env.new
  fi
  mv .env.new .env
}

# Adds a compose profile to COMPOSE_PROFILES, once.
add_profile() {
  profiles=$(env_value COMPOSE_PROFILES)
  case ",$profiles," in
    *",$1,"*) ;;
    *) set_env COMPOSE_PROFILES "${profiles:+$profiles,}$1" ;;
  esac
}

# The `agentome` command for this server, from anywhere: it remembers the folder, and does there
# what an admin otherwise types with docker compose. Where Claude Code puts `claude`: ~/.local/bin,
# or /usr/local/bin for root.
install_command() {
  if [ "$(id -u)" = 0 ] && [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then
    bindir=/usr/local/bin
  else
    bindir=$HOME/.local/bin
  fi
  mkdir -p "$bindir"
  quoted=$(printf '%s' "$(pwd)" | sed "s/'/'\\\\''/g")
  {
    echo '#!/bin/sh'
    echo '# Agentome on this machine, written by https://agentome.ai/install.sh: agentome help.'
    printf "AGENTOME_DIR='%s'\n" "$quoted"
    if [ -n "${COMPOSE_PROJECT_NAME:-}" ]; then
      printf "export COMPOSE_PROJECT_NAME='%s'\n" "$COMPOSE_PROJECT_NAME"
    fi
    cat <<'EOF'
set -eu
here=$(pwd)
fail() {
  printf 'agentome: %s\n' "$1" >&2
  exit 1
}
usage() {
  cat <<'USAGE'
Usage: agentome <command>

  status                  what runs, the version and the address
  start | stop | restart  the server and its services
  logs [service]          follow the server's log (app by default)
  update [--version x.y.z] [--no-backup] [--no-verify]
                          a backup into the server's backups/, then the latest release, or the
                          one named, its signatures checked; .env keeps your settings
  backup [file]           the database, to agentome-<time>.tar.gz here or the file named
  restore <file>          the database from a backup; the server stops meanwhile
  setup-code              the code the first admin types at /setup
  reset-password <email>  a one-time link that sets a new password for an account
  rotate-key              a new secret key, for one that may have leaked
  dir                     the server's folder
USAGE
}
cd "$AGENTOME_DIR" 2>/dev/null || fail "the server's folder $AGENTOME_DIR is gone"
# The place launcher is a service only where places are on.
launcher=''
case ",$(sed -n 's/^COMPOSE_PROFILES=//p' .env 2>/dev/null)," in
  *,places,*) launcher=place-launcher ;;
esac
# A path the admin typed is theirs, from where they typed it.
from_here() {
  case $1 in
    /*) printf '%s' "$1" ;;
    *) printf '%s/%s' "$here" "$1" ;;
  esac
}
EOF
    verifier
    cat <<'EOF'
command=${1:-help}
[ $# -eq 0 ] || shift
case $command in
  status)
    docker compose ps
    printf 'Version: %s\n' "$(sed -n 's/^AGENTOME_VERSION=//p' .env)"
    url=$(docker compose exec -T app printenv AGENTOME_PUBLIC_URL </dev/null 2>/dev/null || true)
    [ -z "$url" ] || printf 'Address: %s\n' "$url"
    printf 'Folder: %s\n' "$AGENTOME_DIR"
    ;;
  start) docker compose up -d --wait ;;
  stop) docker compose stop ;;
  restart) docker compose restart ;;
  logs)
    [ $# -gt 0 ] || set -- app
    docker compose logs -f --tail 200 "$@"
    ;;
  update)
    # The latest release's own script, run only when that release signed it.
    url=${AGENTOME_INSTALL_URL:-$RELEASES/latest/download/install.sh}
    fetched=$(mktemp -d)
    trap 'rm -rf "$fetched"' EXIT
    trap 'exit 1' INT TERM HUP
    curl -fsSL "$url" -o "$fetched/install.sh" || fail "cannot download $url"
    case " $* " in
      *' --no-verify '*) ;;
      *)
        for file in SHA256SUMS SHA256SUMS.sigstore.json; do
          curl -fsSL "${url%/*}/$file" -o "$fetched/$file" || fail "cannot download ${url%/*}/$file"
        done
        signed_sums "$fetched" --certificate-identity-regexp '^https://github\.com/agentome-ai/agentome/\.github/workflows/release\.yml@refs/tags/v[0-9.]+$' ||
          fail 'cannot verify the signature of the release, so nothing was updated: the words above say why'
        is_signed "$fetched" install.sh ||
          fail 'install.sh is not the one the release signed, so nothing was updated'
        ;;
    esac
    sh "$fetched/install.sh" --yes "$@"
    ;;
  backup)
    file=$(from_here "${1:-agentome-$(date +%F-%H%M%S).tar.gz}")
    [ -d "$(dirname "$file")" ] || fail "no such folder: $(dirname "$file")"
    # What it is moved over at the end must be a file: never a device or a link such as /dev/stdout.
    if [ -L "$file" ] || { [ -e "$file" ] && [ ! -f "$file" ]; }; then
      fail "$file is not a plain file"
    fi
    # Under another name until it is whole: a backup that fails leaves the file there was.
    part=$file.$$.part
    trap 'rm -f "$part"' EXIT
    trap 'exit 1' INT TERM HUP
    # A server that is stopped or does not start is backed up from a container of its own.
    if docker compose exec -T app true </dev/null >/dev/null 2>&1; then
      set -- exec -T app
    else
      set -- run --rm -T app
    fi
    (umask 077 && docker compose "$@" agentome backup </dev/null >"$part") && gzip -t "$part" ||
      fail "the backup failed, and $file was not written"
    mv -f "$part" "$file"
    printf 'Backed up to %s. Keep the secret key apart from it: agentome.ai/docs/deploy/\n' "$file"
    ;;
  restore)
    [ $# -eq 1 ] || fail 'usage: agentome restore <file>'
    file=$(from_here "$1")
    [ -f "$file" ] || fail "no such file: $file"
    docker compose stop app
    docker compose run --rm -T app agentome restore <"$file"
    docker compose up -d --wait
    ;;
  setup-code) docker compose exec -T app agentome setup-code </dev/null ;;
  reset-password)
    [ $# -eq 1 ] || fail 'usage: agentome reset-password <email>'
    docker compose exec -T app agentome reset-password "$1" </dev/null
    ;;
  rotate-key)
    # shellcheck disable=SC2086
    docker compose stop app $launcher
    if [ -t 0 ]; then
      docker compose run --rm app agentome rotate-key
    else
      docker compose run --rm -T app agentome rotate-key
    fi
    docker compose up -d --wait
    ;;
  dir) printf '%s\n' "$AGENTOME_DIR" ;;
  help | --help | -h) usage ;;
  *) usage >&2; fail "unknown command $command" ;;
esac
EOF
  } >"$bindir/agentome.new"
  chmod 755 "$bindir/agentome.new"
  mv "$bindir/agentome.new" "$bindir/agentome"
  command_path=$bindir/agentome
}

# The database before an update, by the command just written. It fails, and nothing was changed.
back_up() {
  say 'A backup of the database first.'
  archive=$(pwd)/backups/before-update-$(date +%F-%H%M%S).tar.gz
  if ! { (umask 077 && mkdir -p backups) && "$command_path" backup "$archive"; }; then
    fail 'no backup, so nothing was updated. Put right what it says above, or update without one:
  agentome update --no-backup'
  fi
}

# The last ten backups made before an update stay; what the admin named themselves is theirs.
prune_backups() {
  set -- backups/before-update-*.tar.gz
  while [ $# -gt 10 ]; do
    [ "$(pwd)/$1" = "$archive" ] || rm -f "$1"
    shift
  done
}

# Whether the setup is complete, so that an update does not send the admin to /setup again.
set_up() {
  [ "$(docker compose exec -T app node -e "fetch('http://localhost:3000/api/setup')
    .then((r) => r.json()).then((s) => console.log(s.completed))" </dev/null 2>/dev/null)" = true ]
}

# Who the port answers. Without HTTPS this machine only: passwords and sessions would cross the
# network as they are. A server that people open at an address of its own, with no proxy of ours,
# had its port open to them, or to a proxy of theirs, and keeps it.
settle_port() {
  address=$(env_value AGENTOME_PUBLIC_URL)
  was=$(env_value AGENTOME_HTTP_PORT)
  outside=0
  case $address in
    '' | http://localhost | http://localhost[:/]* | http://127.* | 'http://[::1]'*) ;;
    *) [ -n "$(env_value AGENTOME_PROXY_HOST)" ] || outside=1 ;;
  esac
  if [ "$outside" = 1 ]; then
    if [ -n "$port" ]; then
      set_env AGENTOME_HTTP_PORT "0.0.0.0:$port"
    elif [ -z "$was" ]; then
      set_env AGENTOME_HTTP_PORT 0.0.0.0:3000
      say "Port 3000 stays open to the network, for $address: AGENTOME_HTTP_PORT=0.0.0.0:3000 in .env."
      say 'Where the HTTPS proxy runs on this machine, 127.0.0.1:3000 closes it.'
    fi
    return
  fi
  case ${port:-$was} in
    '' | *[!0-9]*) return ;;
  esac
  set_env AGENTOME_HTTP_PORT "127.0.0.1:${port:-$was}"
  [ -n "$(env_value AGENTOME_PROXY_HOST)" ] ||
    set_env AGENTOME_PUBLIC_URL "http://localhost:${port:-$was}"
  [ -n "$port" ] || say "Port $was answers this machine only now. To open it to the network:
AGENTOME_HTTP_PORT=0.0.0.0:$was in .env."
}

# A server seat that ran on this machine's kernel goes on: its guard no longer does that unasked.
settle_seat() {
  [ "$updating" = 1 ] && [ "$gvisor" = 0 ] && [ -z "$(env_value AGENTOME_SEAT_RUNTIME)" ] || return 0
  case ",$(env_value COMPOSE_PROFILES)," in
    *,server-seat,*) ;;
    *) [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$project" \
      --filter label=com.docker.compose.service=seat 2>/dev/null)" ] || return 0 ;;
  esac
  set_env AGENTOME_SEAT_RUNTIME runc
  say "The server seat runs agents on this machine's kernel, as before: AGENTOME_SEAT_RUNTIME=runc in .env."
  say 'With gVisor each run has a kernel of its own: install it, then remove that line.'
}

# A database made with the default password gets one of its own, over the socket inside its own
# container, which asks for none. .env is ready before the change and moves into place right after.
own_password() {
  [ "$updating" = 1 ] && [ -z "$(env_value AGENTOME_POSTGRES_PASSWORD)" ] || return 0
  [ -n "$(docker compose ps -q postgres 2>/dev/null)" ] || return 0
  password=$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')
  cp .env .env.before
  set_env AGENTOME_POSTGRES_PASSWORD "$password"
  if printf "ALTER USER agentome PASSWORD '%s';\n" "$password" |
    docker compose exec -T postgres psql -q -v ON_ERROR_STOP=1 -U agentome -d agentome >/dev/null 2>&1; then
    rm .env.before
    say 'The database had the default password: it has one of its own now, in .env.'
  else
    mv .env.before .env
    say 'The database keeps its default password: it could not be changed now. The next update tries again.'
  fi
}

# Called on the last line: under `curl | sh` nothing runs before the whole script is in, and
# no command reads the rest of the script from the pipe.
main() {
  dir='' domain='' local=0 port='' places='' version=$RELEASE yes=0 backup=1 verify=1 named=''
  while [ $# -gt 0 ]; do
    case $1 in
      --dir) [ $# -ge 2 ] || fail '--dir needs a folder'; dir=$2; shift ;;
      --domain) [ $# -ge 2 ] || fail '--domain needs a name'; domain=$2; shift ;;
      --local) local=1 ;;
      --port) [ $# -ge 2 ] || fail '--port needs a number'; port=$2; shift ;;
      --places) places=y ;;
      --no-places) places=n ;;
      --version) [ $# -ge 2 ] || fail '--version needs a release, such as 0.3.0'; version=$2; shift ;;
      --no-backup) backup=0 ;;
      --no-verify) verify=0 ;;
      --yes | -y) yes=1 ;;
      --help | -h) usage; exit 0 ;;
      *) usage >&2; fail "unknown option $1" ;;
    esac
    shift
  done
  case $version in
    *[!0-9.]* | '' ) fail "$version is not a release, such as 0.3.0" ;;
  esac
  base="${AGENTOME_INSTALL_BASE:-https://raw.githubusercontent.com/agentome-ai/agentome/v$version}"
  sums="${AGENTOME_INSTALL_BASE:-$RELEASES/download/v$version}"

  banner
  command -v curl >/dev/null 2>&1 || fail 'curl is not installed'
  command -v docker >/dev/null 2>&1 || fail 'Docker is not installed: https://docs.docker.com/engine/install/'
  docker compose version >/dev/null 2>&1 || fail 'the Docker Compose plugin is missing: https://docs.docker.com/compose/install/'
  docker info >/dev/null 2>&1 || fail 'cannot reach Docker: start it, or run this as a user of the docker group'
  # Only from 28 on can a network be closed to the host as well: compose.yaml asks for it, and an
  # older Docker either refuses it or, worse, says nothing and leaves the host open.
  engine=$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)
  case ${engine%%.*} in
    '' | *[!0-9]*) ;;
    *) [ "${engine%%.*}" -ge 28 ] || fail "Docker Engine $engine is too old: Agentome needs 28 or later, which can close
the agents' networks to this machine. Update Docker, then run this again; nothing was changed" ;;
  esac

  # A folder that has a .env already is an installation to update: its settings stay, unless a
  # flag changes one. Run in the installation's own folder, or beside it in ./agentome.
  if [ -z "$dir" ]; then
    if [ -f .env ] && [ -f compose.yaml ]; then
      dir=.
    elif [ -f agentome/.env ]; then
      dir=agentome
    fi
  fi
  if [ -z "$dir" ] && can_ask; then
    ask 'Folder for the server' './agentome'
    dir=$answer
  fi
  dir=${dir:-./agentome}
  updating=0
  [ -f "$dir/.env" ] && updating=1

  if [ "$updating" = 0 ] && [ -z "$domain" ] && [ "$local" = 0 ] && can_ask; then
    ask 'Domain people open, for HTTPS, such as agentome.example.com (Enter for this machine only)' ''
    domain=$answer
  fi
  domain=$(printf '%s' "$domain" | sed -e 's#^https\{0,1\}://##' -e 's#/*$##' | tr '[:upper:]' '[:lower:]')
  if [ -n "$domain" ] && ! printf '%s' "$domain" | grep -Eq '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'; then
    fail "$domain is not a domain name"
  fi
  case $port in
    '' ) ;;
    *[!0-9]* ) fail "$port is not a port" ;;
  esac
  if [ "$updating" = 0 ] && [ -z "$places" ]; then
    if can_ask; then
      ask_yes "Run people's agents here, in places on the server (nothing to install on their computers)" y
      places=$answer
    else
      places=y
    fi
  fi

  # gVisor gives every place and every run a kernel of its own; without it they share this one.
  runtimes=$(docker info --format '{{range $name, $_ := .Runtimes}}{{$name}} {{end}}' 2>/dev/null || true)
  gvisor=0
  case " $runtimes " in *' runsc '*) gvisor=1 ;; esac
  # Without gVisor places are made only when the admin says so: runc, the host's kernel, by name.
  host_kernel=0
  if [ "$places" = y ] && [ "$gvisor" = 0 ]; then
    say 'gVisor (runsc) is not registered with Docker: places would share this machine'"'"'s kernel.'
    say 'Install it: https://gvisor.dev/docs/user_guide/install/ (see agentome.ai/docs/deploy/).'
    if can_ask; then
      ask_yes 'Run places on this machine'"'"'s kernel, without gVisor' n
      [ "$answer" = y ] || fail 'install gVisor, then run this again'
      host_kernel=1
    else
      say 'Places will not start until gVisor is registered and AGENTOME_PLACE_RUNTIME=runsc is in .env,'
      say 'or AGENTOME_PLACE_RUNTIME=runc is there to run them on this machine'"'"'s kernel.'
    fi
  fi

  mkdir -p "$dir/deploy"
  cd "$dir"

  # compose.yaml names its project agentome, whatever the folder: a second installation on this
  # machine would take over the first one's containers and database.
  project=${COMPOSE_PROJECT_NAME:-agentome}
  running=$(docker ps --filter "label=com.docker.compose.project=$project" \
    --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null | sort -u | head -n 1)
  if [ -n "$running" ] && [ "$running" != "$(pwd -P)" ] && [ "$running" != "$(pwd)" ]; then
    fail "Agentome already runs on this machine from $running: run this there to update it, or set COMPOSE_PROJECT_NAME for a second installation"
  fi
  # The volume's project: compose takes the name from .env as well.
  [ -n "${COMPOSE_PROJECT_NAME:-}" ] || [ "$updating" = 0 ] || named=$(env_value COMPOSE_PROJECT_NAME)
  project=${named:-$project}
  install_command
  archive='' back=''
  # Nothing to keep where the database was never made: an install that stopped early, run again.
  if [ "$updating" = 1 ] && {
    docker volume inspect "${project}_agentome-postgres" >/dev/null 2>&1 ||
      [ -n "$(docker compose ps -aq app 2>/dev/null)" ]
  }; then
    before=$(env_value AGENTOME_VERSION)
    [ -z "$before" ] || [ "$before" = "$version" ] || back="agentome update --version $before"
    if [ "$backup" = 1 ]; then
      back_up
    else
      say 'No backup first, as you chose.'
    fi
  fi

  say "Downloading Agentome $version into $dir"
  get_release
  umask 077
  [ -f .env ] || cp .env.example .env
  set_env AGENTOME_VERSION "$version"
  if [ -n "$domain" ]; then
    set_env AGENTOME_PROXY_HOST "$domain"
    set_env AGENTOME_PUBLIC_URL "https://$domain"
    add_profile proxy
  fi
  settle_port
  settle_seat
  if [ "$places" = y ]; then
    set_env AGENTOME_PLACE_LAUNCHER_URL http://place-launcher:8080
    add_profile places
    if [ "$gvisor" = 1 ]; then
      set_env AGENTOME_PLACE_RUNTIME runsc
      say 'Places run under gVisor.'
      # A Docker of each run's own, for tests that start containers, under its own runtime.
      case " $runtimes " in
        *' runsc-docker '*) set_env AGENTOME_PLACE_DOCKER_RUNTIME runsc-docker; say 'Each run gets a Docker of its own.' ;;
      esac
    elif [ "$host_kernel" = 1 ]; then
      set_env AGENTOME_PLACE_RUNTIME runc
      say 'Places run on this machine'"'"'s kernel, as you chose.'
    fi
  fi

  # A new installation gets a database password of its own. One whose database exists keeps the
  # password the database was made with: changing it here would lock the app out.
  if [ -z "$(env_value AGENTOME_POSTGRES_PASSWORD)" ] &&
    ! docker volume inspect "${project}_agentome-postgres" >/dev/null 2>&1; then
    set_env AGENTOME_POSTGRES_PASSWORD "$(od -An -tx1 -N24 /dev/urandom | tr -d ' \n')"
    say 'Made a password for the database, in .env.'
  fi

  docker compose pull || {
    put_back
    fail 'cannot pull the images from Docker Hub; check that this machine
  reaches docker.io, or set --version to a release that exists'
  }
  if [ "$verify" = 1 ]; then
    check_images
  else
    say 'The signatures were not checked, as you chose.'
  fi
  rm -rf .release
  own_password
  docker compose up -d --wait --wait-timeout 180 ||
    fail "not healthy after three minutes: see docker compose logs app${archive:+
The backup is $archive}${back:+
To go back: $back}"
  url=$(docker compose exec -T app printenv AGENTOME_PUBLIC_URL </dev/null)
  say ''
  if set_up; then
    say "Agentome $version is running at $url"
  else
    code=$(docker compose exec -T app agentome setup-code </dev/null)
    say "Agentome is running. Open ${url%/}/setup to create the administrator, with the setup code $code"
    say "Keep a copy of the secret key in a password manager: no backup works without it, nor a"
    say "license. It prints with:"
    say "  cd '$(pwd)' && docker compose exec -T app cat /data/secrets/secret.key"
  fi
  if [ -n "$archive" ]; then
    prune_backups
    say "The database as it was before is in $archive"
  fi
  if [ -n "$back" ]; then
    say "To go back: $back"
    [ -z "$archive" ] || say "and, where the changelog says that the database changed: agentome restore '$archive'"
  fi
  if [ -n "$domain" ]; then
    say "For HTTPS, $domain must point at this machine, with ports 80 and 443 open to Let's Encrypt."
    say 'Inside a company network, use the company'"'"'s certificate: agentome.ai/docs/deploy/'
  fi
  say ''
  say "The agentome command runs this server from anywhere: agentome status, agentome update,"
  say 'agentome backup, agentome logs; agentome help lists them all.'
  case ":$PATH:" in
    *":${command_path%/agentome}:"*) ;;
    *) say "Add ${command_path%/agentome} to your PATH to use it, or run $command_path." ;;
  esac
}

main "$@"
