#!/usr/bin/env bash
# Install the EML Cockpit on a Mac or a Linux machine — the one-line installer
# for people without a developer setup. The EML account service serves the
# installer of the newest release, so
#
#   curl -fsSL https://account.eml-cockpit.com/install.sh | bash
#
# always runs the installer of the newest release. It needs nothing installed:
# no Node, no git, no GitHub account. It brings the cockpit's own Node (the
# newest of the major the CI tests, from nodejs.org, checked against its
# SHASUMS256) into <home>/node/, never the user's Node, whose version or removal
# must not break the cockpit. It needs an EML account: the one-time install code
# from eml-cockpit.com/install (EML_INSTALL), or else it asks for the email, the
# account service mails a code, and with the account login it gets the
# release tarballs through the service, checks them against SHA256SUMS, installs
# them into <home>/app/versions/<v>/ (the layout the in-app updater uses), keeps
# the account login in <home>/account (so the cockpit starts signed in) and
# registers the login service (launchd on macOS, a systemd user unit on Linux).
# Later updates come through the cockpit's update banner.
# scripts/install-app.sh stays the developer path (local assets via --from).
#
# Env overrides: EML_COCKPIT_HOME (default ~/.eml-cockpit), COCKPIT_PORT (4317),
# EML_VERSION (default: newest release of the channel), EML_CHANNEL (stable, the
# default; beta: earlier updates; alpha: the daily builds, for internal accounts), EML_NO_OPEN=1 (don't open
# the browser), EML_ACCOUNT_SESSION (an account login from another cockpit's
# <home>/account, for an install without a terminal to ask in),
# EML_ACCOUNT_URL (the account service, default https://account.eml-cockpit.com),
# EML_FROM (a folder with the release assets instead of downloading them; no
# sign-in, as in CI), EML_INVITE (the code of the invite link someone sent:
# it lets an email without an account sign up), EML_INSTALL (the one-time install
# code the website's install page puts into the command: it stands for the sign-in).
#
# Every way it can stop says, in one line, what happened and what to do next:
# the people running it are not expected to know a terminal.

# The Node major the cockpit runs on: the one the CI tests (node-version in
# .github/workflows/ci.yml) and install.ps1's $NodeMajor. Change them together.
NODE_MAJOR=22

# Whether the agent runtime migration changed this home: what its summary says (backups/agent-runtime/state.json,
# written by the cockpit after every step): applied, held, or a run or an undo in progress. Runs without a summary
# count as in progress. A version without the runtime model must not run on such a home.
runtime_migration_applied() {
  local root="$1/backups/agent-runtime"
  if [[ -f "$root/state.json" ]]; then
    node -e '
      let s = {}
      try { s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")) } catch {}
      process.exit(s.inProgress !== false || s.state === "applied" || s.state === "held" ? 0 : 1)
    ' "$root/state.json"
    return
  fi
  # A run without a summary yet: one of its plans. The home's path stays quoted, so no character in it reads as a glob.
  local plan
  for plan in "$root"/*/plan.json; do
    [[ -f "$plan" ]] && return 0
  done
  return 1
}

# Whether v<version> may be installed into this home (the rule of the way back in app-update.ts): below 0.26 never on
# a home the runtime model touched (a migration run, an agent's record, an agent marked runtime, or set up on a newer
# version); below 0.28.0-alpha.4 never on a home that runs on one folder per subscription (a layout run, subscriptions/
# or chats/ there, or set up on the newer version: mainUse, and no migration run ever), as nothing takes those folders
# back; 0.26/0.27 not while a run is unfinished. Prints why not and fails; install.ps1 runs the same script (a test keeps the two the same).
older_version_refusal() {
  node -e '
const fs = require(`fs`), p = require(`path`);
const [home, v] = process.argv.slice(1);
const m = /^(\d+)\.(\d+)\./.exec(v || ``);
const minor = !m ? Infinity : Number(m[1]) > 0 ? Infinity : Number(m[2]);
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, `utf8`)) } catch { return null } };
const list = (d) => { try { return fs.readdirSync(d) } catch { return [] } };
const config = read(p.join(home, `config`)) || {};
const runs = p.join(home, `backups`, `agent-runtime`);
const state = read(p.join(runs, `state.json`)) || {};
const ran = list(runs).some((d) => fs.existsSync(p.join(runs, d, `plan.json`)));
const setUpHere = Boolean(config.mainUse) && !ran;
const records = list(p.join(home, `agents`)).some((d) => fs.existsSync(p.join(home, `agents`, d, `agent.json`)));
const runtimes = (config.agents || []).some((a) => Boolean(a && a.runtime === true));
const laidOut = state.spaceSubscriptions === true || setUpHere || fs.existsSync(p.join(home, `subscriptions`)) || fs.existsSync(p.join(home, `chats`))
  || list(runs).some((d) => (read(p.join(runs, d, `plan.json`)) || {}).kind === `subscription-folders`);
const touched = laidOut || fs.existsSync(runs) || records || runtimes;
// 0.28.0-alpha.4 is the first version with one folder per subscription: alpha.0 and alpha.1 were withdrawn, and
// alpha.2 and alpha.3 are releases without them.
const knowsSubscriptionFolders = minor > 28 || (minor === 28 && !/^0\.28\.0-alpha\.[0-3]$/.test(v));
if (knowsSubscriptionFolders || !touched) process.exit(0);
const say = (text) => { console.log(text); process.exit(1) };
if (minor < 26) say(`There is no way back below 0.26; restore the home from a backup made before the update.`);
if (laidOut) say(`There is no way back to v${v} on this home: it runs on one folder per subscription. Go back by the backup made before the update: the release notes of 0.28.0-alpha.4 have the steps.`);
if (state.inProgress === true) say(`A migration run of this home is unfinished; start the newer cockpit once so it finishes, then install v${v}.`);
' "$1" "$2"
}

# Everything runs inside main, so a download cut off halfway through runs nothing.
main() {
  set -euo pipefail

  local account_url="${EML_ACCOUNT_URL:-https://account.eml-cockpit.com}"
  account_url="${account_url%/}"
  local channel="${EML_CHANNEL:-stable}"
  local home_dir="${EML_COCKPIT_HOME:-$HOME/.eml-cockpit}"
  local port="${COCKPIT_PORT:-4317}"
  local url="http://127.0.0.1:$port"
  local app="$home_dir/app"
  local os
  os="$(uname -s)"

  say() { printf '\033[1m%s\033[0m\n' "$*"; }
  fail() { printf '\n\033[31mInstallation stopped:\033[0m %s\n' "$*" >&2; exit 1; }

  # Where to get help when a step fails that the person cannot fix by running the command again.
  local help="write to hello@eml-cockpit.com and paste the lines above"

  [[ "$os" == "Darwin" || "$os" == "Linux" ]] || fail "this installer is for Mac and Linux. On Windows, open PowerShell and run: irm $account_url/install.ps1 | iex"
  (( EUID != 0 )) || fail "run the command again without \"sudo\" in front. EML Cockpit installs into your own user account."

  # SHA-256 of a file, with whichever tool the system has.
  sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
    else shasum -a 256 "$1" | cut -d' ' -f1; fi
  }

  # The cockpit's own Node in <home>/node/<version>, <home>/node/current a link to
  # it, put first on PATH for the rest of this run: npm, the JSON helpers below
  # and `service install`, whose unit then names <home>/node/current/bin/node.
  # An old version's folder stays: <home>/bin/node may still point into it.
  install_node() {
    local arch platform node_root="$home_dir/node" sums name v dir staging expected
    case "$(uname -m)" in
      arm64|aarch64) arch=arm64 ;;
      x86_64|amd64) arch=x64 ;;
      *) fail "this computer's processor ($(uname -m)) is not supported. EML Cockpit needs a 64-bit Intel, AMD or ARM processor." ;;
    esac
    if [[ "$os" == "Darwin" ]]; then platform=darwin; else platform=linux; fi
    sums="$(curl -fsSL -m 30 "https://nodejs.org/dist/latest-v$NODE_MAJOR.x/SHASUMS256.txt")" \
      || fail "could not reach nodejs.org to download Node.js, which EML Cockpit runs on. Check your internet connection and run the command again."
    name="$(awk -v re="^node-v[0-9.]+-$platform-$arch[.]tar[.]gz\$" '$2 ~ re { print $2; exit }' <<<"$sums")"
    [[ -n "$name" ]] || fail "nodejs.org offers no Node.js $NODE_MAJOR for $platform $arch, so EML Cockpit can't run on this computer."
    v="${name#node-}"; v="${v%%-$platform-*}"
    dir="$node_root/$v"
    if [[ ! -x "$dir/bin/node" ]]; then
      echo "  downloading Node.js $v"
      mkdir -p "$node_root"
      staging="$(mktemp -d "$node_root/.staging-XXXXXX")"
      if ! curl -fsSL -m 600 -o "$staging/$name" "https://nodejs.org/dist/$v/$name"; then
        rm -rf "$staging"
        fail "the download of Node.js stopped. Check your internet connection and run the command again."
      fi
      expected="$(awk -v n="$name" '$2 == n { print $1; exit }' <<<"$sums")"
      if [[ -z "$expected" || "$(sha256_of "$staging/$name")" != "$expected" ]]; then
        rm -rf "$staging"
        fail "the downloaded Node.js does not match its published checksum. Nothing was installed. Run the command again."
      fi
      if ! tar -xzf "$staging/$name" -C "$staging"; then
        rm -rf "$staging"
        fail "could not unpack Node.js. Check that your disk has free space and run the command again."
      fi
      mv "$staging/${name%.tar.gz}" "$dir"
      rm -rf "$staging"
    fi
    ln -sfn "$v" "$node_root/current"
    export PATH="$node_root/current/bin:$PATH"
    echo "  Node.js $v ready"
  }

  # The service each OS registers, and how to ask for it.
  is_registered() {
    if [[ "$os" == "Darwin" ]]; then launchctl list "io.engramprotocol.cockpit.$port" >/dev/null 2>&1
    else systemctl --user is-enabled --quiet "eml-cockpit-$port.service" 2>/dev/null; fi
  }
  port_in_use() {
    if command -v lsof >/dev/null 2>&1; then lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
    elif command -v ss >/dev/null 2>&1; then [[ -n "$(ss -Hltn "sport = :$port" 2>/dev/null)" ]]
    else return 1; fi
  }
  # One field of a JSON object read from stdin, as text ('' when it is missing).
  json_field() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let v;try{v=JSON.parse(s)[process.argv[1]]}catch{}process.stdout.write(typeof v==="string"?v:"")})' "$1"; }
  # A JSON object of string fields, built by node so no value needs shell escaping.
  json_object() { node -e 'const a=process.argv.slice(1),o={};for(let i=0;i<a.length;i+=2)o[a[i]]=a[i+1];process.stdout.write(JSON.stringify(o))' "$@"; }
  # A sign-in request's body: the given fields, and the invite code when there is one.
  local invite="${EML_INVITE:-}"
  signin_body() { if [[ -n "$invite" ]]; then json_object "$@" invite "$invite"; else json_object "$@"; fi; }
  # POST a JSON body to the account service; prints "<status> <body>".
  account_post() {
    local out
    out="$(curl -sS -m 30 -w '\n%{http_code}' -H 'content-type: application/json' --data-binary "$2" "$account_url$1")" \
      || fail "could not reach the EML account service. Check your internet connection and run the command again."
    printf '%s %s' "${out##*$'\n'}" "${out%$'\n'*}"
  }

  # The account login: the email, a mailed code, and the session the service
  # hands out for them. The questions go to the terminal (/dev/tty), since the
  # script itself comes in on stdin with curl | bash.
  local email="" session="${EML_ACCOUNT_SESSION:-}" install_code="${EML_INSTALL:-}"
  # The one-time install code from the website: the service trades it for the login once, within 30 minutes.
  redeem_install_code() {
    local reply status
    reply="$(account_post /v1/install/redeem "$(json_object code "$install_code")")"
    status="${reply%% *}"
    if [[ "$status" == 200 ]]; then
      session="$(printf '%s' "${reply#* }" | json_field session)"
      email="$(printf '%s' "${reply#* }" | json_field email)"
      [[ -n "$session" ]] && { echo "  signed in as $email"; return 0; }
    fi
    [[ "$status" != 5* && "$status" != 200 ]] || fail "the EML account service has a problem right now (error $status). Try again in a few minutes."
    fail "this install command has expired or was already used. Get a new one at https://eml-cockpit.com/install and run that."
  }
  account_signin() {
    [[ -z "$session" ]] || return 0
    if [[ -n "$install_code" ]]; then redeem_install_code; return 0; fi
    { : </dev/tty; } 2>/dev/null || fail "the installer needs a terminal to ask for your EML account email. Without one, set EML_ACCOUNT_SESSION to an account login (the \"session\" in <home>/account of a signed-in cockpit)."
    say "Sign in with your EML account: your email, then the code from the mail."
    local reply
    while :; do
      read -r -p "  Email: " email </dev/tty
      email="$(printf '%s' "$email" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
      [[ "$email" =~ ^[^@]+@[^@]+\.[^@]+$ ]] && break
      echo "  That does not look like an email address."
    done
    reply="$(account_post /v1/signin "$(signin_body email "$email")")"
    [[ "${reply%% *}" == 202 ]] || fail "the EML account service has a problem right now (error ${reply%% *}). Try again in a few minutes."
    echo "  A 6-digit code is on its way to $email (check the spam folder too)."
    local code tries=0
    while :; do
      read -r -p "  Code: " code </dev/tty
      code="${code//[[:space:]]/}"
      if [[ "$code" =~ ^[0-9]{6}$ ]]; then
        reply="$(account_post /v1/signin/verify "$(signin_body email "$email" code "$code")")"
        if [[ "${reply%% *}" == 200 ]]; then
          session="$(printf '%s' "${reply#* }" | json_field session)"
          [[ -n "$session" ]] && break
        fi
        [[ -z "$invite" || "${reply%% *}" != 403 ]] || fail "this invite is used up or not valid. Ask the person who invited you for a new link, then run the installer again with that EML_INVITE."
        [[ "${reply%% *}" == 401 ]] || fail "the EML account service has a problem right now (error ${reply%% *}). Try again in a few minutes."
      fi
      tries=$((tries + 1))
      (( tries < 3 )) || fail "the code was not accepted. Run the command again for a new code; if no mail comes, ask us for an invitation."
      echo "  That code is not valid. Check it and type it again."
    done
    echo "  signed in as $email"
  }
  # GET from the account service with the account login; a 401 means it is no longer valid.
  # Any other answer than 200 returns 1, its status in account_status.
  local account_status=""
  account_get() {
    local status
    status="$(curl -sS -m "${3:-60}" -L --retry 2 -o "$2" -w '%{http_code}' -H "Authorization: Bearer $session" "$account_url$1")" \
      || fail "could not reach the EML account service. Check your internet connection and run the command again."
    [[ "$status" != 401 ]] || fail "your EML sign-in is no longer valid. Get a new install command at https://eml-cockpit.com/install and run that."
    account_status="$status"
    [[ "$status" == 200 ]] || return 1
  }
  # <home>/account: what the cockpit signs in with, owner-only from the first byte.
  write_account_file() {
    local tmp="$home_dir/account.tmp"
    rm -f "$tmp"
    (umask 077 && json_object url "$account_url" email "$email" session "$session" > "$tmp")
    mv -f "$tmp" "$home_dir/account"
  }

  # Checks the named files against their lines in SHA256SUMS, one by one: the
  # file lists every asset of the release, more than the two installed here.
  sha256_check() {
    local name expected
    for name in "$@"; do
      expected="$(awk -v n="$name" '$2 == n || $2 == "*" n { print $1; exit }' SHA256SUMS)"
      [[ -n "$expected" && "$(sha256_of "$name")" == "$expected" ]] || return 1
    done
  }

  # Installed and registered: nothing to do. Installed but not registered (an
  # earlier run failed at the service, or it was uninstalled and the brain
  # kept): register it again below instead of reinstalling.
  local registered=""
  is_registered && registered=1
  if [[ -e "$app/current" && -n "$registered" ]]; then
    say "The EML Cockpit is already installed in $home_dir."
    echo "Updates come through the cockpit itself (update banner, or Settings › About › Updates)."
    echo "Open it: $url"
    exit 0
  fi
  if [[ -z "$registered" ]] && port_in_use; then
    fail "another program already uses port $port, which EML Cockpit needs. If EML Cockpit is already running, open $url. Otherwise restart your computer and run the command again."
  fi

  install_node

  if [[ -e "$app/current" ]]; then
    say "Found an installed EML Cockpit in $home_dir, registering it again …"
  else
    local from="${EML_FROM:-}" tag="${EML_VERSION:-}"
    if [[ -n "$from" ]]; then
      local tarball
      tarball="$(cd "$from" && ls eml-cockpit-*.tgz 2>/dev/null | head -1)" || true
      [[ -n "$tarball" ]] || fail "no eml-cockpit-<version>.tgz in $from"
      tag="v${tarball#eml-cockpit-}"; tag="${tag%.tgz}"
    else
      [[ "$channel" == stable || "$channel" == beta || "$channel" == alpha ]] || fail "EML_CHANNEL is stable, beta or alpha, not '$channel'."
      account_signin
      if [[ -z "$tag" ]]; then
        local list
        list="$(mktemp)"
        if ! account_get "/v1/releases?channel=$channel" "$list" 30; then
          local refusal=""
          # A refused list (403): alpha for an account that is not internal points to beta; any other says the service's words.
          [[ "$account_status" != 403 ]] || refusal="$(node -e '
            const [file, channel] = process.argv.slice(1)
            let body = {}
            try { body = JSON.parse(require("fs").readFileSync(file, "utf8")) || {} } catch { /* not JSON */ }
            if (body.error === "channel_not_allowed" && channel === "alpha") process.stdout.write("the alpha channel is not open to your account; run again with EML_CHANNEL=beta.")
            else process.stdout.write(`the EML account service refused the ${channel} channel` + (typeof body.message === "string" && body.message ? `: ${body.message}` : "."))
          ' "$list" "$channel")"
          rm -f "$list"
          [[ -z "$refusal" ]] || fail "$refusal"
          fail "could not get the list of versions from the EML account service. Try again in a few minutes."
        fi
        tag="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).releases;process.stdout.write(r&&r[0]?r[0].tag:"")' "$list")"
        rm -f "$list"
      fi
    fi
    [[ "$tag" == v* ]] || tag="v$tag"
    local v="${tag#v}"
    [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$ ]] || fail "could not find the newest version (got '$tag'). Check your internet connection and run the command again."

    say "Installing EML Cockpit v$v into $home_dir …"
    mkdir -p "$app/versions"
    chmod 700 "$home_dir"
    local staging
    staging="$(mktemp -d "$app/.staging-XXXXXX")"
    trap 'rm -rf "$staging"' EXIT
    mkdir -p "$staging/tarballs"

    local name
    for name in "eml-cockpit-$v.tgz" "engramprotocol-mcp-server-$v.tgz" SHA256SUMS; do
      if [[ -n "$from" ]]; then
        cp "$from/$name" "$staging/tarballs/$name" || fail "$name is missing in $from"
        continue
      fi
      echo "  downloading $name"
      # A redirect to the file's short-lived download link; curl does not send the login on to that other host.
      account_get "/v1/releases/$tag/assets/$name" "$staging/tarballs/$name" 600 || fail "the download of $name stopped. Check your internet connection and run the command again."
    done
    (cd "$staging/tarballs" && sha256_check "eml-cockpit-$v.tgz" "engramprotocol-mcp-server-$v.tgz") || fail "the downloaded files do not match their checksums. Nothing was installed. Run the command again."
    echo "  checksums ok"

    echo "  installing (this takes a minute)"
    echo '{ "name": "eml-cockpit-app", "private": true }' > "$staging/package.json"
    (cd "$staging" && npm install --no-fund --no-audit --no-update-notifier --omit=dev --loglevel=error \
      "./tarballs/engramprotocol-mcp-server-$v.tgz" "./tarballs/eml-cockpit-$v.tgz") || fail "setting up EML Cockpit failed. Run the command again; if it stops here again, $help."

    local refusal
    if ! refusal="$(older_version_refusal "$home_dir" "$v")"; then
      fail "$refusal Nothing was installed."
    fi
    if [[ ! -e "$staging/node_modules/eml-cockpit/dist/domain/runtime-migration.js" ]] && runtime_migration_applied "$home_dir"; then
      fail "v$v does not know the agents' own runtimes, and this home was moved onto them. Restore the home from a backup made before the update. Nothing was installed."
    fi
    rm -rf "$app/versions/$v"
    mv "$staging" "$app/versions/$v"
    trap - EXIT
    ln -sfn "versions/$v" "$app/current"
    if [[ -n "$session" ]]; then
      write_account_file
      # A beta or alpha channel stays the cockpit's update channel; an update.json already there wins.
      [[ "$channel" == stable || -e "$app/update.json" ]] || echo "{ \"channel\": \"$channel\" }" > "$app/update.json"
    fi
  fi

  EML_COCKPIT_HOME="$home_dir" COCKPIT_PORT="$port" node "$app/current/node_modules/eml-cockpit/dist/index.js" service install >/dev/null \
    || fail "EML Cockpit is installed, but it could not set itself up to start on its own. Run the command again; if it stops here again, $help."

  echo "  starting"
  local i up=""
  for i in $(seq 1 60); do
    curl -fs -o /dev/null "$url/health" && { up=1; break; }
    sleep 1
  done
  [[ -n "$up" ]] || fail "EML Cockpit did not start within a minute. Write to hello@eml-cockpit.com and attach its log: $home_dir/host.log"

  echo
  say "Done. EML Cockpit runs at $url"
  echo "Bookmark that address: EML Cockpit is a local app, and you use it in your browser."
  echo "It starts on its own when you log in. Updates appear as a banner inside the cockpit."
  if [[ "$os" == "Linux" && "$(loginctl show-user "$USER" --property=Linger --value 2>/dev/null)" == "no" ]]; then
    echo "To start it at boot and keep it running after you log out (e.g. on a server): sudo loginctl enable-linger $USER"
  fi
  [[ -z "${EML_NO_OPEN:-}" ]] || return 0
  if [[ "$os" == "Darwin" ]]; then open "$url"
  elif [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]] && command -v xdg-open >/dev/null 2>&1; then xdg-open "$url" >/dev/null 2>&1 || true
  fi
}

main "$@"
