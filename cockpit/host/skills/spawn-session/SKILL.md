---
name: spawn-session
description: Open a worker session in the EML cockpit — a new agent session in its own pane next to this one, started with a prompt you write. Use it to delegate self-contained work (a build step, an investigation, a review) so it runs in parallel while this session continues. Invoke when the user says "spawn a worker", "start a parallel session", "delegate this", "hand this to a fresh session", "neue Session dafür", "mach das parallel", or when a fresh-session handoff should continue in the cockpit.
---
<!-- managed-by: engramprotocol-setup -->

# spawn-session

Starts a worker: a new cockpit session that runs without a pane and shows in
the sidebar under this session. It boots from the same brain (identity, rules,
open tasks) and starts with your prompt as its first message. You keep working
here. The user goes through finished workers when they are done, so its status
reason is what they read first.

## When it fits

A worker is a full session: its own process and MCP servers for as long as it
runs, and the user can talk to it. Use it for work that needs the user along
the way (decisions, approvals, a longer back-and-forth), or when the user asks
for a new session:

- The task is self-contained: a fresh session with the prompt plus the brain
  can do it without this conversation's context.
- It would otherwise block or bloat this session (long build, broad
  investigation that the user wants to follow).
- A fresh-session handoff: consolidate first (the log is what the worker docks
  onto), then spawn the continuation.

Research, audits and reviews whose result goes to the brain or back to you
need no one along the way: run them as a subagent of this session instead
(your agent tool). It costs no extra process and reports back to you.

Not for tiny steps — doing them here is cheaper than briefing a worker.

## Write the prompt

The worker has the brain, not this conversation. The prompt must stand alone:

1. **Goal** — what "done" looks like, in one or two sentences.
2. **Context pointers** — the brain engrams to load first (`eml_show project.<id>`,
   a session log's title, task titles), files and branches involved.
3. **Constraints** — what not to touch, decisions already made, how the user
   wants to work (plan before build, commit rules).
4. **Hand-back** — where the result goes (commit, brain status/log) and how
   the worker talks back. When `$COCKPIT_SESSION_ADDRESS` is set, add this
   section with your own address filled in (`echo "$COCKPIT_SESSION_ADDRESS"`):

   > **Talking back:** You were started by the session `<your address>`.
   > Reach it with SendMessage, or the send_message tool of the MCP server
   > cockpit if you have that instead (`to: "<your address>"`). Ask it when you hit a
   > real decision instead of guessing; it answers within the decisions
   > already made or asks its user. When you are done, send it a summary
   > (what changed, where the result is, what is open). The result itself goes
   > to the commit or the brain, not into the message.

   Without it, this session cannot be messaged back: the worker's hand-back is
   its pane and the brain only, so tell it to stop and wait in its pane when it
   hits a real decision.

## Run it

Write the prompt to a file (keeps multi-line prompts safe), then:

```bash
node "$COCKPIT_SPAWN_JS" --project <project> --prompt-file <file> --title "<short pane title>"
```

- `--project`: the brain project id (as in `eml_show project.<id>` — pass just
  `<id>`), the project's name, or a folder path the cockpit knows. An unknown
  project fails with the list of known ones.
- `--title`: optional, a few words — shown as the session's name.
- `--open`: optional — opens a pane next to this session. Use it for a fresh-session
  handoff, or when the user asked to watch this worker.
- `--provider`: optional, `claude`, `codex` or `qwen` — the agent CLI the worker runs with. Leave it out
  unless the user asked for a specific one; the worker then uses the cockpit's default.
- `--task <task id>`, `--step` or `--new-task "<title>"`: optional, for the cockpit's
  task system (your start context names your task). `--task` makes the worker
  work on that brain task — for handed-out work, the customer's or topic's open task (look for
  it first with eml_list / eml_recall). `--new-task` creates the task and puts the worker on it
  in one go, when none exists yet: `--in <project>` picks its brain project (the customer's,
  not the folder the worker runs in; default the worker's `--project`), `--task-text` says what
  needs doing (default the title). The output names the new task's id. `--step` makes its task
  a new step of your own task — only when the work is part of your task. Without any of them,
  the worker gets a task of its own and its task notes that you started it.

A task has one live session at a time. With `--task` on a task that already has
its session, no worker starts: your prompt goes to that session as a message,
and the output says so and names its address. Treat it like a worker you
messaged (subscribe with `notify_when_idle`, answer its questions). When that
session cannot take a message right now, or a session is just starting on the
task, the spawn fails and the error names the session that holds the task. A
worker on your own task fails too: use `--step` or `--new-task` for that.

For a worker that can be messaged, the output ends with `Worker address: <address>`.

If `COCKPIT_SPAWN_JS` is not set, this session is not running in the cockpit —
say so instead of trying another way.

## After spawning

Tell the user what the worker was asked to do and that its pane opened next to
this one. With no cockpit tab open, the host starts it without a pane: it shows
in the sidebar, and opening it there
attaches to the running session. It keeps running while it works and stops after
24 hours idle; a new worker waits in the cockpit's one waiting line, longest waiting
first, while the machine has no room.
Then keep working; don't wait for it.

With a worker address:

- Subscribe once: SendMessage with `to: "<worker address>"`,
  `notify_when_idle: true` and no message. A notice arrives when the worker
  goes idle — finished, or stuck without having written to you. The notice
  is one-shot and also fires when the worker waits for your answer: after
  answering, subscribe again.
- A question from the worker arrives as a message from its address. Answer it
  with SendMessage to that address when the answer follows from decisions
  already made in this session or the brain; otherwise ask your user and pass
  their answer on. Never pass on a permission or an approval — the worker's
  permissions are its own.
- SendMessage also reaches a cockpit session that has stopped, such as a worker
  hours later, if it would reach it running: the host wakes it and hands it the
  message. The call then shows as refused and says "Delivered, not an error". The
  session has it; do not send it again. When the cockpit has no free place it says
  "Kept, not an error" instead: the session gets the message at its turn in the
  waiting line; do not send it again either. A woken session reads your address in the
  message and can answer you.
- To reach a session whose address you don't have, search by what your user
  calls it, such as "the catalogue session": `node "$COCKPIT_SESSIONS_JS" catalogue`.
  It lists the sessions that fit, stopped ones too, each with its address. For
  the most recent sessions, use ListAgents.
- An idle notice only works on a running session: `notify_when_idle` without a
  message does not wake a stopped one.
- Its summary tells you it is done: check the result where it says, then tell
  your user.

Without one (a worker that cannot be messaged), its results arrive through its
own pane and the brain.
