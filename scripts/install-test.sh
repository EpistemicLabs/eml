#!/usr/bin/env bash
# CI (Linux): install the cockpit the way a user does, with install.sh, from
# release assets packed from this checkout. Then check the systemd user unit it
# registers and remove it again. Needs `pnpm build`, the frontend and the
# eml-cockpit build, and a reachable systemd user manager (the CI step turns on
# lingering for the runner user and sets XDG_RUNTIME_DIR).
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
assets="$(mktemp -d)"
home_dir="$(mktemp -d)/eml-home"
port=4399
unit_name="eml-cockpit-$port.service"
unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$unit_name"
entry="$home_dir/app/current/node_modules/eml-cockpit/dist/index.js"

# every release asset, as pack-release.sh makes them: SHA256SUMS lists more than install.sh installs
for pkg in packages/mcp-server cockpit/host packages/protocol; do
  (cd "$root/$pkg" && pnpm pack --pack-destination "$assets" >/dev/null)
done
(cd "$assets" && sha256sum ./*.tgz | sed 's#  \./#  #' > SHA256SUMS)

export EML_FROM="$assets" EML_COCKPIT_HOME="$home_dir" COCKPIT_PORT="$port" EML_NO_OPEN=1

on_exit() {
  local code=$?
  if (( code != 0 )); then
    # What a failed run needs to be understood: the unit, and what systemd saw.
    echo "--- $unit ---"; cat "$unit" 2>/dev/null || echo "(no unit)"
    echo "--- systemctl --user status ---"; systemctl --user status "$unit_name" --no-pager 2>&1 | tail -20 || true
    echo "--- journal ---"; journalctl --user -u "$unit_name" --no-pager -n 30 2>&1 || true
  fi
  if [[ -f "$home_dir/host.log" ]]; then echo "--- host.log (end) ---"; tail -30 "$home_dir/host.log"; fi
  # Never leave a unit behind on the runner.
  systemctl --user disable --now "$unit_name" >/dev/null 2>&1 || true
  rm -f "$unit"
}
trap on_exit EXIT

bash "$root/scripts/install.sh"

grep -q "Restart=always" "$unit" || { echo "the unit does not restart the host"; exit 1; }
# The unit runs the installer's own Node, not the runner's.
grep -q "$home_dir/node/current/bin/node" "$unit" || { echo "the unit does not run the cockpit's own Node:"; cat "$unit"; exit 1; }
status="$(node "$entry" service status)"
echo "$status"
grep -q "installed: yes" <<<"$status" || { echo "the unit is not installed"; exit 1; }
grep -Eq "running: +yes" <<<"$status" || { echo "the unit is not running"; exit 1; }
grep -q "port $port: responds" <<<"$status" || { echo "the host does not respond on $port"; exit 1; }
[[ -f "$home_dir/host.log" ]] || { echo "the host writes no log"; exit 1; }

# A crash: systemd starts the host again.
pid="$(systemctl --user show "$unit_name" --property=MainPID --value)"
kill -9 "$pid"
for _ in $(seq 1 30); do
  new_pid="$(systemctl --user show "$unit_name" --property=MainPID --value)"
  [[ "$new_pid" != "0" && "$new_pid" != "$pid" ]] && curl -fs -o /dev/null "http://127.0.0.1:$port/health" && break
  sleep 1
done
[[ "$new_pid" != "0" && "$new_pid" != "$pid" ]] || { echo "systemd did not start the host again after a crash"; exit 1; }
echo "restarted after a crash: pid $pid -> $new_pid"

# Again: an installed and registered cockpit is left as it is.
# The output is read whole: `grep -q` in a pipe exits at the first match and closes
# the pipe, so install.sh'"'"'s next echo fails with "Broken pipe" (a race under pipefail).
out="$(bash "$root/scripts/install.sh")" || { echo "a second install.sh run failed:"; echo "$out"; exit 1; }
grep -q "already installed" <<<"$out" || { echo "a second install.sh run did not see the installed cockpit:"; echo "$out"; exit 1; }

node "$entry" service uninstall
sleep 2
if curl -fs -o /dev/null "http://127.0.0.1:$port/health"; then echo "the host still runs after service uninstall"; exit 1; fi
[[ ! -e "$unit" ]] || { echo "the unit file is still there after service uninstall"; exit 1; }

# The account path: release list and downloads through the account service
# (scripts/fake-account-service.mjs serves the same assets to the login emla_test).
account_port=4390
bodies="$(mktemp)"
node "$root/scripts/fake-account-service.mjs" "$assets" "$account_port" "$bodies" &
account_pid=$!
trap 'kill "$account_pid" 2>/dev/null || true; on_exit' EXIT
for _ in $(seq 1 20); do curl -s -o /dev/null "http://127.0.0.1:$account_port/v1/releases" && break; sleep 0.5; done
unset EML_FROM
export EML_ACCOUNT_URL="http://127.0.0.1:$account_port"
home_dir="$(mktemp -d)/eml-home"
export EML_COCKPIT_HOME="$home_dir"
entry="$home_dir/app/current/node_modules/eml-cockpit/dist/index.js"

# A login the service does not know gets no download.
if EML_ACCOUNT_SESSION=emla_wrong bash "$root/scripts/install.sh" </dev/null; then echo "install.sh installed with a login the account service refused"; exit 1; fi
[[ -z "$(ls -A "$home_dir/app/versions" 2>/dev/null)" ]] || { echo "a refused login left a version behind"; exit 1; }

# A wrong code, three times: no download either. The questions go to a terminal, so `script` gives the run one.
if printf 'tester@example.com\n000000\n000000\n000000\n' | script -qec "bash '$root/scripts/install.sh'" /dev/null; then echo "install.sh installed after three wrong codes"; exit 1; fi
[[ -z "$(ls -A "$home_dir/app/versions" 2>/dev/null)" ]] || { echo "three wrong codes left a version behind"; exit 1; }

# A channel the installer does not know is refused, and nothing is installed.
out="$(EML_CHANNEL=next EML_ACCOUNT_SESSION=emla_test bash "$root/scripts/install.sh" </dev/null 2>&1)" && { echo "install.sh installed on the channel next"; exit 1; }
grep -q "EML_CHANNEL is stable, beta or alpha, not 'next'" <<<"$out" || { echo "an unknown channel does not say which there are:"; echo "$out"; exit 1; }
[[ -z "$(ls -A "$home_dir/app/versions" 2>/dev/null)" ]] || { echo "an unknown channel left a version behind"; exit 1; }

# The alpha channel is not open to this account (the service answers 403): the run stops and names beta.
out="$(EML_CHANNEL=alpha EML_ACCOUNT_SESSION=emla_test bash "$root/scripts/install.sh" </dev/null 2>&1)" && { echo "install.sh installed from a channel the account service refused"; exit 1; }
grep -q "the alpha channel is not open to your account; run again with EML_CHANNEL=beta" <<<"$out" || { echo "a refused alpha channel does not point to beta:"; echo "$out"; exit 1; }
[[ -z "$(ls -A "$home_dir/app/versions" 2>/dev/null)" ]] || { echo "a refused alpha channel left a version behind"; exit 1; }

# Any other refusal of the release list says what the service said, without the beta hint.
out="$(EML_CHANNEL=beta EML_ACCOUNT_SESSION=emla_refused bash "$root/scripts/install.sh" </dev/null 2>&1)" && { echo "install.sh installed with a release list the account service refused"; exit 1; }
grep -q "the EML account service refused the beta channel: releases are not open to this account" <<<"$out" || { echo "another refusal does not pass on the service's message:"; echo "$out"; exit 1; }
if grep -q "EML_CHANNEL=beta" <<<"$out"; then echo "another refusal points to beta:"; echo "$out"; exit 1; fi

# The channel's name is lower case: BETA is refused.
out="$(EML_CHANNEL=BETA EML_ACCOUNT_SESSION=emla_test bash "$root/scripts/install.sh" </dev/null 2>&1)" && { echo "install.sh installed on the channel BETA"; exit 1; }
grep -q "EML_CHANNEL is stable, beta or alpha, not 'BETA'" <<<"$out" || { echo "BETA is not refused:"; echo "$out"; exit 1; }

# Email and code typed in, on the beta channel. Without EML_INVITE the sign-in bodies hold the email and the code only.
: > "$bodies"
printf 'tester@example.com\n123456\n' | EML_CHANNEL=beta script -qec "bash '$root/scripts/install.sh'" /dev/null
expected='/v1/signin {"email":"tester@example.com"}
/v1/signin/verify {"email":"tester@example.com","code":"123456"}'
[[ "$(cat "$bodies")" == "$expected" ]] || { echo "the sign-in bodies without an invite hold more than email and code:"; cat "$bodies"; exit 1; }
version="$(node -p "require('$home_dir/app/current/node_modules/eml-cockpit/package.json').version")"
echo "installed v$version through the account service"
node -e '
  const fs = require("fs"), [file, url, update] = process.argv.slice(1)
  const account = JSON.parse(fs.readFileSync(file, "utf8"))
  if (account.session !== "emla_test" || account.url !== url || account.email !== "tester@example.com") throw new Error("the account file does not hold the login, the service and the email")
  if ((fs.statSync(file).mode & 0o077) !== 0) throw new Error("the account file is readable by others")
  if (JSON.parse(fs.readFileSync(update, "utf8")).channel !== "beta") throw new Error("the beta install did not keep the beta update channel")
' "$home_dir/account" "$EML_ACCOUNT_URL" "$home_dir/app/update.json"
curl -fs -o /dev/null "http://127.0.0.1:$port/health" || { echo "the cockpit installed through the account service does not respond"; exit 1; }
node "$entry" service uninstall

# An invite link: EML_INVITE goes into both sign-in bodies. A version that does not exist stops the run right after
# the sign-in, so nothing is installed twice.
: > "$bodies"
if printf 'friend@example.com\n123456\n' | EML_INVITE=K7M2Q9XA EML_VERSION=0.0.0 EML_COCKPIT_HOME="$(mktemp -d)/eml-home" script -qec "bash '$root/scripts/install.sh'" /dev/null; then echo "install.sh installed a version that does not exist"; exit 1; fi
expected='/v1/signin {"email":"friend@example.com","invite":"K7M2Q9XA"}
/v1/signin/verify {"email":"friend@example.com","code":"123456","invite":"K7M2Q9XA"}'
[[ "$(cat "$bodies")" == "$expected" ]] || { echo "the sign-in bodies with an invite are not as expected:"; cat "$bodies"; exit 1; }
# A used-up or unknown invite (403 at verify) says so and how to go on.
out="$(printf 'friend@example.com\n123456\n' | EML_INVITE=USEDUP00 EML_COCKPIT_HOME="$(mktemp -d)/eml-home" script -qec "bash '$root/scripts/install.sh'" /dev/null || true)"
grep -q "this invite is used up or not valid" <<<"$out" || { echo "a used-up invite does not say so:"; echo "$out"; exit 1; }

# The install code from the website (EML_INSTALL): no questions and no terminal; one redeem request with the code.
: > "$bodies"
if EML_INSTALL=INSTALL1 EML_VERSION=0.0.0 EML_COCKPIT_HOME="$(mktemp -d)/eml-home" bash "$root/scripts/install.sh" </dev/null; then echo "install.sh installed a version that does not exist"; exit 1; fi
[[ "$(cat "$bodies")" == '/v1/install/redeem {"code":"INSTALL1"}' ]] || { echo "the install code was not redeemed as expected:"; cat "$bodies"; exit 1; }
# An expired or used install code says so and where to get a new one.
out="$(EML_INSTALL=OLDCODE0 EML_COCKPIT_HOME="$(mktemp -d)/eml-home" bash "$root/scripts/install.sh" </dev/null 2>&1 || true)"
grep -q "this install command has expired or was already used" <<<"$out" || { echo "an expired install code does not say so:"; echo "$out"; exit 1; }
echo "install test passed"
