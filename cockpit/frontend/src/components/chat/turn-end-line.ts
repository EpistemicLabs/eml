// The line the chat shows where an agent ended its turn: the cockpit's end_turn call as one sentence, by the same first-match order the host derives the task's state from
// (host domain/turn-end.ts). No DOM in this module, so it is unit-tested as it is.
import { agentName, when } from '@/lib/task-board';
import { parseInZone, userTimeZone } from '@/lib/time-zone';

/** Whose move it is, as an end_turn call asks it: for the owner, a step they do (do) or a result to look at (review). */
export interface TurnAsk { who: string; what: string; kind: 'do' | 'review' | null; due: string | null }

/** A question of an end_turn call: its words, and the answers the agent offers for it (none: Yes and No). */
export interface AskedQuestion { text: string; options: string[] }

/** An end_turn call's input, as far as the line reads it. */
export interface EndTurnCall {
  kind: 'end_turn';
  result: string;
  /** Whose move it is (ask); null when the call names none. */
  ask: TurnAsk | null;
  /** When the agent looks again (check): a time, "none" (the wake-up removed), or null when the call leaves it as it is. */
  check: { when: string; why: string } | 'none' | null;
  questions: AskedQuestion[];
  failed: string | null;
  /** The instant the host saved the check for, from the tool's answer (host domain/turn-end.ts savedAs); null when it names none. */
  savedAt: string | null;
}

export type TurnEndCall = EndTurnCall;

/** Who the line is read by and written about. A handle the page does not know yet is left out. */
export interface TurnEndContext {
  /** The user's handle (the board's viewer). */
  owner?: string | null;
  /** The handle of the agent the session runs as (its space's agent). */
  agent?: string | null;
  now: number;
  /** The user's time zone; the setting (lib/time-zone.ts) when left out. */
  zone?: string;
}

export interface TurnEndLine {
  /** The state in a word or two: "Review", "Waiting on Kim". */
  label: string;
  detail: string | null;
}

const said = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** A question as the tool takes it: its text, or { text, options }; null when it has no words. */
function askedOf(value: unknown): AskedQuestion | null {
  const fields = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  const text = said(fields ? fields.text : value);
  if (!text) return null;
  const options = Array.isArray(fields?.options) ? fields.options.map(said).filter(Boolean) : [];
  return { text, options };
}

/** The host's answer names the zone a when was read in and the instant it saved: "… look again at 2026-11-26T20:15 (Asia/Bangkok, 2026-11-26T13:15Z)". */
const SAVED_AT = /look again at \S+ \([^,()]+, (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z)\)/;

/** A tool call that ends a turn, read tolerantly; null for any other tool and for a call the host refused. */
export function turnEndOfTool(tool: { name: string; input: Record<string, unknown>; status?: string; output?: string }): TurnEndCall | null {
  // A refused call recorded nothing: it stays an ordinary failed tool row.
  if (tool.status === 'failed') return null;
  if (!/(^|__)end_turn$/.test(tool.name)) return null;
  const { questions } = tool.input;
  const asked = tool.input.ask && typeof tool.input.ask === 'object' ? (tool.input.ask as Record<string, unknown>) : null;
  const askWho = said(asked?.who);
  const kind = said(asked?.kind).toLowerCase();
  const check = tool.input.check;
  const checkFields = check && typeof check === 'object' ? (check as Record<string, unknown>) : null;
  return {
    kind: 'end_turn',
    result: said(tool.input.result),
    ask: asked && askWho ? { who: askWho, what: said(asked.what), kind: kind === 'do' || kind === 'review' ? kind : null, due: said(asked.due) || null } : null,
    check: said(check).toLowerCase() === 'none' ? 'none' : checkFields && said(checkFields.when) ? { when: said(checkFields.when), why: said(checkFields.why) } : null,
    questions: Array.isArray(questions) ? questions.flatMap((question) => askedOf(question) ?? []) : [],
    failed: said(tool.input.failed) || null,
    savedAt: SAVED_AT.exec(tool.output ?? '')?.[1] ?? null,
  };
}

/**
 * When the check is, as the line says it: the instant the host saved, else the call's when read in the user's
 * zone the way the host reads it; shown in that zone, so the chat and the task panel name the same time.
 */
function checkTime(written: string | null, call: EndTurnCall, now: number, zone: string): string | null {
  if (!written) return null;
  const at = call.savedAt ? Date.parse(call.savedAt) : parseInZone(written, zone);
  return at !== null && Number.isFinite(at) ? when(new Date(at).toISOString(), now, zone) || written : written;
}

const handle = (value: string | null | undefined): string => (value ?? '').trim().replace(/^@/, '').toLowerCase();
/** What an agent may call itself, and the user, instead of a handle: the host's lists (domain/turn-end.ts whoOf). */
const SELF = new Set(['me', 'self', 'agent', 'myself']);
const OWNER = new Set(['user', 'owner']);
const OUTSIDE = /^outside:\s*/i;

/** Whom a who names, read as the host reads it (domain/turn-end.ts whoOf); unknown when the page lacks the handle. */
function whoKind(written: string, ctx: TurnEndContext): 'outside' | 'owner' | 'self' | 'other' {
  if (OUTSIDE.test(written)) return 'outside';
  const who = handle(written);
  if (OWNER.has(who) || (!!handle(ctx.owner) && who === handle(ctx.owner))) return 'owner';
  if (SELF.has(who) || (!!handle(ctx.agent) && who === handle(ctx.agent))) return 'self';
  return 'other';
}

/** The ask and the check a call stands for (host askAndCheckOf). */
function askAndCheck(call: EndTurnCall): { ask: TurnAsk | null; when: string | null } {
  return { ask: call.ask, when: call.check && call.check !== 'none' ? call.check.when : null };
}

/**
 * What the line says. The first match wins: failed, questions, the ask, the agent's own check, done. The ask and the
 * check are separate: the owner's move ("Your move" for a step they do,
 * "Review" for a result) or a wait on someone else, with "checks <time>" after it when the agent also looks again.
 * A who is read as the host reads it (whoOf): someone outside by the prefix, then the owner (their handle, or user /
 * owner), then the agent itself (its handle, or me / self / agent / myself), then anyone else. Without the owner's
 * handle a named who reads as "Waiting on <Name>", which holds for the owner too; without the agent's handle only the
 * words for itself count as the agent.
 */
export function turnEndLine(call: TurnEndCall, ctx: TurnEndContext): TurnEndLine {
  if (call.failed) return { label: 'Failed', detail: call.failed };
  if (call.questions.length > 0) return { label: 'Inbox', detail: `${call.questions.length} question${call.questions.length === 1 ? '' : 's'}` };
  const result = call.result || null;
  const { ask, when } = askAndCheck(call);
  const at = checkTime(when, call, ctx.now, ctx.zone ?? userTimeZone());
  const checks = at ? `checks ${at}` : '';
  const joined = (...parts: Array<string | null>) => parts.filter(Boolean).join(' · ') || null;
  if (ask) {
    const kind = whoKind(ask.who, ctx);
    if (kind === 'owner' && ask.kind === 'do') return { label: 'Your move', detail: joined(ask.what || result, checks) };
    if (kind === 'owner') return { label: 'Review', detail: joined(result ?? (ask.what || null), checks) };
    if (kind !== 'self') {
      const name = kind === 'outside' ? ask.who.replace(OUTSIDE, '').trim() || 'someone outside' : agentName(handle(ask.who));
      return { label: `Waiting on ${name}`, detail: joined(ask.what, checks) };
    }
  }
  return at ? { label: 'Check scheduled', detail: at } : { label: 'Done', detail: result };
}
