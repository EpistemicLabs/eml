# UI principles

How a design looks and reads. Each rule has a **Check** question to answer for the design under
review. Ids are stable: refer to them in reviews and pull requests.

## Hierarchy

**UI1 · The most important thing is the most prominent.** Content first, actions second, metadata
third. Key information sits at the top and the leading side.
*Check:* squint or blur the design: what stands out first, and is that the screen's job (UX1)?
— Apple layout · NN/g visual hierarchy, F-pattern eye-tracking · Research

**UI2 · One primary action per view, shown by style, not size.** Secondary actions are quieter;
tertiary ones are links or live in a menu.
*Check:* count the filled or accent-coloured buttons in one view. More than one?
*On a phone:* the primary action stays in view while the content scrolls (in a pinned bar or the
header), not at the end of a long page.
— Apple buttons, toolbars · Refactoring UI · Guideline

**UI3 · Few levels make a clear hierarchy.** At most three text sizes per view. Two or three text
colours and two weights do most of the work; de-emphasise with colour and weight, not only size.
*Check:* count the distinct sizes, text colours and weights in one view.
— NN/g visual hierarchy · Refactoring UI · Expert

## Layout and grouping

**UI4 · Group by proximity.** Space inside a group is clearly smaller than space between groups.
*Check:* are any gaps ambiguous, so that it's unclear what belongs together?
— Gestalt proximity (Laws of UX) · Research

**UI5 · Few boxes.** Use a container or border only when grouping needs it; separate surfaces by tone
before lines and shadows.
*Check:* any boxes inside boxes, or borders that add nothing?
— Laws of UX common region · Material 3 elevation · Refactoring UI · Guideline

**UI6 · Align to a grid.** Spacing and sizes come from one scale; elements that belong to one column
line up.
*Check:* are there values off the spacing scale, or edges that almost but don't quite line up?
— Refactoring UI · Guideline

**UI7 · The layout adapts; the functions don't.** At every width the same things can be done.
Prose stays readable (about 45–90 characters per line); lists don't stretch further than their
content needs.
*Check:* at phone width, is anything missing or scrolling sideways? Are lines on a wide screen too long?
*On a phone:* columns become screens with back navigation, not squeezed columns. Text fields use
at least 16 px text (smaller makes iOS zoom the page). Content and controls stay clear of the
notch and the home indicator (safe areas).
— Apple layout · WCAG 1.4.10 reflow · Standard

## Consistency

**UI8 · The same thing looks the same everywhere.** Once an element has an appearance and a
behaviour, it keeps it on every screen: the same item, state, icon and control in the same form
and place.
*Check:* does this element appear elsewhere? Does it look and behave the same there?
— Apple Familiarity ("Keep visuals and interactions consistent") · Nielsen #4 · Shneiderman #1 · Guideline

**UI9 · Build from the system.** Colours, sizes, spacing and radii come from the design tokens;
elements come from the existing components. A new component is a deliberate addition, not a one-off.
*Check:* any value that isn't a token? Any hand-made element where a component exists?
— Apple dark mode, color · Guideline

## Colour

**UI10 · Neutral base; colour only where it means something.** Each colour has one meaning, used
consistently; red is reserved for errors, failures and destructive actions. Status colours are a
small, documented set.
*Check:* map each colour to its meanings. Any colour with two meanings, or colour used as decoration?
— Apple color ("Avoid using the same color to mean different things") · Guideline

**UI11 · Colour is never the only signal.** A state has a word, icon or shape as well; an icon alone
is not enough where states could be confused.
*Check:* view it in greyscale: can every state still be told apart and named?
— WCAG 1.4.1 · Apple color · Standard

## Type and words

**UI12 · One typeface.** One family for the interface, plus a monospace for code only. No thin weights
at small sizes. Numbers that are compared use tabular figures.
*Check:* count the font families and weights in use. Are numbers in columns aligned?
— Apple typography ("Minimize the number of typefaces") · Guideline

**UI13 · Front-load the words.** Headings, labels and rows start with the informative word, so
reading only the first words of each line is enough.
*Check:* read just the first two words of every heading and row: do they carry the screen?
— NN/g scanning patterns (eye-tracking) · Research

**UI14 · Say each thing once, and leave out what says nothing.** A value appears once per item. No
empty slots, no zero parts ("0 of …" where nothing is there), no "Label:" where the value explains
itself ("12 waiting", not "Waiting: 12").
*Check:* any repeated value, empty placeholder, zero count or redundant label?
— Apple Simplicity · Nielsen #8 · Refactoring UI · Expert

**UI15 · Buttons are verbs; one style per kind of text.** A button says what happens ("Send",
"Hand over"). One capitalisation style per element type. Each kind of value (a time, a date, a
duration) has one format everywhere.
*Check:* read each button label alone. Are there two formats for the same kind of value?
*On a phone:* a button in a header or toolbar may be an icon alone when the icon is a common one
(back, close, more ⋯, send) and its accessible name is the verb. A state still needs its word (UI11).
— Apple writing · Guideline

## Calm

**UI16 · Few marks.** At most one marker (badge, dot, count) per item, the most important one, next
to what it describes.
*Check:* count the markers per row. Is each next to what it describes?
— NN/g indicators · Apple tab bars ("Reserve badges for critical information") · Expert

**UI17 · Every state is designed.** Empty, loading, error and long-data states are designed, not
left blank. An empty view says what would be here and what to do next.
*Check:* look at the design with no data, while loading, with an error, and with very long text.
— NN/g empty states · Apple writing, loading · Expert

**UI18 · Motion has a job.** Motion orients or confirms; it is never decoration, never the only signal
of a change, and never makes people wait. Reduced motion is respected.
*Check:* list each animation and its job. Turn motion off: is every change still visible?
— Apple motion, Delight ("Don't mistake delight for decoration") · WCAG 2.2.2, 2.3.3 · Guideline

## Data

**UI19 · The form fits the task.** Compare → table; browse varied items → cards; follow work through
stages → board; scan → list. Truncation keeps the part that tells items apart, and the full text is
reachable. A selected item stays marked while its detail is open.
*Check:* what does the person do with these items, and does the form support it?
— NN/g data tables, cards · Apple lists and tables · Expert

## Floors (they beat every other rule)

**UI20 · WCAG 2.2 AA.** Text contrast at least 4.5:1 (3:1 for large text); control borders, icons
and focus rings at least 3:1; focus always visible; everything works by keyboard and with a drag
alternative; targets at least 24×24 px; text survives 200 % zoom; status messages are announced.
*Check:* measure the contrast from the tokens, tab through the screen, and zoom to 200 %.
*On a phone:* touch targets are at least 44×44 px (`--target-touch`); 24 px is the floor for a
mouse, not a finger. The screen works in portrait and landscape.
— WCAG 1.4.3, 1.4.11, 2.4.7, 2.1.1, 2.5.7, 2.5.8, 1.4.4, 4.1.3, 1.3.4 · Standard;
44 px touch targets: Apple HIG, WCAG 2.5.5 (AAA) · Guideline
