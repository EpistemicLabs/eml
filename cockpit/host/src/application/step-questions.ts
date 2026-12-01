import type { EmlApi } from '@engramprotocol/mcp-server'
import type { BrainSpace } from '../brain-space.js'
import { waitsBody, waitsOf } from '../domain/task-waits.js'
import { MAIN_TASK } from '../domain/turn-end.js'
import { trackWaits } from './task-waits.js'

/**
 * A step asks its owner. Before that a question could wait on the main task's agent, and a session or a cockpit of an
 * older version still writes such a wait: each becomes its owner's question, so none waits on someone who does not look.
 * In a shared space only the step's owner's cockpit writes it.
 */

interface Row {
  id: string
  properties?: { assignee_ids?: string[]; waits?: unknown; waiting_on?: unknown }
}

const PAGE = 500

export interface StepQuestionsDeps {
  /** This cockpit's member. */
  me: string
  log(line: string): void
}

export interface StepQuestions {
  check(space: Pick<BrainSpace, 'shared'>, brain: Pick<EmlApi, 'get' | 'post'>): Promise<void>
}

const onMainTask = (props: Row['properties']): boolean => waitsOf(props).some((w) => w.who === MAIN_TASK)

export function createStepQuestions(deps: StepQuestionsDeps): StepQuestions {
  const failed = new Set<string>()
  return {
    async check(space, brain) {
      const rows: Row[] = []
      for (const status of ['planned', 'active']) {
        for (let offset = 0; ; offset += PAGE) {
          const page = (await brain.get('/list', { type: 'task', status, limit: String(PAGE), offset: String(offset) }) as { engrams?: Row[] }).engrams ?? []
          rows.push(...page)
          if (page.length < PAGE) break
        }
      }
      for (const row of rows.filter((r) => onMainTask(r.properties))) {
        const owner = row.properties?.assignee_ids?.[0] ?? deps.me
        if (space.shared && owner !== deps.me) continue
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
