import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace } from '../brain-space.js'
import { waitsBody, waitsOf } from '../domain/task-waits.js'
import { MAIN_TASK } from '../domain/turn-end.js'
import { listed } from './steps-done.js'
import { trackWaits } from './task-waits.js'

/**
 * A step asks its owner. A wait on its main task's agent, which a session or a cockpit of an older version writes, becomes
 * its owner's question, so none waits on someone who does not look. In a shared space only the step's owner's cockpit
 * writes it; one whose sharing is not known yet is left alone.
 */

interface Row {
  id: string
  properties?: { assignee_ids?: string[]; waits?: unknown; waiting_on?: unknown }
}

export interface StepQuestionsDeps {
  /** This cockpit's member. */
  me: string
  log(line: string): void
}

export interface StepQuestions {
  check(space: Pick<BrainSpace, 'shared' | 'main'>, brain: Pick<EmlApi, 'get' | 'post'>): Promise<void>
}

const onMainTask = (props: Row['properties']): boolean => waitsOf(props).some((w) => w.who === MAIN_TASK)

export function createStepQuestions(deps: StepQuestionsDeps): StepQuestions {
  const failed = new Set<string>()
  return {
    async check(space, brain) {
      let rows: Row[]
      try {
        rows = [...await listed(brain, 'planned'), ...await listed(brain, 'active')]
      } catch (err) {
        // Nothing else of the space's tick waits for this.
        if (!failed.has('list')) deps.log(`[steps] the questions of steps were not checked, tried again: ${(err as Error).message}`)
        failed.add('list')
        return
      }
      failed.delete('list')
      for (const row of rows.filter((r) => onMainTask(r.properties))) {
        const assignee = row.properties?.assignee_ids?.[0]
        const mine = space.shared === false || space.main
        if (!mine && assignee !== deps.me) continue
        const owner = assignee ?? deps.me
        try {
          await trackWaits(brain, row.id, (task) => (onMainTask(task.properties)
            ? waitsBody(waitsOf(task.properties).map((w) => (w.who === MAIN_TASK ? { ...w, who: owner, kind: 'question' as const } : w)))
            : null))
          failed.delete(row.id)
          deps.log(`[steps] the question of ${row.id.slice(0, 8)} on its main task goes to its owner`)
        } catch (err) {
          if (!failed.has(row.id)) deps.log(`[steps] the question of ${row.id.slice(0, 8)} could not go to its owner, tried again: ${(err as Error).message}`)
          failed.add(row.id)
        }
      }
    },
  }
}
