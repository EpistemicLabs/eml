# Design principles

General rules every new design for EML is checked against: a screen, a flow, a component, or a
mockup. They are deliberately general. Decisions about one particular screen are recorded as design
decisions, not here.

| Document | Question it answers |
|---|---|
| [ux.md](ux.md) | Does it work for the person? Purpose, attention, feedback, control, words, trust. |
| [ui.md](ui.md) | Does it look and read right? Hierarchy, layout, colour, type, consistency, accessibility. |

## The frame: Apple's design principles

Both documents build on the eight principles Apple put at the top of its Human Interface Guidelines
(reintroduced 8 June 2026). They are the questions behind every rule:

| Principle | In one line | Rules |
|---|---|---|
| **Purpose** — make something meaningful | Know what the screen is for and make that great. | UX1–UX3 |
| **Agency** — let people do things their own way | Stay out of the way, let people explore, make mistakes cheap to undo. | UX7–UX10 |
| **Responsibility** — act in people's best interest | Be open about what the product (and its agents) do and why. | UX18–UX20 |
| **Familiarity** — build on what people know | Known concepts, consistent behaviour, clear feedback. | UX5, UX11–UX13, UI8 |
| **Flexibility** — adapt to diverse contexts and needs | Design for everyone and every input; keep things where people left them. | UX16, UX17, UI7, UI20 |
| **Simplicity** — be clear and direct | Include just what's necessary, say it in few words, show a clear hierarchy. | UX2, UI1–UI3, UI14 |
| **Craft** — care about every detail | Precise wording, deliberate visuals, try it in real use. | UI9, UI15, UI17 |
| **Delight** — make it human | The right feeling for the product; never decoration that gets in the way. | UI18 |

For EML the feeling to aim for is **calm and in control**: a person oversees many agents and must
see at a glance what needs them, without being pulled at by everything else.

## How to check a design

1. Write one line: who uses this screen, what they come to do, what they must notice first.
2. Go through every rule in `ux.md`, then `ui.md`. Each rule has a **Check** question; answer it
   for the design. A rule that does not apply is skipped, not stretched.
3. Look at the real thing, not only the code: the empty state, one case with long data (long titles,
   a three-digit count), the phone width (390 px) against every *On a phone* line, and keyboard-only
   use.
4. Name each failed rule by its id (e.g. "UX6", "UI10") with the fix.

**One set for every width.** The rules hold on a desktop and on a phone alike: a phone must let
people do the same things, by other means. Where a phone (narrower than 768 px, touch instead of a
mouse, no hover, a keyboard that covers part of the screen) changes how a rule is met, the rule has
an *On a phone* line under its Check. There is no separate phone set. A new phone point goes into
the rule it refines as an *On a phone* line, or becomes a new rule if no rule fits; a choice for one
screen stays a design decision.

**Precedence.** The accessibility floors (UI20) beat everything. Then these principles. Then the
patterns the neighbouring screens already use. Then general platform guidance.

**Deviations.** A design may break a rule for a good reason. Name the rule and the reason in the pull
request and get a code owner's OK (`.github/CODEOWNERS`). Don't settle a conflict between two rules
on your own: ask.

**Changing what exists.** A redesign changes how something looks and works, not what it can do.
Every element, button or function that a change removes is named in the pull request with the reason,
and removed only with a code owner's OK.

## Where the rules come from

Each rule names its sources and how strong the evidence is:

| Grade | Meaning |
|---|---|
| **Standard** | WCAG 2.2 level A or AA success criterion: pass or fail. |
| **Research** | Replicated empirical work (Gestalt grouping, response-time limits, eye-tracking, Fitts). |
| **Guideline** | Official platform guidance: Apple HIG, Material Design 3, Microsoft's Guidelines for Human-AI Interaction (Amershi et al., CHI 2019). |
| **Expert** | Expert heuristics without a single study behind each rule: Nielsen's 10 usability heuristics, Shneiderman's eight golden rules, Laws of UX. |

Sources: [Apple HIG design principles](https://developer.apple.com/design/human-interface-guidelines/design-principles) ·
[Nielsen's 10 usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) ·
[Shneiderman's eight golden rules](https://www.cs.umd.edu/~ben/goldenrules.html) ·
[WCAG 2.2](https://www.w3.org/TR/WCAG22/) · [Laws of UX](https://lawsofux.com/) ·
[Guidelines for Human-AI Interaction](https://www.microsoft.com/en-us/research/project/guidelines-for-human-ai-interaction/) ·
[Material Design 3](https://m3.material.io/).
Phone and desktop: [Apple HIG buttons, hit regions and platform considerations](https://developer.apple.com/design/human-interface-guidelines/buttons) ·
[Android window size classes](https://developer.android.com/develop/adaptive-apps/guides/use-window-size-classes) ·
[NN/g mobile UX](https://www.nngroup.com/articles/mobile-ux/) ·
[NN/g touch target size](https://www.nngroup.com/articles/touch-target-size/) ·
[W3C mobile accessibility mapping](https://www.w3.org/TR/mobile-accessibility-mapping/).

Review these documents about once a year, and whenever Apple or WCAG publishes a new version.
