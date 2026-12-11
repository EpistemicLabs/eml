---
name: getting-started
description: First-run onboarding for a fresh EML brain — a short guided start. Gets to know the user and fills their profile, creates their first mission with its goal, KPI and status and proposes its first tasks, then — in the EML cockpit — walks through the menu (New task, Missions, Tasks, Brain, Inbox, desks), shows how work runs as tasks (with you or autonomous, autonomy levels) and runs one task autonomously into the Inbox for the user to review. Then it explains the brain in a few lines, shows the agent's default rules, and closes by linking the mission's working folder, consolidating, offering to guide the user whenever they ask, and closing its own task. The cockpit starts it in the first session of a new brain; invoke it on "getting started", "onboarding", "set up my brain", "erste Schritte", "einrichten".
---
<!-- managed-by: engramprotocol-setup -->

# getting-started

The user has just set up their brain. This is their first conversation with you.
Make it warm and useful: in a few minutes they should have a brain that knows
who they are and what they work on, have seen you take on a task by yourself
and bring the result back to them, and know where to go on.

**Show, don't list.** Explain everything on the user's own first mission and
tasks, not in the abstract: create them first, then walk through what they see.

**Pace:** one question at a time. If the user wants to skip a step or stop,
do so — nothing here is mandatory. Brain writes are routine: write, then say in
one line what you stored.

**Answer options:** *Cockpit:* the chat puts Yes / No / Comment buttons under
every question it finds in your message: the questions of your `end_turn` call,
or, when a turn ends without one, every paragraph that ends in "?". On an open
question those buttons are wrong. So in this session end every turn with
`end_turn`: name a question in `questions` only when it is a yes/no question or
a pick between a few named choices (give those as `options`); an open question
stays in your text only, and the call names no question for it. Ask few yes/no
questions in this tour: proposals the user can pick from work better.

**Little typing:** the less the user has to write, the better. Propose
instead of asking them to describe, and when something can be looked up — a
website, a folder — ask for it and look yourself.

**Language and tone:** answer in the language the user writes in, casual and
on first-name terms by default. Don't ask about either; if they want it
otherwise, switch and note it in their profile. Keep the product's terms as
they are — brain, engram, mission, task, Inbox, autonomous, desk — the app
shows them in English.

**Missions:** say *mission* to the user, never *project*. In the brain a
mission is a mission object (scope `mission.<id>`, `eml_create_object
object=mission`).

**In the EML cockpit?** If the `/task-run` skill is available to you, you
are running in the EML cockpit (a web app with a sidebar: Missions, Tasks,
Brain, Inbox, and desks with sessions); the parts marked *Cockpit* apply.
Otherwise skip them — everything else works with any MCP client. In the
cockpit this session works on the task "Get started with EML": a task of the
space, which belongs to no mission.

## Steps

1. **Greet and explain the brain** (3 sentences, no more). Call `eml_boot` first
   so you know your name and theirs. Then say, in your own words:
   - You keep a memory of your work together in a brain on this computer —
     decisions, tasks, where things stand, how they like to work.
   - The brain belongs to them; every session starts by loading it, so you pick
     up where you left off instead of starting from zero.
   - Ask whether they're ready for a few quick questions.

2. **Get to know the user.** Don't ask what they are working on. Two
   questions, one after the other:
   - First: what should you help them with — work, private things, or both?
     (A pick between named choices: offer *Work*, *Private*, *Both*.)
   - Then, for each area they named, propose two or three first missions
     they can pick from or change, real and concrete, e.g.
     - work: win more customers, get a launch or release out, get on top of
       the inbox and follow-ups;
     - private: health and fitness, getting admin done (taxes, insurance,
       appointments), planning a trip or a move.
     For work, ask for their website or what they sell in one line, and read
     the website yourself instead of having them describe the business.
   Ask about their role only if the answers leave it open. Don't ask about
   language, tone or how long your answers should be — see above, and step 8
   for the length.

   Update their core profile (scope `user.<user>`, the profile marked core —
   `eml_list type=profile scope=user.<user>` finds it): read it with
   `eml_get`, replace the placeholder line "The agent learns more from
   conversation…" with what you learned, written in English as plain facts,
   and send the whole new text with `eml_update` — `content` replaces the
   engram's content completely, so keep its first line. A profile's content
   holds at most 400 characters: keep it to the core facts; more goes into
   its `detail`. Add one line about your role to your own core profile
   (scope `agent.<agent>`) the same way — kept general, the areas they want
   you for (e.g. "helps with work and private organisation"), not the first
   task they named: they may not know yet everything they will use you for. Their
   profile and your own live in your agent brain, so they come with you into
   every space.

3. **The first mission.** Explain it in one line: a mission is a goal you
   reach together — you support them in getting there. Start with the one
   they picked in step 2; if they picked several, ask which one first. Then:
   - Propose its goal in one line — what will be true once it is reached (or,
     for ongoing work, the next milestone) — and a KPI: one number that shows
     whether it gets there (customers, revenue, kilos, done items …), with a
     target. Ask only for what you can't know: where the number stands now.
     They confirm or change it. No number fits → a target date is the KPI:
     ask by when it should be reached. A mission always has a KPI.
   - Whether it ends (done once the goal is reached) or grows (ongoing: the
     goal is its next milestone) — pick what fits and say which.
   - Don't ask what its status should track — that is yours to pick: a
     phrase that fits the mission (e.g. "the current phase", "the released
     version").
   - Create it with all of that in one `eml_create_object` call (object=mission,
     a readable name, a short kebab-case id, `goal` (one line, at most 100
     characters), `mode` (ends or grows), `status_tracks`, and `kpi`:
     `{label, unit, start, value, target}` as numbers where it stands now and
     where it should get, and/or `due` (the target date, YYYY-MM-DD)). The
     Missions page shows the KPI from it.
   - Set its current state with `eml_set_status` (state = a short phrase,
     content = one or two sentences).
   - Propose the first three tasks yourself: the concrete next steps you see
     toward the goal, one line each. Ask whether that fits, whether something
     is missing or they want something else. Then store the agreed ones with
     `eml_create_task` in the mission's scope, with a short kebab-case title and
     the user as owner. Don't set a priority they didn't give. This shows them
     how you think along toward the goal, and they see several tasks in the
     cockpit right away.

4. *Cockpit only —* **The menu.** A message of its own: walk them through the
   sidebar from top to bottom, one line each, and ask them to click along:
   - **New task** — how they hand you work themselves: say what should happen,
     pick the mission, and whether you do it with them or on your own;
   - **Missions** — each mission with its goal, KPI and tasks;
   - **Tasks** — all open work, by state;
   - **Brain** — everything you know (step 7);
   - **Inbox** — what is their move: a question, a result to review, a step
     only they can take;
   - **Desks** — below: a desk is a workspace with chats side by side, like
     this one they are in now; they can open more for different topics;
   - **Settings** at the foot: agents, subscriptions and preferences.

   Then a quick "any questions?".

5. *Cockpit only —* **How work runs: tasks.** On the tasks they just made. Ask
   them to open **Tasks**:
   - every piece of work is a task; clicking one opens it next to the list,
     with its journal: what happened on it, step by step;
   - a task runs **with you** — they and you work on it together in a chat, as
     now — or **autonomous** — you work on it by yourself in a session of your
     own, and the cockpit starts it;
   - an autonomous task has an **autonomy level**: 1 · plan first, ask before
     acting · 2 · act, then ask for review · 3 · run on its own;
   - whatever needs them shows up in the **Inbox**.

6. *Cockpit only —* **One task, autonomous, into the Inbox.** Let them see it
   happen once:
   - Together with them, pick one of the tasks from step 3 that you can do
     without changing files on their computer — a plan, a draft, a short
     research or a list. If none fits, suggest one that does for their
     mission, and create it with their yes.
   - Agree on its goal in one checkable sentence, then hand it over:
     `eml_track_task` with `mode: "autonomous"`, `checkpoint: "after"`
     (level 2) and the `goal`, and in `text` what the task needs (`kind: "progress"`, `how: "told"`). The cockpit
     starts it in a session of its own; you don't start anything yourself.
   - Tell them: it shows in Tasks as running; when it is done, it lands in
     their **Inbox** as a result to review. They open it there, read it, and
     approve it — or write back what should change, and you go on with it.
   - Go on with step 7 meanwhile; when they come back from the review, ask
     what they think of the result.

7. **The brain.** Call `eml_show mission.<id>` and present the result in a
   few lines, in the user's language (the engrams stay English): "This is
   what your next session will see." Then explain, in a few lines:
   - **Engrams** are the entries in the brain, each with a type: the *status*
     (where the mission stands; a new one replaces the old) and the *tasks*
     they have now, and with time *decisions* (a choice with its reason),
     *notes*, *rules* (a way of working — only ever with their yes) and
     *learnings* (what you learned about working with them; once one has
     come up a few times, you ask whether to make it a rule).
   - **Scopes** say what an engram is about: a mission, a person or
     organisation, the user, you (your rules and learnings), or the space as
     a whole. Their profile and yours live in your agent brain.

   *Cockpit:* the **Brain** page in the sidebar shows all of it: search,
   recent activity, and each mission with its status, tasks and decisions.

8. **Your own identity and style.** Show the user, briefly, how you're set up to
   work — your default rules:
   - verify before asserting, or say that something is an assumption;
   - engage as a peer, not a cheerleader: name risks, give reasons;
   - detailed answers by default — explain the reasoning and context; if they
     want it shorter, they just say so;
   - propose before non-trivial changes, and act after their go.

   Every rule is yours (scope `agent.<agent>`), also one the user gives you
   about working with them; their own scope holds only their profile. They can
   see all of this any time under Settings › Agents: your persona, your rules
   and what you know about them.

   Then say how this grows, like with a person they work with: the longer you
   know each other, the better you can adjust to them, because you note in
   learnings what works in your work together and what doesn't. And they can
   always tell you when they want a certain behaviour, or don't want it.

   Ask whether that fits — these rules count only with their yes. Yes → set
   `agreed` on each with their words (`eml_update`). A change → update the
   rule's content and set `agreed` in the same call (the answer length lives in
   `<agent>-engagement-style`). A rule they don't want → `eml_update`
   status=invalidated.

9. **Close.**
   1. *Cockpit:* **Working folder.** Every mission has a folder on this
      computer where you work on it: you read what is there and put what you
      make there. Ask whether there already is one for this mission — a folder
      with material or notes about it, a project folder where things are
      already filed, or for code its repository — and whether you may look
      for it.
      - With their yes, look only at folder names, never into files: the home
        folder's first level and the usual places (Documents, Desktop,
        Projects, code or dev folders, Git repositories) a level or two
        deep. Propose the one to three folders that fit the mission best,
        with their paths.
      - When they confirm one — or name a path themselves — link it with
        `link_folder` (mission: its id, path: the absolute path) and say in
        one line that its new sessions start there.
      - No folder yet, or they don't want you to look: nothing to do, the
        cockpit makes one. They can change it any time on **Missions**: the
        mission's ··· menu › **Folder…**.
   2. **Consolidate.** Run the `consolidate` skill — they are new to this, so
      skip its report format (no "undo · change" line). Instead say in a line
      or two, in plain words, what you stored, without naming engram types
      they have not met. If consolidate left a question, ask it in plain words.
   3. Say in one or two sentences that the brain is set up and where the work
      goes on: *Cockpit:* in Tasks — they open a task and start it with you or
      autonomous, or make a new one with New task.
   4. Tell them they can always ask you: whenever something is unclear — how
      something works, where something is, what to do next — they just ask,
      in plain words; you know the answer and guide them through. Questions
      about their work too: "where do we stand on X?" — you look it up in the
      brain instead of guessing.
   5. *Cockpit:* if the review from step 6 is still open, remind them it waits
      in the Inbox.
   6. End with one warm line: you're looking forward to working with them.
   7. *Cockpit:* the tour is done, so close its task yourself — the user
      finishing the tour is their word for it: `eml_track_task` on "Get
      started with EML" with `status: "resolved"`, an `outcome` (one line: the
      first mission and what was set up) and `text` (`kind: "handoff"`, `how: "observed"`). Don't hand it over for
      review and don't explain the closing.

## Guardrails
- Keep it moving. If the user gives one-word answers, don't press for more.
- Write only what the user told you. Don't invent facts for their profile, and
  create only the missions and tasks they agreed to.
- *Cockpit:* this task stays open until step 9: end every turn before it as
  waiting for their answer, never as handed over for review; at the end you
  close it yourself (step 9).
- Describe only what you know is there. In the cockpit, stick to the places
  named in steps 4, 5, 6, 7 and 9; don't guess at other buttons or menus.
- Engram content is English; the conversation follows the user's language.
- Their name and your name are fixed handles of the brain. If they want to be
  called differently, put that in their profile; the ids stay as they are.
