# EML — Engram Protocol

**A typed memory for AI agents, on your own machine.** EML (Epistemic Memory Layer) stores what an
agent learns while working with you as typed *engrams*: decisions, rules, tasks, status, notes,
references, events, logs and profiles. They are linked in a graph, carry their provenance and have a
lifecycle (active, superseded, resolved). An agent loads its identity, rules and open work at the
start of a session, recalls what it needs, and writes back what it decided or learned.

This repository is the local product: the **EML Cockpit**, a web app where agents (Claude Code, Codex,
Qwen Code) work on the tasks in your brain, with everything it is built from.

## Quick start

**New to the Terminal or GitHub?** Follow [INSTALL.md](INSTALL.md): paste one line,
done. No GitHub account needed.

For developers: you need macOS or Linux, Node ≥ 22 and pnpm 10 (`corepack enable`).

```bash
git clone https://github.com/EpistemicLabs/eml.git && cd eml
pnpm install
pnpm run cockpit
```

This builds everything, starts the cockpit on `127.0.0.1` and opens it in your browser. A fresh brain
is created under `~/.eml-cockpit/`.

**Going back to an older version:** there is no way back below 0.28.0-alpha.4, in the app or from source:
nothing takes back the folders of the subscriptions it lays out. Restore the home (`~/.eml-cockpit/`) from the
backup made before the update: the steps are in [the 0.28.0-alpha.4 release notes](docs/release-notes/v0.28.0-alpha.4.md).

A version with an older brain schema also needs the brain backup from before the update.

To run a release as an app that updates itself (login service, update banner), use the one-line
installer from [INSTALL.md](INSTALL.md) instead. Details, updates and the development setup are in
[`cockpit/README.md`](cockpit/README.md).

## Words in the cockpit

- **Mission** — what the cockpit calls a brain project: a goal with its KPI, its latest update, its
  sub-missions and its tasks. The Missions page lists them, for one space or all. In the brain and the
  MCP tools it is a mission too (scope `mission.<id>`).

## What's in here

| Path | What it is |
|---|---|
| `cockpit/host` | The `eml-cockpit` package: the local host. It runs each agent CLI in a chat on its native runtime, starts the sessions that work on tasks, launches the brain server and serves the UI. |
| `cockpit/frontend` | The cockpit UI (Vite + React): desks with chat and brain panes, the task board and Inbox, sidebar, brain dashboard, graph and search. |
| `packages/core` | The engram store: SQLite schema and migrations, the op log (every write, hash-chained, rebuildable), moving engrams between brains with their history (an import in one log, a move-out in the other), typed validation, the graph, recall, boot. |
| `packages/protocol` | The team-brain protocol, shared by the cockpit and the relay: the op log format, device keys, sealed ops, membership, brain keys, invites, relay login. Described in [`PROTOCOL.md`](packages/protocol/PROTOCOL.md), with test vectors. |
| `packages/server` | The HTTP API over core, one SQLite file per brain, with token routing. |
| `packages/mcp-server` | `@engramprotocol/mcp-server`: the brain as MCP tools for Claude Code, plus the session hooks and skills. |
| `packages/channel-bridge` | The channel bridge: routes incoming mail to the task it belongs to, holds the task's replies as drafts and wakes its session ([README](packages/channel-bridge/README.md)). Gmail is its first channel (`plugins/gmail/channel`). |
| `packages/channel-bridge-sdk` | The contract a plugin's channel part implements: accounts, messages, and the adapter the bridge creates them from ([README](packages/channel-bridge-sdk/README.md)). |

## Development

```bash
pnpm build          # TypeScript project build (core, server, mcp-server)
pnpm test           # all test suites
pnpm run cockpit:dev  # dev cockpit on port 4318 with its own home (~/.eml-cockpit-dev)
```

The dev cockpit never touches the production home, and its header shows a **DEV** badge.

## License

AGPL-3.0-only (see [`LICENSE`](LICENSE)), except `packages/mcp-server` and `packages/protocol`, which are MIT.
Third-party notices are in [`NOTICE`](NOTICE).

Copyright © 2026 Dominik Tilman and Lasse Lung.
