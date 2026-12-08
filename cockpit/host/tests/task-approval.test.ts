import { describe, expect, it } from 'vitest'
import { approvalOf, checkpointWhileAutonomous } from '../src/domain/task-mode.js'

describe('how a session works on a task without its owner at hand (approvalOf)', () => {
  it('goes by the checkpoint while the task is autonomous, after when it names none', () => {
    for (const checkpoint of ['before', 'after', 'none'] as const) expect(approvalOf({ properties: { mode: 'autonomous', checkpoint } })).toBe(checkpoint)
    expect(approvalOf({ properties: { mode: 'autonomous' } })).toBe('after')
  })

  it('plans first and asks before acting while the task is with its owner, whatever its checkpoint', () => {
    for (const checkpoint of ['before', 'after', 'none', undefined]) expect(approvalOf({ properties: { mode: 'with_you', checkpoint } })).toBe('before')
    expect(approvalOf({})).toBe('before')
  })

  it('counts the checkpoint for a turn only while the task is autonomous', () => {
    expect(checkpointWhileAutonomous({ properties: { mode: 'autonomous', checkpoint: 'before' } })).toBe('before')
    expect(checkpointWhileAutonomous({ properties: { mode: 'with_you', checkpoint: 'before' } })).toBeUndefined()
  })
})
