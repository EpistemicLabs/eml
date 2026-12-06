# UX principles

How a design works for the person using it. Each rule has a **Check** question to answer for the
design under review. Ids are stable: refer to them in reviews and pull requests.

## Purpose and focus

**UX1 · Every screen has one job.** Know who comes to it, what they come to do and what they must
notice first, and design for that job before anything else.
*Check:* can you say the screen's job in one line, and does the design serve it first?
— Apple: Purpose ("Keep focused") · Guideline

**UX2 · Include just what's necessary.** Every element earns its place. What is rarely needed leaves
the main view; simplicity is not minimalism, so the important things stay close by.
*Check:* for each element, who needs it and how often? Is anything there "just in case"?
— Apple: Simplicity · Nielsen #8 aesthetic and minimalist design · Guideline

**UX3 · Disclose progressively.** Frequent things up front, the rest behind one clearly labelled
control, at most two levels deep. A folded group says how much it holds.
*Check:* is anything frequent hidden, or anything rare always visible? More than two levels?
*On a phone:* one view at a time. What sits beside the main view on a desktop becomes a one-line
summary that opens a sheet, or its own screen; a sheet closes by swiping down and by a visible control.
— NN/g progressive disclosure · Apple layout, sidebars · Expert

## Attention

**UX4 · Ask for attention only when action is needed.** An interruption, badge or highlight means
"this needs you". Information that needs no action is available, not pushed. The urgency of the
signal matches the urgency of the content.
*Check:* does every signal that pulls attention lead to something the person must do?
— Human-AI guidelines G3 (time services on context) and G14 · Apple notifications · Guideline

**UX5 · Make the system's status visible.** What is happening, what is done, what is waiting and on
whom: always visible, in the place the person looks. Response time: under 0.1 s needs no indicator;
over 1 s shows progress; over 10 s shows how far along and allows cancel.
*Check:* for each process and state, where does the design show it? What shows after 1 s?
— Nielsen #1 · Apple Familiarity ("Provide clear feedback") · NN/g response times · Research

**UX6 · Each item is in one clear state, and who acts next is plain.** A person, an agent, or a
time: one of them is named. Two states never apply at once.
*Check:* for every item, can you tell its state and who acts next without opening it?
— Human-AI guidelines G1–G2 · Shneiderman #3 informative feedback · Guideline

## Control and recovery

**UX7 · Stay out of the way.** Get people directly to their task or content. Don't lock them into
flows or modes; a guided flow can be skipped or left.
*Check:* how many steps from opening to doing the main task? Can every flow be left at any point?
— Apple Agency · Nielsen #3 user control and freedom · Guideline

**UX8 · Make mistakes cheap.** Prefer undo to confirmation; confirm only unexpected, irreversible
loss. Recovering never costs the person their time or their work.
*Check:* what happens after a wrong click? Is the input kept? Is there an undo?
— Apple Agency ("Help people recover from mistakes") · Shneiderman #6 · Nielsen #3 · Guideline

**UX9 · Prevent errors before reporting them.** Good defaults, choices instead of typing, no asking
for what the system already knows, destructive actions never the default.
*Check:* which errors could the design make impossible instead of reporting them?
— Nielsen #5 · Shneiderman #5 · Apple entering data · Expert

**UX10 · Errors say what happened and how to fix it.** In plain words, next to their source, without
blame, keeping the person's input. Never colour or a passing toast alone.
*Check:* read each error: does it name the next step? Where does it appear?
— Nielsen #9 · WCAG 3.3.1, 3.3.3 · Standard

## Words and mental models

**UX11 · Use the person's words.** Labels say what the user would say, not internal or technical
terms. Exactly the words needed, no more.
*Check:* read every label and state word alone: would the user use it? Can it be shorter?
— Nielsen #2 · Apple Simplicity ("Be concise") · Expert

**UX12 · One word per meaning, one meaning per word.** The same thing has the same name everywhere;
two things that need different actions never share a name.
*Check:* list the terms the design uses: any synonyms for one thing, or one word for two things?
— Nielsen #4 · WCAG 3.2.4 consistent identification · Standard

**UX13 · Build on what people know.** Use conventions from tools people already use, and apply one
behaviour per element throughout. Depart from a convention only with a reason.
*Check:* does any common job work differently than people would expect from similar tools?
*On a phone:* follow the phone's conventions, not the desktop's. A screen you drilled into goes back
with "‹" and the name of where you came from, at the top left; × closes only what floats on top
(a sheet, a dialog).
— Apple Familiarity · Nielsen #4 · Jakob's law · Expert

**UX14 · Recognition over recall.** Options, context and recent items are visible; nobody has to carry
a name, number or state in their head from one screen to the next.
*Check:* does any step need something remembered from an earlier screen?
— Nielsen #6 · Shneiderman #8 reduce short-term memory load · Research

**UX15 · Fewer choices where people decide.** At a decision point, show few options and recommend the
usual one. (This is about decisions, not about scanning a list.)
*Check:* how many equal options at each decision? Is the usual one marked?
— Hick's law · Expert

## Flexibility

**UX16 · Preserve the person's context.** Content and controls stay in consistent, predictable
places. Coming back restores where they were (selection, scroll, open panel). Nothing moves away from
what someone is reading.
*Check:* leave and come back: is everything where it was? Does live content push text being read?
*On a phone:* the keyboard covers about 40 % of the screen. With it up, the field, what it answers
and the send action stay visible. Going back to a list returns to the same scroll position.
— Apple Flexibility ("Preserve a person's context") · Apple launching · Guideline

**UX17 · Serve beginners and experts.** Frequent actions have shortcuts; the shortcuts never replace a
visible way to do the same.
*Check:* what does a daily user do most, and how many steps does it take them?
*On a phone:* there is no hover and no keyboard shortcut. Nothing is reachable only by hovering, and a
gesture (swipe, long press) is a shortcut that always has a visible control as well.
— Nielsen #7 · Shneiderman #2 · Expert

## Responsibility and working with agents

**UX18 · Be transparent about what the product does and why.** Especially for work done by an agent:
what it will do, what it did, and what supports the result are shown apart. A result never leaves
doubt whether it is proposed or done.
*Check:* for a finished piece of work, is the evidence next to the claim?
— Apple Responsibility · Human-AI guidelines G1, G2, G11 · Guideline

**UX19 · People stay in charge of agents.** Stopping or correcting an agent is one action in a fixed
place, and keeps work already done. Risky actions (sending, spending, overwriting) ask first;
harmless repeats don't.
*Check:* on running work, where is stop and correct? Which actions ask, and which should?
— Human-AI guidelines G8, G9, G10 · Guideline

**UX20 · Agents are visibly agents.** An agent is never mistakable for a person, and every result
links back to where it was made.
*Check:* compare how people and agents appear. Can you get from a result to its source in one step?
— Human-AI guidelines G1, G11 · Guideline
