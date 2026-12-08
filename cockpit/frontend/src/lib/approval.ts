// A task's checkpoint as people read it: its Approval (decision task-checkpoint-named-approval). The brain field stays
// checkpoint (before · after · none). Its own module, so the New task window reads it without the task board.

export const APPROVAL_LABELS: Readonly<Record<'before' | 'after' | 'none', string>> = {
  before: 'Plan first, ask before acting',
  after: 'Act, then ask for review',
  none: 'Run on its own',
};

/** The Approval label of a checkpoint; an unknown value as it is. */
export const approvalLabel = (checkpoint: string): string => APPROVAL_LABELS[checkpoint as keyof typeof APPROVAL_LABELS] ?? checkpoint;
