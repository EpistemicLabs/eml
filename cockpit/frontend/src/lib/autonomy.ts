// A task's checkpoint as people read it: its autonomy level (decision task-checkpoint-named-autonomy-level). The brain
// field stays checkpoint (before · after · none); the higher the level, the more the agent does on its own. Its own
// module, so the New task window reads it without the task board.

type Checkpoint = 'before' | 'after' | 'none';

export const AUTONOMY_LEVELS: Readonly<Record<Checkpoint, { level: number; text: string }>> = {
  before: { level: 1, text: 'Plan first, ask before acting' },
  after: { level: 2, text: 'Act, then ask for review' },
  none: { level: 3, text: 'Run on its own' },
};

/** "Level 2 · Act, then ask for review"; an unknown value as it is. */
export const autonomyLabel = (checkpoint: string): string => {
  const known = AUTONOMY_LEVELS[checkpoint as Checkpoint];
  return known ? `Level ${known.level} · ${known.text}` : checkpoint;
};
