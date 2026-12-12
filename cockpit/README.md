# EML Cockpit

A local web app that runs isolated Claude Code sessions next to your own brain — a typed memory
store (EML) that every session reads from and writes to. One process on your machine: brain server,
session runtime and UI, all on `127.0.0.1`. The browser never holds the brain token.

## Quick start

**You need:** macOS or Linux, Node ≥ 22 and pnpm 10 (`corepack enable`). Claude Code does not have to be
installed: the cockpit downloads and updates its own copy (see *Claude Code* below).

```bash
git clone https://github.com/EpistemicLabs/eml.git && cd eml
pnpm install
pnpm run cockpit          # builds everything, starts the cockpit, opens a browser tab
```

**First start:**

- The cockpit downloads its own **Claude Code** into `~/.eml-cockpit/claude/` (about 230 MB, once) —
  checked against Anthropic's release manifest and code signature before it's used.
- A fresh, empty **brain** is created under `~/.eml-cockpit/`. Everything stays on your machine; host
  and brain listen on `127.0.0.1` only.
- Create a project (sidebar **+**) and click **New Session**. Without a folder of its own, a project's
  sessions run in `~/.eml-cockpit/workspaces/<project>`; point it at a real repo via the folder action.
  Sign in to Claude on the first-run card (later: per agent, in Settings › Agents): open Claude's sign-in page and paste
  the code it shows; the host hands it to `claude auth login`. The cockpit keeps its own Claude config, so your normal
  `~/.claude` login and settings are untouched. A Claude Code subscription added once in Settings › Subscriptions & APIs
  (the host runs `claude setup-token` for you) serves any number of agents.
- The terminal prints the cockpit URL. The port is random unless you set `COCKPIT_PORT=4317`.

## Install as an app (with updates)

`pnpm run cockpit` runs the cockpit from the source checkout. To run a **release** as a login service
that updates itself, install it as an app:

```bash
curl -fsSL https://account.eml-cockpit.com/install.sh | bash
                                          # newest release with its own Node.js; needs an EML account (guide: INSTALL.md)
scripts/install-app.sh latest            # the same from a checkout (needs a logged-in `gh`)
scripts/install-app.sh --from release/<v> # or local assets built with scripts/pack-release.sh
```

This installs into `~/.eml-cockpit/app/versions/<v>/`, points `~/.eml-cockpit/app/current` at it and
registers the login service on port 4317 (`--port`, `--home` to change). An existing
`~/.eml-cockpit` is kept as it is: brain, sessions, projects and the Claude login stay; the new version
migrates the brain on start (with a backup first).

**Updates:** the cockpit checks GitHub Releases every few hours. When a newer release exists, a banner
offers **Update**: it downloads both tarballs, checks their SHA-256 against `SHA256SUMS`, installs them
into their own version folder, switches `current` and restarts. Running sessions resume afterwards.
Settings › About › Updates shows the state, checks now, and goes back to the previous version (not
across a brain-schema change).

**Update channel:** Settings › About › Updates › Channel. **Stable (recommended)**, the default, is
offered releases only. **Beta (earlier updates)** is also offered the betas (`v<X.Y.Z>-beta.<N>`, a tested
alpha build promoted). **Alpha (internal, daily)** is also offered the builds of the `alpha` branch
(`v<X.Y.Z>-alpha.<N>`), whichever version is highest: things may break, and a shared space stays
compatible only while every member runs the same alpha. The channel of a version comes from the version
alone (`domain/app-version.ts`). Only the channels the account may use are offered: a check reads them
from the account service's `/v1/me`. When the service refuses a channel's releases (403
`channel_not_allowed`, alpha for an account that is not internal), the check moves the cockpit to beta
with a notice and never installs a lower version. The channel is stored in `~/.eml-cockpit/app/update.json`.

**Start over:** stop the cockpit and delete `~/.eml-cockpit/`. That removes the brain, the
session list and the cockpit's Claude login — back it up first (Settings › Spaces › Back up).

**Keep it running from source:** a source checkout can run as a login service too:

```bash
pnpm -F eml-cockpit build                                    # build the host once
COCKPIT_PORT=4317 pnpm -F eml-cockpit exec eml-cockpit service install
pnpm -F eml-cockpit exec eml-cockpit service status          # loaded? port responds? last log
pnpm -F eml-cockpit exec eml-cockpit service uninstall
```

A source-run cockpit has no updater — update it with `git pull && pnpm install && pnpm run cockpit:build`
and a service restart. The service is pinned to the port + home you install it with, and captures the
absolute `node` path at install time, so re-run `service install` if you move the repo or reinstall
node.

There is no way back below 0.28.0-alpha.4, from source or in the app (`app-update.ts` `rollbackRefusal`, and the
installers): it lays every space out on the folders of its subscriptions, and nothing takes them back. Restore the home
from the backup made before the update, the snapshot of this version's first run in `backups/agent-runtime/`: the steps
are in `docs/release-notes/v0.28.0-alpha.4.md`. A version with an older brain schema also needs the brain backup from before the
update.

**Known limits:**

- Remote access is Tailscale only (`eml-cockpit remote enable`, INSTALL.md): the host stays on
  `127.0.0.1` and lets in requests that `tailscale serve` proxies for a listed tailnet user.
- Open the cockpit in **one** browser tab. A second tab takes over the running sessions, and the
  first one shows "Connect".
- The login service runs on macOS (launchd), Windows (the user's Run key with a small supervisor) and
  Linux (a systemd user unit; on a server without a login session it needs `loginctl enable-linger`).

## Architecture

Three layers, one local process:

- **`frontend/`** — Vite + React SPA: desks (top tabs) with pane grids — sessions (terminal, chat) and plugins (brain, notes, worktrees, repository, shell) —
  the sidebar with projects and sessions, the brain views. Talks only HTTP + WebSocket to the host.
- **`host/`** — runs each agent CLI in a chat on its native runtime (Claude Code on the Claude Agent SDK,
  Codex on `codex app-server`, Qwen Code on its SDK), starts the sessions that work on brain tasks (the runner,
  a task's schedule), bundles and launches the brain server (`packages/server`) on loopback, and proxies
  `/api/brain/*` with the token injected host-side. A terminal (node-pty) stays as a hidden fallback behind
  Settings › Advanced.
- The agent processes reach the local brain through the MCP servers the host injects per space.

## Develop

The cockpit packages (`cockpit/host` = the `eml-cockpit` package, `cockpit/frontend`) are members
of the pnpm workspace, so one install at the repo root covers everything:

```bash
pnpm install
```

Then, from repo root:

```bash
pnpm run cockpit          # builds core/server/mcp-server + frontend, assembles eml-cockpit, starts it, opens the tab
```

Develop against the separate dev home — never against your real cockpit:

```bash
pnpm run cockpit:dev                                              # terminal 1: host via tsx watch, EML_COCKPIT_HOME=~/.eml-cockpit-dev, port 4318
pnpm -F @engramprotocol/cockpit-frontend dev                      # terminal 2 (HMR; proxies /api + /ws to the host)
```

For checks that need a second member of a shared space, `cockpit/scripts/dev-home.sh` keeps two
fixed dev cockpits — a (`~/.eml-cockpit-dev`, 4318) and b (`~/.eml-cockpit-dev-b`, 4319), each its
own person — and serves either from the worktree it is run in (`start a|b`, in tmux). `snapshot`
and `reset` keep and restore a profile's local brains; a shared space is never part of it, since
its replica follows the relay. Each home is served by one host at a time.

The real cockpit runs from the default home `~/.eml-cockpit` (`pnpm run cockpit`, or
`COCKPIT_PORT=4317 pnpm -F eml-cockpit start` after a build). A host started without
`EML_COCKPIT_HOME` always opens `~/.eml-cockpit`, so dev work goes through `cockpit:dev`.

### What a change needs to show up

For the real cockpit (built host, `node dist/index.js`):

| Changed | Build | Host restart? |
|---|---|---|
| Frontend (`cockpit/frontend`) | `pnpm -F @engramprotocol/cockpit-frontend build`, then reload the browser | no — the workspace host serves `cockpit/frontend/dist` directly |
| Host (`cockpit/host/src`) | `pnpm -F eml-cockpit build` | yes |
| Brain server / core (`packages/server`, `packages/core`) | build those packages, then `pnpm -F eml-cockpit build` (the server is bundled into `dist/server.cjs`) | yes |
| mcp-server tools + hooks (`packages/mcp-server/src`) | `pnpm -F @engramprotocol/mcp-server build` | no — every new session starts its own MCP server and hooks; running sessions keep the old code until they restart |
| mcp-server skills (`packages/mcp-server/templates/skills`) | — | yes — on boot the host copies them into its skill library (`~/.eml-cockpit/library/skills`) and links each into every agent CLI's config folder |
| Brain content (engrams) | — | no |

`pnpm run cockpit:build` builds everything at once; restart afterwards and everything is current.
A restart ends the running Claude sessions; after a browser reload they resume with their history
(only a turn in flight is lost). The dev host (`cockpit:dev`, tsx watch) restarts by itself on
changes under `cockpit/host/src`; server, core and mcp-server still need their builds, and a new
brain server is picked up on the dev host's next restart.

## The `eml-cockpit` package

`cockpit/host` is the `eml-cockpit` package (`npx eml-cockpit` once published). Core and server are private
workspace packages, so `scripts/build.mjs` bundles them into the package instead of depending on
them:

```
dist/index.js     host entry (bin)          tsc, ESM
dist/server.cjs   brain server + core       esbuild, CJS, better-sqlite3 external
dist/core.cjs     core (provisioning)       esbuild, CJS, better-sqlite3 external
ui/               frontend build            copied from cockpit/frontend/dist
migrations/       brain + control SQL       copied from packages/core/migrations
contracts/        contract + frozen log     copied from packages/core/contracts
```

The SQL files sit next to `dist/` because core resolves them as `__dirname/../migrations` — the
same relative location from a workspace checkout (`packages/core/migrations`) and from the bundle.
`contracts/` sits there for the same reason: the contract document of the brain schema and the
frozen log the brain server replays when it starts (its self-test, reported on `/health`).
Real dependencies are only `better-sqlite3`, `node-pty` (both prebuilt) and
`@engramprotocol/mcp-server`, whose `dist/cli.js` the host injects into each session's MCP config.
Verify a build end-to-end with `pnpm -F eml-cockpit pack`, `npm install <tgz>` in a scratch
project and `EML_COCKPIT_HOME=<scratch> npx eml-cockpit`.

Env: `COCKPIT_PORT` (host port, default a free port / 4318 in dev), `COCKPIT_NO_OPEN=1`
(don't open a browser tab), `EML_COCKPIT_HOME` (the app home, default `~/.eml-cockpit`).

## Brain spaces and agents

A **space** is one brain that holds work: projects with their rules, entities with their profiles,
tasks, decisions, notes. The cockpit starts with the brain it was set up with (the main space);
**Settings › Spaces › New space** or the space menu in the header adds a further local brain. Every
desk, session and project belongs to exactly one space, and a session only ever reaches its own
space — the boundary between spaces is the space's per-boot MCP token, not a filter. The switch in
the header (and the sidebar's group header) changes the space with its desks, projects and Brain tab.

An **agent** is its own brain: its persona, its rules, its learnings and its view of the people it
works with (scopes `agent.<id>` and `user.<handle>`). Every space binds one agent, and the same agent
may be bound to several spaces — it is the same agent in each. A session runs as its space's agent:
the host boots its identity from the agent brain and the system rules from the space, routes a
profile, rule or learning in `agent.<id>` / `user.<handle>` to the agent brain and everything else to
the space, and stamps every write with the agent (`ingested_by` names you, `agent` the agent). A
relation between a space engram and an agent-brain engram is kept in the agent brain as a
cross-brain reference. The first-run setup creates the main space and the first agent; the agent
brains' tokens are the host's alone.

Host side: `brain-space.ts` (one `BrainSpace` per brain: token, bound agent, session files under
`hooks/spaces/<brain id>/`, project list, local registry, notes), `agents.ts` (the agent
brains), `brain-mcp.ts` (the routing); the frontend names the active space in the `x-cockpit-space`
header of every host request (missing = main).

A shared team brain (v0.21) is a space like any other: `POST /api/spaces` with `shared: {handle?}`
founds one (a creation grant from the EML account, an empty brain the brain server founds on the
relay) and with `join: {link, handle?}` joins one by its invite link; the member handle defaults to
the home's handle. The host provisions the empty brain, holds its token, binds the main space's
agent and writes the space into the config once the server took the brain; a brain the server
refused is discarded again. `GET /api/spaces/:id/team` is the server's view (state, read-only
text, members, invites), `POST …/invites {role?}` (member or owner, chosen at the invite),
`…/invites/:id/accept`, `…/cancel` the owner's invite flow, `DELETE /api/spaces/:id` removes a shared space that never came to life. At boot the host
asks the server which spaces are shared and discards an empty brain no config token holds
(`team-space.ts`).

**The task system runs in every space**, local and shared, with no switch: every session works on a
brain task, the task board shows every space's tasks, and the runner, the router, the next-step check
and the weekly cycles run in each space. In a shared space each member's cockpit works for its own
member, so two cockpits never act on the same task: the router, the next-step check and a session's
task act only for this cockpit's own sessions, and the background work acts only on the tasks this
member owns — the first person in `assignee_ids`, else the task's author (`ingested_by`), compared
with the config `handle` (`domain/task-owner.ts`). The runner starts only this member's ready steps;
the cycles carry over only this member's open tasks into the new week, also when the other member's
cockpit made the week first, and close the last week once. A space whose sharing the host could not
confirm yet counts as shared.

**Moving a project into a shared space.** On a project's page in the Brain tab of a local space,
"Move to shared space…" opens the one dialog of the move: the shared space to move into, and the
plan the brain server makes for it — the project with its sub-projects, how many engrams, journal
entries and links move, which links to things that stay behind are dropped (they stay in the
backup), the size against the 16 MiB one op carries. A plan the server refuses says why in the
server's words (entries still written under an agent's name, a space not connected, a set too
large); otherwise one confirm runs it. The host backs up the space's brain first, the server writes
one import op into the shared brain and removes the set here in the same transaction, and the
project's local state (name, pin, folder, hidden flag) follows it into the other space's sidebar.
The copy left behind is archived and points at the shared space, in the Brain tab and in `eml_show`.
A move the relay did not confirm in time removes nothing; once the space is live again, Move picks
up where it stopped. Host side: `project-move.ts` (`GET /api/projects/:id/move-plan?target=`,
`POST /api/projects/:id/move {target, plan_hash}`).

With more than one space, the sidebar's switch also offers **All spaces** (the default): one list of every
space's sessions with the sections Waiting, Pinned, Working and Recent, each row marked with its agent's
letter. It is a view of the sidebar only: the cockpit stays in one space, and a click switches to the
session's space and opens it there. The list comes from `GET /api/sessions/all` (ids and metadata, no tokens).

### A space's own agent

A further space can have its own agent: its own agent id, Claude config folder, login, MCP allowlist and
skill list. A space without one behaves as described above; the main space keeps the shared config.

```
<home>/agents/<id>/agent.json         agent id, brain id, allowed MCP servers and skills, temp folder, config folder per agent CLI
<home>/agents/<id>/mcp-servers.json   definitions of the allowed servers (chmod 600)
<home>/agents/<id>/<cli>-config/      an old folder of before: its chats were shared once, nothing runs there
<home>/subscriptions/<sub>/<cli>-config/   one per subscription and CLI: its sign-in, the CLI's own state, the
                                           cockpit's files for that CLI, a link to each library skill; used by every
                                           agent and space on it
<home>/library/skills/                one folder per skill, linked into every CLI folder; plugins/skills.json says
                                      which are on in which space
<home>/backups/skills/<stamp>/        the one-time restore of the agents' own skills into the library: run.json
                                      (its marker), snapshot/ (plugins/skills.json as it was, files.json) and
                                      journal.jsonl
<home>/backups/claude-plugins/<stamp>/   the one-time carry of the old folders' Claude Code plugins into the Claude
                                         subscription folders: run.json (its marker), snapshot/ (plugins/skills.json
                                         and each folder's settings.json and plugin json files as they were,
                                         files.json) and journal.jsonl
<home>/chats/<cli>/…                  the chats of every subscription folder of a CLI: claude projects and file-history,
                                      codex sessions, qwen projects, each a link (a junction on Windows) from every
                                      subscription folder; chats/<cli>/conflicts/ keeps two copies that went apart
<home>/hooks/spaces/<brain id>/       a space's Claude Code mcp.json and settings.json, outside every CLI folder
```

Every space runs each CLI in the folder of the subscription it names (`agent-runtime.ts`); a CLI it names none for
doesn't run. A switch or a move to another agent moves no file, since every subscription folder of a CLI links the same
chats (`infrastructure/subscription-folders.ts`). Skills are switched per space (`domain/space-skills.ts`,
`/api/v1/skills`, `skills-api.ts`); the record's skill list is kept as it is, read only by the restore of the agents'
skills into the library (`domain/skill-restore.ts`). The restore takes skills from each agent's own folders (those its
record names and `agents/<id>/<cli>-config`), its account folders, the `logins/<login>/<cli>-config` of 0.26/0.27 (an
agent's when it was made on that login or its record names it, else the old home's), the subscription folders and the
old home's `<cli>-config`, and changes none of them but a subscription folder's copy, which gives way to its link. A new space gets a subscription for Claude Code and Codex (the usual ones, else a browser sign-in to sign
in to).

Stop the cockpit, then set one up. Start it again; its spaces run on their subscriptions (Settings › Subscriptions & APIs):

```bash
eml-cockpit agent create <id> --space <name|brain id> \
  [--mcp a,b --mcp-from <json with mcpServers>] [--skills x,y]   # --skills: exactly those library skills on in the space
eml-cockpit agent status [<id>]        # reads the files only; never starts `claude`; the skills off per space
eml-cockpit agent sync-skills <id>     # says skills are switched per space; copies nothing
```

- **Sessions** run with `CLAUDE_CONFIG_DIR` set to the agent's folder and its own `CLAUDE_CODE_TMPDIR`. Resume, trust,
  the sidebar's summaries and the managed skills all use that folder. The folder's path is stored in `agent.json` and
  never derived, so moving it is a one-line change.
- **MCP:** `--strict-mcp-config` with an owner-only file of the brain plus the allowed servers. Nothing else loads,
  whatever is added to the shared config, and claude.ai connectors are off. MCP servers get only the environment
  their definition names, plus a few basics (`CLAUDE_CODE_MCP_ALLOWLIST_ENV`).
- **Skills:** exactly the list plus the cockpit's managed ones, as copies. On every start the host removes anything else.
- **Browser:** Claude in Chrome is switched per agent (Settings › Agents, `"chrome"` in its `agent.json`); a new agent has it on. An agent that has not moved to its own runtime yet keeps what its login folder holds (on unless turned off with `/chrome`) until the migration carries that into its record. Chrome reaches every site the browser is signed in to, so give an agent its own browser profile.
- **Login:** one sign-in per folder (Settings › Agents, per agent and CLI). The cockpit does not store or
  pass Claude tokens for this, and Settings › Models' setup-token mode does not apply to these sessions.
- **How long sessions run** is one rule (`domain/session-lifecycle.ts`). A session nobody looks at stops one hour
  after its last activity (Settings › Preferences › Sessions), a worker too; one with a window open after 2 hours, one
  with an open card after 4; never mid-turn or with background work. Opening a chat only shows it: the process starts
  when the input is used or a message arrives. At most 8 sessions run at once (also in Settings): at the cap the one quiet
  longest stops to make room, and when all are busy new workers wait.
- **Memory:** under the Linux autostart service every session runs in a cgroup of its own with a ceiling (2 GB RAM +
  512 MB swap by default; `infrastructure/platform/linux-cgroups.ts`). At the ceiling the kernel stops the session's
  largest process alone, normally the runaway tool, and the session shows a notice. The unit has `OOMPolicy=continue`
  and `Delegate=yes`; the host rewrites an older unit at start and reloads systemd, which applies both to the running unit.
- **Chat, and the terminal fallback:** every Claude Code, Codex and Qwen Code session runs in its chat runtime (Agent
  SDK, `codex app-server`, Qwen Code's SDK). The PTY session process is only a hidden fallback behind the cockpit-wide
  switch Settings › Advanced › Terminal fallback (`terminal-fallback.ts`, `terminalFallback` in `agents.json`, off by
  default; `GET`/`PATCH /api/terminal-fallback` with `{ "enabled": boolean }`). While it is off the PTY bridge refuses
  an agent session's `init` with `TERMINAL_FALLBACK_OFF`; the Shell plugin's terminal is not affected. While it is on, a
  session moves between terminal and chat as before (`application/session-handoff.ts`); a session in the terminal has
  no turn routing. A session that last ran in a terminal resumes in the chat.
- **Sessions do not start sessions.** An agent hands work out as a task the runner starts: a step (`parent_id`) or a
  standalone task with a delegate and a checkpoint, or an existing task handed over again (`eml_track_task` with
  `start: true`). At most 5 steps of one parent and 8 standalone tasks per space hold a slot at a time
  (`domain/runner-gate.ts`). The `spawn-session` skill and `cockpit-spawn` are gone; boot removes the installed skill
  where it still carries the managed marker.
- **Workers** (task runs, splits, scheduled runs) start in chat on the host, with the prompt as the first message, and a pane only
  joins (`application/start-worker.ts`); so do the host's own sessions (getting started, brain hygiene), a project
  lead and the cycle planner. A chat start that fails is refused with its reason (the claim's or the route's
  `NOT_STARTED`), never moved to a terminal. A worker with tool limits starts only where its chat holds them
  (capability `toolLimits`: Claude Code), else it is refused. What the cockpit starts on its own (workers, task runs, scheduled runs, channel messages, messages to a stopped session) waits in one line (`application/start-line.ts`), longest waiting first, while free memory is below 1 GB (a session just started counts with 420 MB for a minute) or the running cap is reached with every session busy. Waiting fails nothing and survives a restart; the user's own messages and sessions do not wait. In chat a worker reports
  `done`, `question`, `review` or `failed` through a status tool; a turn that says nothing is asked once, then marked
  `review`. After a host restart a worker cut off mid-turn gets one message to continue, one at a time as there is room, then is marked `failed`.
- **One live session per task** (`domain/task-lease.ts`): a task's lease is held by a request for it still waiting in
  the spawn queue, else by its newest session that is not put away (helpers count, scheduled runs never do). The runner
  never queues a second request for a task; the user's own start (Work on it now, Take over, Advance task, a split)
  revokes a waiting runner request (`revoked` on `/api/events`); a runner request is checked once more right before it
  starts and dropped when the task was taken over meanwhile. A task run without a desk (`POST /api/tasks/run`) on a
  task that has its session starts none: the prompt goes to that session as a message (`routed: true`), and a holder
  that cannot take it refuses the run, naming it; one with a very long context is put away and the run starts in its
  place. Each refusal says whether a retry can help (`retry`). A
  split onto such a task sends that session the brief and opens it. A task run names its operation
  (`opId`): sent again within 10 minutes (Start clicked again), the host
  answers what the first did and delivers nothing twice (`application/recent-operations.ts`).
- **Messages:** `POST /api/sessions/<id or address>/message` delivers to a session and resumes it if stopped
  (`application/deliver-message.ts`); a session in a terminal answers busy. Whether a session can be sent a message
  is read per session (`sessionMessaging`): a Codex or Qwen Code session in the chat, never one that ran in a terminal. A `PreToolUse` hook (`send-message-hook.ts`) sends `SendMessage` calls for a
  stopped session through it and cancels the call with a result saying it was delivered; a running target, an unknown
  one or any failure leaves `SendMessage` as it is. `$COCKPIT_MESSAGE_JS` is the same for scripts. To find a target by what the user calls it,
  `$COCKPIT_SESSIONS_JS <words>` searches the sessions SendMessage reaches, stopped ones too, by name, first prompt,
  last status reason and project (`domain/session-directory.ts`); a `PostToolUse` hook (`list-agents-hook.ts`) adds
  pinned and desk main sessions, then the most recent, to `ListAgents`, as many as fit under Claude Code's 10,000-character cap. An outside
  service on this machine reads `<home>/message-token` and only reaches workers started with `--wakeable`.
- **Schedules:** a schedule belongs to a task and lives in the brain (`properties.schedule` on the task, brain schema 25): repeating
  times (crons, read in one time zone) and at most one wake-up (a time, its reason, the session that set it); one pause
  and one end for the whole schedule (`domain/task-schedule.ts`, written only through
  `application/task-schedule-write.ts`). An agent sets it in two ways. Ending a turn with a time (`end_turn`,
  `check.when`) sets the wake-up of the session's task and replaces the one it had; a turn without a time clears the
  wake-up only when that session set it, a hand-over to the owner clears it whoever did, and a task that has a next run
  needs no time; while its record waits for the user's OK only the wake-up is one (`application/turn-wake.ts`,
  `domain/turn-end.ts`). The `schedule` tool (in the chat view's `cockpit`
  MCP server, next to `end_turn`) or `$COCKPIT_SCHEDULE_JS` (skill `schedule`) adds a repeating time, sets the wake-up,
  pauses, resumes, ends or runs a task's schedule; the task is `task_id`, the caller's own (`target self`), or a new one
  made from name and prompt (`application/jobs.ts`, `domain/schedule-tool.ts`). What a time is for stands in the task's
  text. The cockpit of the task's owner fires it (`application/job-runner.ts`; `domain/task-owner.ts` `firingOf`: in
  a shared space a task no member owns fires on the cockpit that holds a record for it, and nothing fires in a space
  the brain server has not yet said the kind of): a session of the task that works skips
  a due repeating time (a due wake-up is never skipped: it waits until that session stops, or joins a run that waits to start), one that waits on the owner's answer gets it as a message, a due wake-up continues the session that set
  it, anything else starts a new session; its prompt is built from the task, behind a line saying the cockpit sent it and
  what fired (`domain/firing-order.ts`, `domain/run-text.ts`). What only this machine needs sits in one record per
  task in `<home>/jobs.json` (`domain/job.ts`), with its last 100 runs: where the schedule stands, who hears of a run,
  the tools of the task's sessions (never more than its maker's), an end of the repeating times after so many of their
  runs (the wake-up stays), the channels. Runs start a
  few at a time and only with room (the worker check above); a busy session is tried again for up to an hour; a
  repeating time due more than 6 hours ago (the cockpit was down) is recorded as missed, a wake-up still fires late;
  three failures in a row pause the schedule. At most 100 open tasks of a space hold a schedule. The channel bridge
  wakes the same tasks for mail, Slack and WhatsApp. It reaches the host at
  `/v1` (`domain/job-contract.ts`) with a space's token from `<home>/job-tokens/<brain id>` (made at start for every
  space), reads the tasks listening on a channel (held ones marked, so their mail still waits for them), and wakes one
  with a short text and an idempotency key; a message is never skipped: the host decides which session it reaches and
  answers delivered, retry or refused. Only a session started for the task's record gets a message (it has the
  bridge's tools); while a session without them works on the task a new one starts for the message. Retry is for a
  record that is held or paused, no room (the host keeps the message and starts it at its turn), a linked session that cannot take the message now, and an id that is
  still moving (a version 1 job, or its old id until the bridge confirmed the new one). The jobs of a
  `jobs.json` from before brain schema 24 move onto their tasks at start (`application/job-migration.ts`): tried
  again every 15 minutes while jobs wait, with each run's report appended to `<home>/jobs-migration-report.md` and
  the user told when a job did not move; the bridge follows a moved job's id (`POST /v1/jobs/<id>/rename`). The
  migration never writes to a task this cockpit does not fire: a job on another member's task, or in a shared space on
  a task no member owns, is not moved, and the report says how its owner (or whoever takes the task) brings it back. A job
  that waited for the user's OK next to one of its task that did not is not moved either (a task has one hold for all its
  times), and the report gives the schedule-tool call that sets it up again. A space is planned only once its brain is at schema 24, and every write
  is checked against what was planned (the task's rev). In a home that had such a file, each space the cockpit had
  when the file was converted (its config's, and every space a job named; written to the file at that start) is looked through once for a schedule left
  on a task without a job, also a space without jobs, as soon as it can be (an agent bound to it, its kind known, its
  brain at schema 24; also once an agent is bound to it later): on a task this cockpit fires it is removed, in a local
  and in a shared space alike; until then no schedule is taken up there by being seen. A space added after the
  conversion is never held nor looked through. A
  `jobs.json` that cannot be parsed is set aside as `jobs.json.unreadable-<UTC stamp>`, one of a version this cockpit does not know (a newer cockpit's, after a downgrade) as `jobs.json.unknown-version-<UTC stamp>`: neither is overwritten. A record made or changed in the last few minutes is left as it is by a pass that finds no
  schedule on its task (`domain/job.ts` `RECORD_GRACE_MS`).
- **Channel bridge:** `packages/channel-bridge`, bundled as `dist/channel-bridge.cjs`, runs next to the host once
  `<home>/channel-bridge/accounts.json` lists accounts (mailboxes, a Slack workspace, a WhatsApp number); the host restarts it after a crash and stops it with itself
  (`infrastructure/channel-bridge/`). A session started for a task that listens on a channel gets, at every launch, the bridge's tools `msg_read`, `msg_new` and
  `msg_reply` (`dist/channel-bridge-mcp.cjs`), no Bash and of its space's MCP servers only the brain
  (`application/channel-job-launch.ts`). Its drafts show on the session's review card, where the user edits, sends or
  skips them; the page reaches them through `/api/bridge/*` (`channel-bridge-api.ts`), which adds the bridge's
  cockpit token in the host.
- **A schedule's controls:** there is no Jobs view. A task's panel has a **Schedule** section: its repeating times,
  each with Remove, the wake-up with its reason, the next run, one Pause or Resume, Run now and End for the whole
  schedule, the user's own decisions for this machine (their OK for new channel addresses, send or draft, the Limited
  switch, lent tools) and the last runs (a missed one stands out there). Pause, resume, run now, remove one repeating
  time and End schedule are commands on the task (`/api/v1/tasks/<id>/…`, `tasks-api.ts`); Run now is refused when no
  session could start (the task has no project), and a card or Plan row says when a channel waits for the user's OK. The user's decisions and
  the task's last runs are under `/api/v1/tasks/<id>/record` (`application/task-record.ts`). What a run needs from the
  user shows in the review section on the run's session (Needs you, Check this). A task that could not run, or whose
  schedule the cockpit paused after three failures, has no session saying so, so its newest run session (else whoever
  set it up) shows it as "Needs you". Everything that tells the user outside the cockpit goes through a `Notifier`
  (`notifications.ts`), which web push implements.
- **Notifications (web push):** Settings › Notifications turns push on per device; on an iPhone only in the cockpit
  added to the home screen, and only over HTTPS (`tailscale serve`). Needs you, Check this and a new result reach every
  subscribed device with the session's name, its project and what it said; a tap opens that session. While the user
  works in the cockpit on a device (a click or key there within ten minutes), only that device is told and the phone
  stays quiet. No push about a session someone has on screen, nor the same notice twice within two minutes. The host signs and encrypts each
  message itself (`infrastructure/push/web-push.ts`, RFC 8291/8292, no library) and sends it to the browser's push
  service, outbound only: Apple or Google see the size and time of a message, not its text. The key pair and the
  devices live in `<home>/push.json` (owner-only); the page's routes are in `push-api.ts`, the service worker in
  `frontend/public/sw.js`.
- **Goal and wake-ups:** the task's goal says when the work is done. Until it is reached a run sets its next wake-up
  before it stops (ending its turn with a time, or the schedule tool's `update` with `at`), unless a repeating time
  brings it back; once it is reached it ends the schedule (`finish`) and hands the result over. A task that has a
  schedule is never closed by a run: its owner ends the schedule and closes it. Nothing fires on a closed task.
- **Mail:** the schedule tool's `mail: { domains, addresses }` puts a mail channel on the task's record: the channel
  bridge then wakes the task when such mail arrives. Replies are drafts, and it reacts only once the user gave their OK
  on the task (Approve in the task panel's Schedule section); until then its repeating times and Run now are held
  too (nothing of them is made up afterwards; a run of one that already waited is skipped), while its wake-up still
  fires. No reader counts a held repeating time as a run coming up (the board's next run, the task runner, the
  next-step check: `domain/task-schedule.ts` `runComingAt`), and the schedule tool names it as held. Adding addresses later asks again. Switching a channel to send is the user's alone, never a session's.
  A session a firing starts carries the task's id in its ledger entry (`jobId`, the record's id), so its channel tools
  act for that task on every resume. A shared space's tasks get no mail channel.
- **Limited tasks and grants:** a task's sessions start with its maker's tools: a session whose own tools are narrowed
  and that sets something to wake the task (the schedule tool, or a wake-up by ending its turn) narrows the task's
  record to what it has itself, never wider (`domain/schedule-tool.ts` `narrowedProfile`). The user can mark the task's record
  **limited** (the user's alone): its sessions get no shell, no messages to other sessions and of the space's MCP
  servers only the brain; web tools stay, and the schedule tool reaches only their own task (next wake-up, goal,
  finish; `application/limited-job-scope.ts`). The user lends it Chrome or SendMessage for a while (`grants`, default 1 h); a grant
  ends at its time or when the task's session reports done, and the host restarts the session to pick it up.
- **Tool limits:** `--deny-tools` and `--mcp-servers` on a worker hold for its whole life in both views.
- **Chat and the terminal fallback** both start from the same space (`sessionSpaceOf`), so an agent's chat session gets the same
  folder, MCP allowlist, environment and refusal. Settings › Agents signs in without a session.
- **Failure:** the space's entry in the cockpit config names the agent. If its record, config folder or an MCP file is
  missing, or the record does not fit, the session does not start and the pane says why. It never falls back to the
  shared folder, and nothing recreates the folder.
- **Identity** stays in the brain: `agent create` writes nothing there and keeps the space's token. Sessions boot
  as the agent the brain is named after, and new engrams carry the person behind the token in `ingested_by`.
  Workers run in their requester's space with the same files.
- **`eml-cockpit rotate-brain-token <main|name|brain id>`** replaces a brain token with the cockpit stopped: new token
  under the same name, stored in the cockpit config, old one revoked.

**This separates context, not access.** All agents run as one OS user, so an agent's shell can still read another
agent's folder and login, every brain file and token, and can reach the cockpit's local API. Use it to keep context,
tools and provenance apart, not to contain an agent you do not trust; that takes separate OS users.

## Subscriptions & APIs

What each agent's sessions run on, per agent CLI (`domain/subscription.ts`, decision sign-in-once-per-account):

- **A Claude Code subscription** is signed in once (Settings › Subscriptions & APIs › Add): the host drives
  `claude setup-token` in a pseudo-terminal in a scratch folder, the page opens its link and pastes the code back, and
  the long-lived token it prints is held until the page names the subscription, then kept. Every agent on it gets it
  as `CLAUDE_CODE_OAUTH_TOKEN`; its own folder still keeps its transcripts and settings. A token can also be pasted.
- **A name** the user gives each one when adding it (what the agent pickers show), pre-filled with plan and email when
  the CLI reports them (`claude auth status --json` with the token in a scratch folder, else Anthropic's profile;
  Claude Code 2.1 reports neither for a setup-token), an API's model and host; renamable in place.
- **A Qwen Code API** is an OpenAI-compatible endpoint with its model and key, shared the same way.
- **Codex** is signed in per agent only (decision codex-sign-in-per-agent): a ChatGPT sign-in can't be shared between
  folders (its refresh tokens are single-use). The page lists each ChatGPT account with the agents signed in to it.
- **An agent's own sign-in** ('own'): the sign-in in its own folder, as before; shown as that agent's own.
- **Kept** in `<home>/subscriptions.json` (0600) with their tokens and keys; no answer to the page carries one.
  One is removed only when no space runs on it; its folder goes into `<home>/backups/subscriptions/` with its sign-in.
- **Per space** (cockpit config `mainUse`/`mainRun`, `spaces[].use`/`spaces[].run`): `use` (per CLI a subscription's
  id or null) and `run`: `start` (the CLI its new sessions start with), `ask` (Ask before risky actions: Claude Code
  auto/bypassPermissions, Codex and Qwen Code auto/off; workers always auto), `chrome`, and `codex` (its network in the
  sandbox and the reasoning effort a chat starts with), set on the space's page in Settings › Spaces. A CLI that names
  nothing, or a subscription that is gone, starts no session and says why. An agent's record still holds `use`, `start`,
  `ask`, `chrome` and `codex` from before: read once, when each space took its agent's values (0.28.0-alpha.4), and
  no more.
- **An agent without its own environment** (the move not applied or held) starts nothing: its spaces' sessions are
  refused with the reason until the move gives it one.
- **Routes:** `GET`/`POST /api/subscriptions`, `PATCH`/`DELETE /api/subscriptions/:id`,
  `/api/subscriptions/claude/sign-in…` (the setup-token attempt), and `PATCH /api/spaces/:id {use}` or `{run}`.
- **Plan usage** of each Claude Code and Codex browser sign-in (application/plan-usage.ts): each session reads it
  once as it starts, through its own process, then reports every update; the cockpit never starts a process for it.
  The last values outlast a restart in `<home>/plan-usage.json` (0600). `GET /api/subscriptions/usage` serves them,
  and `usage` on `/api/events` says when they changed.

## Logins (gone)

The login model of 0.26/0.27 is gone: a space runs on the subscription picked for it per agent CLI (Settings ›
Spaces), in its agent's own folders, and a space without an agent of its own runtime starts nothing, with the reason.
There is no fallback to the home's folders.

- **What stays on disk, unread by the cockpit:** the login keys in `config` (`logins`, `homeLoginLabel`, the default
  and each space's login), the folders under `<home>/logins/<id>/`, `login` in each agent record (`'home'` for one
  this version makes) and `loginId` in old ledger entries. The config writer keeps keys it does not know.
- **Only the runtime migration reads them**, through `host/src/infrastructure/runtime-migration-legacy.ts`; only
  files named `runtime-migration*` import it (`tests/login-model-gone.test.ts`).
- **Every home migrates at start**, also one whose base run 0.26/0.27 undid. Then one layout run gives every space a
  subscription per CLI it runs and makes their folders, from whatever layout the home has (the login model, 0.27's main
  folders, alpha.1's account folders): journaled and resumable, the old folders' chats shared, nothing carried (each
  browser subscription signs in once), old folders not rearranged: their chats are shared by hard link where possible,
  so an old chat continued here also grows in its old folder. A run that fails is taken back alone, leaving the old
  folders where they were. Nothing else takes it back: there is no way back below 0.28.0-alpha.4, only the backup made
  before the update.

## Projects and sessions

The sidebar's project list is the brain's project list: every brain project appears
automatically (name from the brain), and the cockpit only adds local state per project — the
folder its sessions run in (assigned on the first "New Session" or via the folder action), pin,
hide. Archived and hidden projects stay out of the list until "Show hidden & archived". "+"
creates a brain project (`POST /project`) or registers a folder-only project that exists in the
cockpit alone; nothing is synced back into the brain. `GET /api/projects` serves the merged list
(host `brain-projects.ts` + `project-registry.ts`), with `kind`, `brainProjectId`, `brainStatus`.

Isolation means the app's *global* Claude environment (its own `CLAUDE_CONFIG_DIR`, one per login: settings,
`.claude.json`, sessions, MCP registration, auth) stays separate from your `~/.claude`. Sessions
themselves run in your real projects: every session starts with cwd = the project's folder, so
the project's `CLAUDE.md`, `.claude/settings.json` and `.claude/settings.local.json` apply (folders are stored resolved, so the
trust entry matches Claude's cwd). Local project state lives in
`~/.eml-cockpit/projects.json`; the host trusts each project path in the
app's `.claude.json` so the TUI opens straight into the session. The brain MCP is always attached
(`--mcp-config`, rewritten on every host start): one HTTP endpoint in the host (`/mcp`, loopback
only) serves every session instead of a process per session. A space's own per-boot token picks
its brain and the bound agent's, and the session must be one the host started in that space; no
brain token leaves the host. The session hooks (boot, project block) read through the host the same
way (`/hooks`), so the boot a session gets is its agent's identity plus the system rules. Your own MCPs load next to it as long as you set
them up *inside* the cockpit: `claude mcp add -s user …` in a cockpit session (stored in the
cockpit's `.claude.json`, survives restarts), claude.ai connectors via `/mcp`, plugins via
`/plugin`, and a project's `.mcp.json` (Claude asks before loading it). MCPs from your normal
`~/.claude.json` are not carried over.

A server that needs a sign-in signs in from a chat session's MCP panel too (`/mcp` or the panel's key button,
`sdk-runtime.ts`): the host runs Claude Code's own sign-in on the running session (the SDK's
`mcp_authenticate`), so the token lands in that session's config folder as with `/mcp` in a terminal. The
page returns to a callback address on the cockpit's machine (`http://localhost:<port>/callback`); a browser
there finishes by itself, from another computer that address does not open and the user pastes it (or the
code in it) into the panel, which hands it to the CLI (`mcp_oauth_callback_url`) and nowhere else. A notice
says when the server is signed in.

With the terminal fallback on, a session can open in a terminal pane. Every terminal pane pre-mints its Claude session id. The host keeps a PTY registry keyed by
session + pane: a reload (or a second tab) reattaches to the running `claude` with a
snapshot replay of the rendered terminal state instead of spawning again; a detached PTY is
kept for 30 minutes. Across host restarts the host consults its own session ledger
(`~/.eml-cockpit/sessions.json`): known ids are spawned with `--resume`, unknown ones
with `--session-id`; a `--resume` that finds no conversation falls back to a fresh session
under the same id. Desks (the top tabs; `spaces` in the store) keep their panes mounted while hidden, so switching desks never
touches a terminal.

A desk can have one **main pane** (the toolbar's panel icon): a full-height column at the left, a third wide until its
divider is dragged, with the other panes in the even grid beside it. The width is remembered per desk. Like a pinned pane, a
main pane can't be closed or moved to another desk until main is turned off. Dragging a pane's title onto another pane swaps
the two, and whichever lands in the main column is the main pane. Panes keep a fixed DOM order and only their grid placement
changes (`components/app/paneLayout.ts`), so none of this remounts a terminal or chat or loses its scroll position.

## Brain views

The header's fixed **Brain** tab is a brain *surface*: a small mini-app (dashboard → project →
search) whose page navigation is a module store keyed per surface (`lib/brain-nav.ts`), not URL
routes — the tab and, later, brain panes share one URL, and the engram drawer already owns
`?engram=<id>`. The dashboard (`components/brain/BrainHome.tsx`) shows a snapshot with an activity heatmap,
projects by last activity, recent activity, open tasks and pending reviews; the project page
(`BrainProject.tsx`) a status banner paging through the superseded history, open tasks / decisions /
references / rules / logs, project-scoped search and the graph lenses timeline / tags / relations;
the search page (`BrainSearch.tsx`) runs `/list?search=`. The engram drawer (`engram-drawer.tsx`,
`engram-detail.tsx`) is the detail surface: back trail, ‹ › / j k paging within the list it was
opened from, resolved properties and relations, and the review triage bar (still current / retire /
new task) on flagged engrams. The `brain` pane-type (`BrainPane.tsx`) is the brain next to a
terminal: timeline | list over recent engrams, live search, type chips — no graph at pane width,
scoped to the pane's brain project (project | brain chip) or brain-wide in a folder-only project.
Pending reviews and the tab's amber badge read the brain's `review_due=true` list filter.

## Cockpit plugins

A pane's views come in two groups (`lib/pane-views.ts`): the session's — Terminal, Chat — and the
plugins, the project's views — Brain, Note, Worktrees, Repository — and Shell and Time. The tab bar and the "+" menus (pane and sidebar)
show both groups. All six are official plugins with only a pane part, switched on or off
for the whole cockpit in Settings › EML Plugins (`config` → `plugins`, `GET/PATCH /api/plugins`,
`host/src/plugins-api.ts`), per space. Brain, Note and Worktrees start on, the later ones off, until the user switches them; a switch
the user set is kept.

**New sessions** start as a chat of the agent and model in one picker (`components/agent-picker`), wherever one is
started by hand: the empty pane's launcher, the sidebar's New session and the pane toolbar's "+". It offers every
agent the host reports (`GET /api/providers`) that is set up and has a chat (`capabilities.chat`), each with its
default model and the models `GET /api/providers/models` lists (`application/chat-models.ts`), and starts on the
default agent of Settings › Models. No agent is named in the picker: one the host reports with a chat shows up as it
is. An agent that lists its models without a session says them itself (`AgentProvider.chatModels`: Codex asks a
short-lived app-server for `model/list`, kept 30 minutes); for the others the host offers what their last chat
reported (`chat-models.json`, `reported-models.ts`). An agent without a chat is not offered there; without any agent that has a chat, the launchers start a session as they did.

Every plugin has a manifest, `plugin.json` (`host/src/domain/plugin-manifest.ts`): id, name, tier and
its parts — `pane` (a built-in view), `mcp` (an MCP server, stdio or http, whose settings may name a
`secret` filled in from a connection) and `channel` (a channel bridge adapter by account type) — and
whether it starts on. The official ones live in the repo's `plugins/<id>/` and ship with the package
(the build copies the manifests to `host/plugins/`); Gmail is one, with a channel part. The user's own
custom MCP servers live in `<home>/plugins/custom.json` (owner-only), added and removed on this machine
only (`POST /api/plugins/custom`, `DELETE /api/plugins/custom/<id>`). The tier decides the parts
(decision cockpit-plugin-isolation): official, custom and dev plugins may run servers, a community
plugin is a pane only, and a custom one an MCP server only. `GET /api/plugins` shows an MCP part's
settings by name only, never their values. `host/src/infrastructure/plugins/plugin-registry.ts` reads them.

Settings › EML Plugins (`frontend/src/components/settings/view/tabs/PluginsTab.tsx`, `lib/plugins-admin.ts`)
shows them in four views: Installed (tier, parts, sign-ins, spaces), Spaces (a switch per plugin and
space, with the sign-in it uses), Connectors (the claude.ai connectors per space) and Add plugin
(a custom MCP server by command or URL, its secret values stored as a sign-in of its own); a plugin
opens on its own page with its parts, sign-ins, spaces and what its tier lets it do. Sign-ins and
custom servers are managed on the cockpit's own machine only.

**Gmail** (`plugins/gmail/`) has a channel part (the bridge's mailbox) and an MCP part (mail and
calendar tools for the user's own sessions, `plugins/gmail/mcp`) on one Google sign-in. The cockpit
signs in with the user's own OAuth "Desktop app" client (`host/src/infrastructure/plugins/google-sign-in.ts`,
`<home>/plugins/google/`, owner-only): the client JSON once, then Google's consent page and the
address the browser ended on pasted back — it needn't load, so this works over remote access too
(`/api/plugins/google/*`). A space may use several Google accounts at once; each sign-in is its own
MCP server (`gmail`, `gmail-<short name>`) and its own bridge account. An official plugin keeps its
server names, so the gmail plugin's servers replace imported servers of the same name.

**WhatsApp** (`plugins/whatsapp/`, see its README for the terms-of-service warning) links a number as a device of
the user's phone: a sign-in of kind `device-link` holds no secret, the bridge keeps the device's keys. It is linked in
its plugin page with a QR code or a pairing code here or through remote access (`/api/v1/plugins/device-link/<id>/*`, `DeviceLink.tsx`),
which goes to the bridge (`/v1/accounts/<id>/link`). The host reads the bridge every 30 seconds
(`application/contact-inbox.ts`, `application/device-links.ts`): a chat no task holds becomes a new-contact item of the
Inbox in each space where the plugin is on (`domain/inbox.ts` `contactItems`), pushed once per new message as
"WhatsApp" and a count; a link the phone ended marks its sign-in to link again. The page opens a contact beside the
list (`ContactPanel.tsx`, `/api/v1/contacts/*`, page only): Create task starts a session of the space's agent with the
cockpit's brief (`application/contact-brief.ts`), Add to task links the chat to an open task and wakes it, Ignore hides it
until the next message. A session's tools (`dist/whatsapp-mcp.cjs`) run in one process for every session, a plugin
that needs its caller (below): they call `/api/v1/chats/*` with the plugin's key and the caller assertion of the tool
call they serve, and the host acts for that session, in its space and for its task (`chats-api.ts`,
`application/chat-tools.ts`). The process holds no session variable, so it works alike for Claude, Codex and Qwen, in a
space with a runtime of its own too. A wake for a chat comes as `POST /v1/tasks/<id>/wake` with `channel: 'whatsapp'`,
and without `sessionId` when a person added the chat to the task.

**A plugin that needs its caller.** An MCP server of an official plugin that acts for the session calling it declares
`caller` on its stdio part, with `shared` (`domain/plugin-manifest.ts`; anything else is refused). Without secrets the
cockpit runs one process for the plugin (`infrastructure/plugins/shared-mcp.ts`), reached at `<relay>/plugin/<id>`;
with secrets (the slack plugin) one process per sign-in, reached at `<relay>/<sign-in id>`. It writes into each space's
session files an entry for that address with its relay key and the session's MCP token and id: Claude Code's `mcp.json` with the
space's token and `${COCKPIT_SESSION_ID}`, Codex with `env_http_headers`, Qwen Code with `${ENV}` headers. No
session variable reaches any plugin server. On every request the relay (`infrastructure/plugins/mcp-relay.ts`,
`plugin-caller.ts`) checks the relay key, then that the call comes from this machine with a space's MCP token and a
session the ledger knows in that space, and that the plugin is on there; a refusal of a local caller answers 409, so
Claude Code does not skip the server afterwards. It passes the process a caller assertion (`x-eml-caller`) and nothing
the session sent about itself.

- **The shared mode's contract.** The process gets `EML_MCP_HTTP_KEY` (the bearer key on every request) and
  `EML_CALLER_PUBLIC_KEY`, serves Streamable HTTP on `127.0.0.1`, writes `EML_MCP_LISTENING <port>` to stdout once it
  listens and ends when its stdin closes. Without its settings it does not start.
- **The assertion** (`infrastructure/plugins/caller-assertion.ts`) is a JWT signed with a per-boot Ed25519 key whose
  private half stays in the host: header `{"alg":"EdDSA","typ":"JWT"}`, claims `sub` (the session), `space`, `task` (left
  out when the session works on none), `aud` (the plugin's id), `iat`, `exp` (60 seconds later) and `jti`. The plugin
  verifies the signature with `EML_CALLER_PUBLIC_KEY` (base64url SPKI DER), that `aud` is its own id and that `exp` has
  not passed, and refuses every request without a valid one. It binds an MCP session to the caller that opened it.
- **Calling the cockpit back.** Only a plugin the host grants routes (`domain/plugin-grants.ts`, never the manifest:
  whatsapp → `/api/v1/chats/*`, slack → `/api/v1/session-files`, which stores a file in the calling session's files
  folder: `session-files-api.ts`) also gets `EML_COCKPIT_URL` and `EML_PLUGIN_KEY` (per boot). It calls with
  `x-eml-plugin-key` and the assertion of the request it serves in `x-eml-caller`, never one kept from before; the
  cockpit verifies the assertion again for that plugin, takes each one once, and checks the session in the ledger. The
  key alone, or an assertion for another plugin, opens nothing.

**Per space** (`host/src/application/space-plugins.ts`, `<home>/plugins/spaces.json`): a plugin is on
or off in each space, all or nothing; a part can be switched off for every space. A plugin with a
sign-in uses one of the user's connections there (`<home>/plugins/connections.json`, owner-only:
the values a plugin's `{ secret }` settings stand for, never sent to the page). From this the cockpit
writes each space's session files whenever a switch changes (a running session keeps what it started
with): `mcp.json` holds the brain and the MCP servers of its plugins under their server names, and
`settings.json` lists the claude.ai connectors and Claude Code plugin servers switched off in it as
`deniedMcpServers` (Claude Code honours a name there for a single connector; `--strict-mcp-config`
would drop every connector, so a space without an agent runtime stays non-strict). An agent with a
runtime of its own keeps `--strict-mcp-config` and gets its space's plugin servers in place of its
`agent.json` list. Codex reads one `config.toml` for every space: each space's plugin servers are
written there switched off, and a session switches on its own with `--config mcp_servers.<name>.enabled=true`.
Qwen Code reads one `settings.json` for every space the same way: each space's plugin servers are written
there (`host/src/infrastructure/providers/qwen/plugin-servers.ts`), and a session starts only the cockpit's
own and its space's with `--allowed-mcp-server-names`.

**One sign-in for every model.** A remote Streamable HTTP server without a key of its own (no header,
no secret in its address, not on this machine) is reached only through the cockpit's own sign-in
(Settings › Plugins, OAuth, served through the relay): one sign-in serves Claude, Codex and Qwen in every
space that picks it. The import and Add plugin mark such a server for it (`needsCockpitSignIn` in
`host/src/domain/space-plugins.ts`); one imported before is moved over once (`spaces.json` → `done`
`require:cockpit-sign-in`). Until the user signs in, it stays out of the spaces' session files.

**The sign-in check before a run** (`host/src/domain/sign-in-gate.ts`, `application/sign-in-gate.ts`): a
task's record names the MCP servers its runs need (`needs`, set with the schedule tool). Before the task
runner starts the task and before a run of its schedule, the cockpit checks them against its own sign-in
records: a sign-in the server refused to renew (`signInNeeded`), none picked in the space, or the plugin
off there. Then the run does not start, and the task's owner gets a do ask in the Inbox (wait `sign-in`);
it comes off by itself once the sign-ins are back, and the run goes ahead (a run of the schedule waits up to
an hour, then fails and is told).

On a home's first boot with plugins the cockpit-wide switches of before carry over to every space,
and the MCP servers configured outside the plugins are imported once
(`host/src/infrastructure/plugins/mcp-import.ts`): the user-level servers of the cockpit's Claude
config (`<home>/claude-config/.claude.json`) and each agent runtime's `mcp-servers.json` (as far as its
`agent.json` lists them) become custom MCP plugins under their own server names, on in exactly the
spaces that loaded them; their values go into connections. `.claude.json` is copied to
`<home>/plugins/backups/` first and keeps only what couldn't be imported; agent files stay untouched.
The channel bridge's accounts file (`<home>/channel-bridge/accounts.json`)
is written by the cockpit from the channel plugins: one account per connection, listing every space
with a job token where the plugin is on with it; a change restarts the bridge with it. A file
written by hand before becomes the gmail plugin's connections on that first boot, each keeping its
account id (the bridge's cursors and threads carry on), after a copy to `<home>/plugins/backups/`.
`spaces.json` → `done` records each step, so it never runs twice. To undo it: copy the backup over
`<home>/claude-config/.claude.json` (and the accounts backup over `<home>/channel-bridge/accounts.json`)
and remove `<home>/plugins/` (that also resets the switches). A plugin switched off leaves the menus, its routes answer 404 (Notes:
`/api/notes`), and a pane showing it moves to the first plugin still on, or to the terminal; what it
holds stays — notes stay engrams. Brain off hides only the pane view: the header's Brain tab and the
agents' brain stay. With every plugin off, the tab bar shows only the session's views.

**Worktrees** (`components/worktrees/WorktreesPane.tsx`) shows the project folder's git worktrees
against the default branch — changes, commits ahead/behind, when it was added, the sessions working
there and the ports its processes listen on — and below them the other local ports (who started them:
a cockpit session, another cockpit, the system). Read-only: `GET /api/plugins/worktrees/git?projectId=`
takes the folder from the project registry, never from the request; `…/ports` lists the user's
listening TCP ports (`lsof` + `ps` on macOS and Linux, none on Windows yet) with command lines whose
secrets are blacked out. A session's worktree is the cwd its agent's hooks report (ledger `workdir`).

**Repository** (`components/repository/`, loaded on first use: it brings CodeMirror) is a read-only code view of
one checkout — the project folder or one of its worktrees (a worktree row opens it there): what is
uncommitted and what the branch committed since the default branch as GitHub-style diffs, the whole tree
with a file search and any file in it, the commits and each one's diff. `GET /api/plugins/repository/*`
(`host/src/plugins-repository.ts`) takes the folder from the registry, a checkout only from its
`git worktree list`, and a path only when it resolves inside the checkout (symlinks too); files that
look like they hold secrets (`.env`, keys) show only on an explicit reveal. A folder that is no
repository shows as plain files.

**Shell** (`components/shell-plugin/`) is a terminal on this computer: the user's login shell in the home
folder, as their terminal app opens it, of no project. It is the sessions' xterm and runs in the same PTY
bridge (`init` with kind `shell`), with the common variables only — none of the cockpit's (spawn token, brain,
agent config) — and no ledger entry; a reload reattaches, closing the pane ends it
(`DELETE /api/plugins/shell/<id>`), and once it exited Enter starts a new one. It opens for a client on this
machine; remote users get it only after `eml-cockpit remote shell on` (remote.json `shell`), never from the browser.

**Time** (`components/time-plugin/`, `host/src/time-tracking.ts`) counts work time on its own, with no
start or stop. The user's clock: while a cockpit tab had input in the last 5 minutes, it posts a beat every
30 seconds (`POST /api/plugins/time/beat`) naming the active pane's session or project; a hidden tab goes on
for 2 minutes (a look elsewhere still counts), then pauses. The host credits the time between two beats to
the earlier one, so several tabs feed one clock; a gap over 90 seconds, or a beat marked `fresh` (back after a
pause), counts nothing. The agents' clock: the time a session's turn runs (turn state `working` until
any other). One clock per cockpit, across its spaces: a beat names the open space, a session counts in the
space the ledger keeps it under. Both go to the project, the session and the session's task (task runs), per local day in
`time/<YYYY-MM-DD>.json` under the cockpit home: ids and seconds only, nothing while the plugin is off. The
view (`GET /api/plugins/time?days=`) shows today or the last 7 days per space and project, the agents in their own
column; the host names the spaces, projects and tasks, each in its own space's brain.
Community plugins (sandboxed, from a catalog) are a later step.

## Claude Code

The cockpit brings its own Claude Code and never uses — or changes — one installed on the computer
(`src/infrastructure/providers/claude/runtime.ts`). Each app home has its own copy:

```
~/.eml-cockpit/claude/
  versions/<v>/claude   a verified release, never modified
  current -> versions/<v>
  bin/claude            what sessions run (also first on their PATH)
  runtime.json          active + previous version, last check, last result
```

- **Source:** Anthropic's release channel (`downloads.claude.ai/claude-code-releases`, the one
  `claude.ai/install.sh` uses), channel `stable`. A binary is used only after its size and sha256 match
  the release manifest, on macOS its code signature is Anthropic's, and it answers `--version`.
- **Updates:** in the background (first check a minute after start, then every 6 hours; Settings ›
  Models › Claude Code to check now or switch it off). A new version goes into its own folder, is
  verified, and only then `current` switches — new sessions use it, running ones keep theirs. A failed
  download or check leaves `current` as it was. The active and the previous version are kept; *Go back*
  returns to the previous one and skips the abandoned version from then on.
- **No downgrade:** the first install takes the channel version, or a newer one this home's config has
  already run, so existing transcripts keep resuming.
- **Claude's own updater is off** in every session (`DISABLE_AUTOUPDATER=1`) — otherwise a cockpit-run
  `claude` would install a native copy into your `~/.local`.

## Codex

Codex is the second agent CLI a session can run with (Settings › Models › Agent; the agent picker of
the launchers starts a chat with either). The cockpit owns its copy the same way
(`src/infrastructure/providers/codex/`), under `~/.eml-cockpit/codex/` with the layout above
(`versions/<v>/bin/codex`).

- **Not installed unasked:** Settings › Models › Codex › *Set up now* downloads it (a few hundred MB).
  From then on it updates like Claude Code.
- **Source:** the npm registry (`registry.npmjs.org`, package `@openai/codex`, the platform build
  published as version `<v>-<platform>`), dist-tag `latest`. The package is used only after its sha512
  matches the one the registry lists, on macOS the binary's code signature is OpenAI's, and it answers
  `--version`. On Linux the checksum comes from the same registry as the package — there is no second
  check.
- **Own home, one per login:** `~/.eml-cockpit/codex-config` for the home login and
  `~/.eml-cockpit/logins/<id>/codex-config` for another (`CODEX_HOME`, see Logins): sign-in, `config.toml`, hooks,
  sessions, skills — separate from your `~/.codex`. Codex's own update check is off there.
- **Sign-in:** Settings › Agents › the agent's Codex row › *Sign in to Codex* runs ChatGPT's device-code sign-in through a
  `codex app-server` of its own in the agent's own Codex home (`account/login/start`): the page shows OpenAI's verification link and a
  one-time code to enter there, and the sign-in finishes by itself. Whether Codex is signed in comes from
  `account/read`, cached until a sign-in or a Codex session ends (`providers/codex/account.ts`).
- **One home per login, every brain space on it:** nothing in a home names a brain. A session gets its space
  through its environment — `COCKPIT_MCP_TOKEN` and `COCKPIT_SESSION_ID`, which `config.toml` tells
  Codex to send as headers to the host's brain MCP endpoint (`env_http_headers`), and
  `EML_HOOK_CONFIG`, the path of the space's EML hook config, which the hook commands read through
  the shell. So the hook text never changes between spaces or boots, and no brain token reaches a
  session or a file Codex rewrites.
- **Permissions** (Settings › Models › Codex permissions): a session runs in Codex's sandbox — writes
  only inside the project folder, no network for shell commands. What happens when it wants to go
  beyond that is the setting: **Auto** (default) — a second model reviews the request (Codex's
  Auto-review) and allows what the user asked for, the rest comes to the user; **Ask** — every such
  request comes to the user; **Off** — no sandbox and no questions. The reviewer judges a request
  against what the user asked for; it is not a barrier against the user's own instructions.
  *Network in the sandbox* (per agent, Settings › Agents › How it works) opens the network for commands. Worker
  sessions and task runs always run in Auto.
- **Hook trust:** Codex runs a hook from its home's `hooks.json` only once its current text is trusted
  (`hooks.state."<path>:<event>:<i>:<j>".trusted_hash` in `config.toml`, which Codex's terminal writes on "Trust
  all"). The cockpit trusts its own hooks itself whenever it writes them, at every boot: one entry per hook of its
  own `hooks.json`, with the hash Codex computes for it, and none left for hooks that file no longer has
  (`providers/codex/hook-trust.ts`). So sessions run them in the chat and in a terminal without asking. Hooks that
  are not the cockpit's — a project's own, yours — keep whatever trust Codex gave them.
- **Chat:** on `codex app-server` (`chat-runtime.ts`). What a chat runtime offers beside the
  basics it names in `capabilities.features` (domain `RuntimeFeature`), and the view shows only those controls.
  A Codex chat has no `/` commands, stops a subagent by interrupting its thread's turn, takes a reasoning effort
  per session (the agent's reasoning effort in Settings › Agents › How it works: the default), reconnects its tool servers by reloading their
  configuration (no per-server on/off) and signs in to a web tool server over OAuth from the MCP panel. A
  subagent's thread is kept apart from the session's: its calls show on its agent card. Workers and task runs
  start in the chat too (in Auto), a session in the chat can be sent a message — a stopped
  one resumes its thread for it — and answers with `send_message` of the MCP server `cockpit`; a Codex session
  that ran in a terminal still takes no message. Tool limits cannot be held: a Codex worker given them is refused.
  The session's turn state comes from app-server's own turns (`reportsTurns`), not from the hooks: app-server
  runs the cockpit's hooks only once they are trusted and never asks. Should they not be (a Codex that hashes
  hooks differently than the cockpit trusted them), the chat says so in the conversation; it then runs without
  the brain boot, project and task context.
- **Session requests and task runs:** a Codex session names itself, messages sessions, schedules and runs a task
  like a Claude Code session. Its sandbox has no network, so its CLIs hand a request over as a file in
  `~/.eml-cockpit/spawn-inbox` (owner-only; the request carries the same per-boot token as the HTTP
  way); that folder and `~/.eml-cockpit/tasks` are the only places outside the project a sandboxed
  session may write to.

## Steps keep their results

A step (a `part_of` sub-task) keeps its result: its last `end_turn` call, with `for_parent` for what its main task should read
with it, is in its own journal. It wakes nobody. A step that has a question, is stuck or failed asks its owner, from any level.

A session on a task with steps reads where they stand with every prompt it gets (`application/task-reads.ts`): direct steps
with result and points, deeper ones a line each, read from the steps themselves. It waits for that at most 2 seconds; without
an answer the prompt goes all the same and says so. Nothing new since the session's last read is one line (a Qwen Code
session gets all of it each time: it does not report every compaction). The chat shows each read as a grey line
(`steps-reads/` keeps them). `read_tree` gives a step the whole tree, from the top, before it changes something live or
shared. An ask in the Inbox says when a step below has news since; it never blocks.

When the last step closes, its main task's agent is woken to check the goal, one level up (`application/hand-backs.ts`):
delivered at least once to the main task's newest open session, held while the owner is in that chat (at most 5 minutes,
never over a draft), never into a running turn. Nobody has it open: its delegate's session is started. Without a delegate a
session of the space's agent only checks the goal, adds one step or asks the owner. The thresholds are `settings` in
`~/.eml-cockpit/hand-backs.json` (seconds, read at start): `inputSeconds`, `messageSeconds`, `holdSeconds`, `settleSeconds`.
Rows of an older version that were on their way wake nobody; one not yet in the main task's journal is written there. The
file as it was is beside it for 14 days (`hand-backs.json.before-steps`).

## What it touches

State is persistent under the app home `~/.eml-cockpit/` (`EML_COCKPIT_HOME`; chmod 700 — `data/` = control.db + brains; `claude/` =
the cockpit's own Claude Code; `claude-config/` =
the app's `CLAUDE_CONFIG_DIR`, pre-seeded with onboarding/theme and per-project trust;
`codex/` and `codex-config/` = the cockpit's own Codex CLI and its `CODEX_HOME`, once Codex is set up;
`logins/<id>/` = the config folders and Qwen key of each login added besides the home login (owner-only);
`spawn-inbox/` = worker requests from sandboxed sessions, read and removed at once; `tasks/` = task-run files;
`channel-bridge/` = the channel bridge's database (owner-only; also a WhatsApp device's keys), tokens, address, accounts file and `media/` (images of chats, owner-only);
`bin/node` = a link to the host's node for the session hooks (their text names it and `app/current/…`, so it survives updates);
`projects.json` = the project registry; `sessions.json` = the session ledger; `hand-backs.json` = the last steps' closes on their way to a main task (`.before-steps`: an older version's, kept 14 days);
`steps-reads/` = the reads a chat shows, one owner-only file per session, removed with it;
`chat-files/<session>/<upload>/<name>` = files of any type attached to chat messages (at most 50 MB each, owner-only), removed with their session and at boot when no session has them; the agent gets each one's path in its message and Claude Code reads it without a permission card;
`waiting-starts.json` and `waiting-messages.json` = what waits for a place (set aside when the cockpit was down for more than a day); `config` = the
brain tokens (the spaces' and the agents'), the human's handle and the spaces' agent bindings, chmod
600; `eml/spaces/<id>/config` = the host's hook routes + the space's MCP token for the session hooks,
rewritten each boot; `agent-temp.json` = whether new sessions get a temp folder of their own and how the cleanup treats
those folders, chmod 600; `agent-temp-log.jsonl` = what the cleanup moved, restored and deleted, ids and sizes only, chmod 600).
Outside the home, a session started while that switch is on (the default) keeps its temp files (`TMPDIR`, `TMP`, `TEMP`,
`CLAUDE_CODE_TMPDIR`) in `eml-cockpit/<8 hex of the home path's sha256>/s/<12 hex of the session id's sha256>/`
(owner-only; short, so the unix sockets tools make there fit) for its whole life: on Linux under `$XDG_CACHE_HOME` or `~/.cache`, on macOS and Windows inside the system's temp space
(`$TMPDIR`, `%TEMP%`), which the OS cleans. A session started before, or while
the switch was off, keeps the temp it had (the system's, or its agent runtime's own).
On Linux the cockpit cleans those folders itself (`application/temp-cleanup.ts`, every 30 minutes): a folder goes to
`eml-cockpit/<home key>/trash/` beside them (one rename, same disk) once its session has been put away for a day (Settings ›
Preferences › Temporary files), its task is closed or it was a scheduled run, no session it started is open, no process of
the user's has it open (`/proc`), and it holds nothing that exists nowhere else (git changes, stashes or commits not on a
remote, `*.bundle`/`*.patch`/`*.diff` files); anything it cannot tell keeps the folder. The trash keeps a folder 7 days
(3 when it holds files that look like data) and, while "Ask before deleting" is on, deletes nothing without the user's OK;
a session that starts again gets its folder back. On macOS and Windows the cockpit only reports what the folders take.
Each brain file also holds its op log: every write since brain schema 21, in order and hash-chained, and
a snapshot of the brain as it was when the log began (once, roughly a quarter of the brain's size). The log
is never rewritten — a secret that lands in a brain stays in its history, so rotate the secret.
Claude sign-in (Settings › Agents, per agent): by default the regular Claude Code login, which the host runs with
`claude auth login` from the page (`providers/claude/sign-in.ts`: the page shows the link, the code the user pastes goes
to the CLI's stdin and nowhere else), and which Claude Code keeps per config dir — separate from your own Claude login. Optionally a `claude setup-token` for
runtimes without a browser: stored as `claude-login` (chmod 600, write-only from the browser) and injected via
env only when `agents.json` switches sessions to token mode — into a terminal session's environment and into the
one the Agent SDK starts Claude Code with for a chat session, never into a file. A terminal fallback session keeps the
input at the bottom of the pane: it starts with Claude Code's fullscreen renderer (`CLAUDE_CODE_NO_FLICKER=1`). Every session gets the EML
hooks (`eml-mcp-server hook session-start|user-prompt-submit|stop`: boot, reminder, consolidate before a compaction) and the EML skills
(`consolidate`, `checkpoint`, `getting-started`) from the bundled `@engramprotocol/mcp-server` — nothing is read from `~/.claude`
or `~/.eml`. The Worktrees and Repository plugins run `git` in the projects' folders (Repository without
external diff tools or textconv filters, so a repository's config can't make a read run a program), Worktrees also `lsof`/`ps` over the user's own
processes, all read-only. The agent's environment is built from an allowlist (PATH, HOME, locale, proxy/
cert vars) plus the injected isolation vars — nothing else the host inherited reaches a
session. Real `~/.claude` is never written. The PTY WS is guarded by a same-origin check + a
one-time nonce.

## License

AGPL-3.0-only — see `LICENSE` and `NOTICE` at the repository root.
