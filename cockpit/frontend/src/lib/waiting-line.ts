// Where something stands in the cockpit's one waiting line, in words (host domain/waiting-line.ts).

export type RoomReason = 'cap' | 'memory' | null;

export type LineRoom = { reason: RoomReason; running: number; cap: number };

export type LinePlace = LineRoom & { position: number };

export type LineRow = { key: string; name: string | null; kind: 'start' | 'run' | 'schedule' | 'channel' | 'message' | 'answer' | 'resume' };

/** The note the host gives a run that waits in the line (host domain/job.ts NO_ROOM). */
export const NO_ROOM_NOTE = 'no room: too little free memory, or the running cap with every session busy';

/** The note of a run that waits for the task's working session (host domain/job.ts WAITS_FOR_SESSION). */
export const WAITS_FOR_SESSION_NOTE = 'waits until the current session of the task is done';

/** How the note of a run that was left out begins (host domain/job.ts LEFT_OUT). */
export const LEFT_OUT_NOTE = 'left out';

const ordinal = (n: number): string => {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${suffix}`;
};

/** Why nothing starts right now; null when a place is free. */
export function roomText({ reason, running, cap }: LineRoom): string | null {
  if (reason === 'memory') return 'too little free memory';
  if (reason !== 'cap') return null;
  // Nothing can be stopped for it, though fewer run than may: what is starting counts too.
  if (running < cap) return 'every place is taken';
  return running > cap ? `${running} sessions are running, the limit is ${cap}` : `${running} of ${cap} sessions are running`;
}

/** "Waits for a free place, 2nd in line: 5 of 5 sessions are running". */
export function placeText(place: LinePlace): string {
  const where = place.position === 1 ? 'next in line' : `${ordinal(place.position)} in line`;
  const why = roomText(place);
  return `Waits for a free place, ${where}${why ? `: ${why}` : ''}`;
}

/** The same in a few words, for a row. */
export const placeShort = (place: LinePlace): string =>
  `waits for a free place, ${place.position === 1 ? 'next' : ordinal(place.position)} in line`;

const KIND: Record<LineRow['kind'], string> = {
  start: 'new session', run: 'run by hand', schedule: 'scheduled run', channel: 'message from a channel',
  message: 'message for a stopped session', answer: 'answer in a thread', resume: 'session to continue',
};

/** One row of the line in Settings: what it is, after its name when it has one. */
export const rowText = (row: LineRow): string => (row.name ? `${row.name} · ${KIND[row.kind]}` : KIND[row.kind]);
