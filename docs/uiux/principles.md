# EML Cockpit — UI/UX principles

These are the rules every change to the cockpit's interface follows, whether a person or an agent
makes it. Each one is short enough to check in a review. Where a rule comes from a recorded design
decision, the decision's name is given in brackets, e.g. *[ui-time-formats]*.

**How to use this document**

- Read it before you change anything under `cockpit/frontend/`, and before you build a mockup for the cockpit.
- Order of precedence: (1) this document, (2) the patterns the neighbouring screens already use,
  (3) general guidance (Apple HIG, NN/g, WCAG 2.2 AA). A local pattern beats a general one, unless it
  breaks an accessibility floor (section 8).
- A deviation needs a code owner's OK (`.github/CODEOWNERS`), asked for in the pull request and named
  in its description. Don't settle a conflict between two rules on your own: ask.
- When a design decision changes a rule, the pull request that builds it updates this file too.

---

## 1. Words: one word per meaning, one meaning per word

- **One word per state, everywhere.** Everything that waits is *Waiting*, whether it waits on you
  or on someone else. An agent at work is *Running*. A task nobody has started is *Open*. *Approve*
  is the word for every review. In the UI it is a *mission*, never a *project*.
  *[waiting-wording-nobody-hint-space-filter, inbox-simple-buttons-and-got-it, missions-stage-1-rename-in-ui-only]*
- **No label carries two meanings.** If two situations need different actions, they get different
  words. Example: *No owner* (nobody owns the task) and *Nobody on it* (an owner, but no agent and no
  person is working on it) are two labels, not one.
- **State is a word, not only an icon or a colour.** An icon or a colour may sit next to the word,
  but it never replaces the word where the states could be confused (Scheduled, Parked and
  *Nobody on it* look alike as icons). *[cockpit-theme-v1: glyphs must be clearer than the demo]*
- **Never show a zero part.** Leave out a part that is empty instead of counting it:
  do *"2 waiting"*, don't *"2 waiting · 0 working"*. A whole empty list says so plainly
  (*"Nothing needs you"*).
- **State an unset value plainly.** *"no date"*, *"Not delegated"*, never a blank or a dash that
  makes the reader guess.
- **Say each thing once.** A time, a name or who acts next appears once per row or panel, not in a
  title, a subline and a chip at the same time.
- **Name a person only when it isn't you**, and when a person and an agent work together, name
  the person.
- **Short names where space is short.** Missions, spaces and tasks show a shortened display name in
  cards and chips, and the full name where there is room. A task's display title is the only name its
  work goes by. *[short-display-names-for-missions-spaces-tasks]*

## 2. Time: five forms, one helper

| Kind | Form | Never |
|---|---|---|
| Point in time | `09:00` today, `4 Dec 09:00` otherwise, `4 Jan 2027 09:00` in another year | "tomorrow", "yesterday", a weekday |
| Age (only where freshness matters) | `now`, `5m ago`, `3h ago`, `2d ago`, `3w ago`, `4mo ago` | other spellings of age |
| Due date (a day) | `due 4 Dec`, red when overdue | "today", "in 3 days" |
| Duration | `12m`, `2h 5m` | |
| Choice in a menu (Later, Next look, Hand over) | the day word, then the date: `Tomorrow · 6 Dec 09:00` | the day word anywhere else |

*[ui-time-formats]*. Format times with the helpers in `cockpit/frontend/src/lib/time.ts`,
`lib/time-zone.ts` and `lib/task-board.ts` (`when`, `dueLabel`, `snoozeLabel`, `age`), not with
`toLocaleDateString` or a new `Intl.DateTimeFormat` in a component. A parked item always says when it
comes back: `back 6 Dec` or `no date`.

## 3. Colour and type: neutral base, colour only where it means something

- **Tokens only.** Every colour, size, radius and spacing comes from a token in
  `cockpit/frontend/src/index.css`. A component names the role (`text-muted-foreground`), never the
  value (`#636366`). `design-tokens.test.ts` fails on new literals.
- **The base is black, grey and white.** Colour means something:
  **orange** = it waits on you; **red** = stopped, failed, or overdue. Every other state is a grey
  with a word. *[cockpit-theme-v1, design tokens v2]*
- **Status text uses the ink token** (`--color-you-ink`, `--color-stopped-ink` …), never the raw hue;
  raw hues are for dots, bars and borders only.
- **One typeface.** The new interface (`html.ui-v2`) sets UI text in Geist. Times and numbers use the
  same font with tabular figures, not a monospace font. Code stays monospace.
- **Light only for the new interface for now.** *[cockpit-theme-v1]*

## 4. The same thing looks the same everywhere

- One set of state icons, one count style (orange number), one header pattern, one task card: a task
  looks the same on a desk, in the Inbox, on the Tasks page and in Missions.
  *[task-tree-whole-tree-and-state-icons, sidebar-one-marker-per-row, desk-task-panel-and-section-bands]*
- **Page header:** one row with title, tabs, filters (Space first) and then the view switch. It shows
  no counts. A filter gets a grey fill when it differs from its default. *[page-header-quiet-controls]*
- Reuse the existing component before writing a new one. A new pattern that only one screen uses
  needs a reason in the pull request.

## 5. Calm and dense

- **At most one marker per row**, the most important one. *[sidebar-one-marker-per-row]*
- **Rows stay on one line.** Lists have a maximum width and don't have to span the page.
  *[tasks-list-one-line-rows, routines-tab-flat-by-next-run]*
- **Truncate the least important part first**: the mission name before the state chip and the time,
  which are never cut.
- **Fold what is secondary, and show its count.** A closed fold shows its count and no hint sentence.
  Done items appear behind *Show done*. *[tasks-show-done-toggle-one-line]*
- **No empty slots and no half-ready features.** Don't reserve space for something that isn't built
  yet, and don't show a field the system doesn't fill well yet.
- **Don't move what someone is reading.** New content gives one short signal, and it doesn't push
  away the text under the reader's eyes.

## 6. Attention: the Inbox asks only for what needs you

- The Inbox holds what needs the user's action. Each row says, in one grey line, what is needed.
  When nothing is left, it says *"Nothing needs you"*. *[inbox-needs-you-only-confirmed, inbox-row-layout]*
- Ask for attention rarely. Something that needs no action is not a notification.
- Each decision request holds everything needed to decide, in one place.

## 7. Actions

- **One main action per kind**, plus one fixed `⋯` menu for the rest. *[inbox-simple-buttons-and-got-it]*
- No extra button where the message box already does the job.
- One *New task* entry point. Pages don't each get their own *+ New* button.
- Buttons and functions that exist stay. A redesign changes how something looks, not what it can do.
  *[redesign-keeps-existing-functions]*

## 8. Floors that override everything above

- WCAG 2.2 AA: text contrast of at least 4.5:1, input borders of at least 3:1, a visible focus ring,
  everything reachable by keyboard, targets of at least 24×24 px.
- Colour is never the only signal (section 1).
- Respect reduced motion (`prefers-reduced-motion`). Motion shows a change of state, not decoration.

## 9. Changing the UI

- **Nothing is removed without a reason and an agreement.** Name every removed element, button or
  function in the pull request, with the reason, and get a code owner's OK.
  *[redesign-keeps-existing-functions]*
- Look at the change in the running dev cockpit (`pnpm run cockpit:dev`), or render it with real
  data, before you commit. `tsc`, the build and unit tests miss layout and wiring.
- Check the empty state, one long-data case (long titles, a 3-digit count) and the phone width.
