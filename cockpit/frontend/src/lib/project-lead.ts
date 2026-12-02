// The cockpit's id of a brain project. Starting a project lead or the cycle planner from the page is gone
// (work is a task the runner starts); the host keeps reading leads recorded before.

/** The cockpit's id of a brain project (host project-registry.ts BRAIN_ID_PREFIX). */
export const projectIdOfBrain = (brainId: string) => `bp-${brainId}`;
