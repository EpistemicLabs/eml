---
name: report-issue
description: Send a bug report, a feature request or feedback about EML / the EML cockpit to the makers of EML, under the user's EML account. Gathers what happened from the session and the user, adds the cockpit's redacted diagnostics (versions, runtimes, autostart, host log), shows the full draft and sends it with the send_feedback tool only after the user approved it. Invoke when the user says "report an issue", "report a bug", "file an issue", "feature request for the cockpit", "feedback for EML", "Bug melden", "Issue aufmachen", "Feedback an EML", or after they answered 👎 to "Do you like EML?".
---
<!-- managed-by: engramprotocol-setup -->

# report-issue

Sends a bug, a feature request or feedback about EML to the people who make
it, through the cockpit's `send_feedback` tool. It goes out under the user's
EML account: the makers read it and can answer by email. It is not public.

Only for EML itself: the cockpit, the brain, the MCP server, the shipped
skills and hooks. A bug in the user's own project is not EML feedback; say so.

**Without `send_feedback`** (a terminal session, or a cockpit without the
tool): nothing can be sent from here. Tell the user to open a chat in the
cockpit (New task, or any session in the chat view) and say "report an issue"
there. Don't send it another way.

## 1. Gather

From the session first, then ask the user only for what is missing:

- **Kind** — `bug`, `feature` or `feedback` (anything else: what they like,
  what they miss, what feels wrong).
- **Bug:** what the user did (steps), what they expected, what happened instead,
  how often (always, sometimes, once), error messages verbatim.
- **Feature:** the problem it solves, the behaviour wanted, alternatives tried.
- **Feedback:** what is missing or in the way, in the user's own words.
- **Started from 👎** ("Do you like EML?"): begin by asking what is missing
  for them, in one short question, and let their answer decide the kind.
- **Diagnostics** (bugs) — collect, don't ask. Inside the cockpit run its
  diagnostics command; it prints one Markdown block with the cockpit version and
  how it runs, OS and node, the autostart, the Claude Code and Codex runtimes
  with their last install or update result, the app updater, and the host log's
  errors and last lines — already redacted (project folders and names, user
  name, home paths, ids, tokens):
  - bash, zsh, Git Bash: `node "$COCKPIT_DIAGNOSE_JS"`
  - PowerShell: `node $env:COCKPIT_DIAGNOSE_JS`

  The block goes into `diagnostics` **as printed** — don't reword it, don't
  spread it over the text, don't drop its log parts: maintainers read it as a
  whole. Feature requests and feedback need none.

  If `COCKPIT_DIAGNOSE_JS` is unset (an older cockpit), collect by hand instead:
  the cockpit version from Settings › About (ask), OS (`uname -sr`; macOS
  `sw_vers -productVersion`; Windows `[Environment]::OSVersion`), and
  `claude --version` or `codex --version`, whichever this session runs.
- **Browser** and version, when the bug is in the cockpit UI — ask.

## 2. Keep it clean

The makers need what happened, not the user's work. Before drafting, strip:

- names of people, customers or companies, e-mail addresses, brain content
  (engram text, project names, task titles), conversation content;
- home or project paths — replace with `~/…` or `<project>`;
- secrets of any kind — tokens, keys, `.env` values, URLs with credentials.

The diagnostics block is redacted by the cockpit, but read it once before it
goes into the draft: a name it does not know (a customer named in a log line,
say) can still be there — replace it like the rest. Logs you add yourself:
shorten them to the lines that show the error. When in doubt, leave it out and
mention it in the summary to the user.

## 3. Draft and approve

The text starts with a short, specific title line ("Terminal pane loses focus
after desk switch", not "Bug: problem"), then:

```markdown
## What happened            <!-- feature: ## Problem · feedback: ## What is missing -->
## Steps to reproduce       <!-- feature: ## Proposal · feedback: leave out -->
## Expected
## Environment              <!-- bugs only: browser, anything the diagnostics lack -->
## Notes                    <!-- screenshots described, workarounds -->
```

Leave out sections that would stay empty. Show the user the complete draft:
the kind, the text and the diagnostics, in full. Ask for an explicit yes.
Never send without it, and never send anything they did not see: what they
approved is exactly what goes out.

## 4. Send

```
send_feedback { kind: "<bug|feature|feedback>", text: "<the approved text>", diagnostics: "<the approved block>" }
```

Leave `diagnostics` out when there is none or the user did not want it sent.
Tell the user what the answer says: sent, or why not (for instance not signed
in to an EML account: Settings › Account). "Maybe not sent" means it may have
arrived: sending the same draft again is safe, the makers get it once.
