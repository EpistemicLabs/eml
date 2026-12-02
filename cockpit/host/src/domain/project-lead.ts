/**
 * The project lead (decision tasks-view-by-project-with-daily-project-lead):
 * one session per project and day. Nothing starts a new one any more (work is
 * a task the runner starts); a lead recorded on a session before still works on
 * no task and is asked to leave the project's status before it stops.
 */

export interface ProjectLead {
  /** The cockpit project it leads (registry id, bp-<brain id>). */
  projectId: string
  /** The day it leads, in the user's time zone (YYYY-MM-DD). */
  day: string
}

/** What the cockpit asks a lead before it stops it for being idle. */
export const LEAD_HANDOFF = 'The cockpit is about to stop this session because nobody has used it for a while. Before it does, write the project\'s status now (eml_set_status for this project): what moved today, what waits on whom, what tomorrow\'s lead should start with. Nothing else; the session stops after this reply.'
