import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { EML, missionBlock, missionScopeChain, inheritedRules, renderBrainStateMarkdown } from '../src'
import {
  validDecision, validTask, validRule, validLog, writes,
} from './fixtures'

// Legacy rules (written before the short format) cannot be stored through the
// store any more; tests plant them with a raw UPDATE, as boot.test.ts does.
function makeLegacy(eml: EML, id: string, content: string): void {
  ;(eml as any).db.prepare('UPDATE engrams SET content = ? WHERE id = ?').run(content, id)
}

describe('missionBlock()', () => {
  let eml: EML

  const rule = (scope: string, title: string, applies: 'always' | 'situational', content = `${title} body`) =>
    writes(eml).store(validRule({
      scope, title, content,
      properties: { applies, ...(applies === 'situational' && { trigger: `${title} situation` }) },
    }))
  const task = (title: string, priority = 'normal', content = `${title} work`) =>
    writes(eml).store(validTask({ scope: 'mission.app', title, content, properties: { priority } }))

  beforeEach(() => {
    eml = new EML({ dbPath: ':memory:', namespace: 'assistant' })
    writes(eml).missions.create({ id: 'base', name: 'Base' })
    writes(eml).missions.create({ id: 'app', name: 'App', parent_mission: 'base' })
  })
  afterEach(() => eml.close())

  it('returns null for a project the brain does not know', () => {
    expect(missionBlock(eml, 'nope')).toBeNull()
  })

  it('renders an empty mission as header alone: its goal, KPI and mode', () => {
    expect(missionBlock(eml, 'app')!.markdown).toBe(
      '# Mission — mission.app (App)\nThe rules below are binding while you work in this mission.\n' +
      '- Goal: the test goal is reached\n- KPI: due 2027-06-30 · mode grows')
  })

  it('names the KPI as a number with its target, and the workspaces the mission works in', () => {
    writes(eml).missions.update('app', { kpi: { label: 'Active users', value: 270, target: 1000, unit: 'users', due: '2027-03-31' }, mode: 'ends' })
    writes(eml).workspaces.create({ id: 'app-repo', name: 'App repo', kind: 'repo', repo_url: 'https://github.com/example/app', missions: ['app'] })
    writes(eml).workspaces.create({ id: 'old', name: 'Old', kind: 'folder', missions: ['app'], status: 'archived' })
    const md = missionBlock(eml, 'app')!.markdown
    expect(md).toContain('- KPI: Active users 270 / 1000 users · due 2027-03-31 · mode ends')
    expect(md).toContain('- Workspaces: App repo (https://github.com/example/app)')
    expect(md).not.toContain('Old')
  })

  it('says a migrated mission without a goal or KPI waits for its owner', () => {
    const db = (eml as any).db
    db.prepare('UPDATE missions SET goal = NULL, kpi = NULL WHERE id = ?').run('app')
    const md = missionBlock(eml, 'app')!.markdown
    expect(md).toContain('- Goal: none yet — brain hygiene asks its owner')
    expect(md).toContain('- KPI: none yet — brain hygiene asks its owner · mode grows')
  })

  it('renders status, tasks, latest session, situational and always rules — in that order, no decisions', () => {
    writes(eml).store({ type: 'status', scope: 'mission.app', content: 'v1 shipped', properties: { state: 'live', next_step: 'v2' } })
    task('build-thing', 'high')
    writes(eml).store(validLog({ scope: 'mission.app', title: 'session-1', content: 'did things' }))
    rule('mission.app', 'when-deploying', 'situational')
    rule('mission.app', 'always-test', 'always')
    writes(eml).store(validDecision({ scope: 'mission.app', title: 'chose-x' }))

    const md = missionBlock(eml, 'app')!.markdown
    const order = ['## Status', '- [live] v1 shipped · next: v2', '## Open tasks (1)', '- [high·planned] build-thing — build-thing work',
      '## Latest session', '- session-1 ·', '## Rules (situational', '- **when-deploying** when: when-deploying situation ·',
      '## Rules (always)', '- **always-test** always-test body']
    let at = -1
    for (const part of order) {
      const next = md.indexOf(part)
      expect(next, part).toBeGreaterThan(at)
      at = next
    }
    expect(md).not.toContain('chose-x')
    expect(md).not.toContain('did things')
  })

  it('shows a task\'s intent after its preview; a title-only line shows neither', () => {
    task('plain-task')
    // long enough that dropping the preview outweighs the hint line it adds
    const intent = `users see X ${'w'.repeat(120)}`
    const t = writes(eml).store(validTask({ scope: 'mission.app', title: 'why-task', content: 'do it', properties: { intent } }))
    const md = missionBlock(eml, 'app')!.markdown
    expect(md).toContain('why-task — do it · intent: users see X w')
    expect(md).toContain(`… · ${t.id}`)
    expect(md).toMatch(/plain-task — plain-task work · [0-9a-f-]+$/m)
    // the last task (the one with the intent) is the first to go title-only
    let limit = md.length + 200
    let r = missionBlock(eml, 'app', { budget: limit })!
    while (r.budget!.tasks_title_only === 0 && r.budget!.tasks_left_out === 0) r = missionBlock(eml, 'app', { budget: --limit })!
    expect(r.budget!.tasks_title_only).toBeGreaterThan(0)
    expect(r.markdown).toContain(`- [normal·planned] why-task · ${t.id}`)
    expect(r.markdown).not.toContain('intent:')
  })

  it('carries the rules of parent projects, marked inherited', () => {
    rule('mission.base', 'base-always', 'always')
    rule('mission.base', 'base-when', 'situational')
    rule('mission.app', 'own-always', 'always')
    const md = missionBlock(eml, 'app')!.markdown
    expect(md).toContain('- **own-always** own-always body')
    expect(md).toContain('- **base-always** (inherited from mission.base) base-always body')
    expect(md).toContain('- **base-when** (inherited from mission.base) when: base-when situation')
    expect(md.indexOf('own-always')).toBeLessThan(md.indexOf('base-always'))
    // The parent's own block has no inherited marker.
    expect(missionBlock(eml, 'base')!.markdown).not.toContain('inherited')
  })

  it('lists the first 10 tasks by priority, the rest as a count', () => {
    for (let i = 0; i < 12; i++) task(`t${String(i).padStart(2, '0')}`, i === 11 ? 'urgent' : 'normal', 'x'.repeat(150))
    const r = missionBlock(eml, 'app')!
    expect(r.open_tasks).toBe(12)
    expect(r.markdown).toContain('## Open tasks (12)')
    // urgent first; then the most recently moved (ms timestamps since v0.20 — t10 is the newest normal one)
    expect(r.markdown.indexOf('t11')).toBeLessThan(r.markdown.indexOf('t10'))
    expect(r.markdown).toContain(`— ${'x'.repeat(100)}…`)
    expect(r.markdown).toContain('- 2 more open tasks — eml_list type=task scope=mission.app')
  })

  it('shows legacy rules by title only and counts them in the hints', () => {
    const r = rule('mission.app', 'old-rule', 'always')
    makeLegacy(eml, r.id, 'x'.repeat(400))
    const block = missionBlock(eml, 'app')!
    expect(block.legacy).toBe(1)
    expect(block.markdown).toContain(`- old-rule · ${r.id}`)
    expect(block.markdown).not.toContain('x'.repeat(400))
    expect(block.markdown).toContain('1 rules are in the old long format')
  })

  it('counts the engrams due for review', () => {
    writes(eml).store(validDecision({ scope: 'mission.app', title: 'stale', properties: { review_due_at: '2020-01-01T00:00:00.000Z' } }))
    const r = missionBlock(eml, 'app')!
    expect(r.pending_reviews).toBe(1)
    expect(r.markdown).toContain('- 1 engrams in this mission are due for review.')
  })

  describe('size budget', () => {
    beforeEach(() => {
      writes(eml).store({ type: 'status', scope: 'mission.app', content: 'state of things', properties: { state: 'ok' } })
      for (let i = 0; i < 10; i++) task(`task-${i}`, 'normal', 'y'.repeat(200))
      writes(eml).store(validLog({ scope: 'mission.app', title: 'session-log', content: 'log' }))
      for (let i = 0; i < 3; i++) rule('mission.app', `sit-${i}`, 'situational')
      for (let i = 0; i < 3; i++) rule('mission.app', `alw-${i}`, 'always', `${'z'.repeat(150 + i)}`)
    })

    it('reports an untouched block within budget', () => {
      const r = missionBlock(eml, 'app', { budget: 100_000 })!
      expect(r.budget).toMatchObject({ fits: true, tasks_title_only: 0, tasks_left_out: 0, log_left_out: false, situational_title_only: 0, always_title_only: 0, rules_left_out: 0 })
      expect(r.markdown).not.toContain('## Hints')
    })

    it('gives way in order: task previews, tasks, log, triggers, always-rules — never mid-text', () => {
      const full = missionBlock(eml, 'app')!.markdown.length
      let last = { tasks_title_only: 0, tasks_left_out: 0, log: 0, situational: 0, always: 0 }
      let sawAlways = false
      let sawLeftOut = false
      for (let limit = full; limit > 300; limit -= 40) {
        const r = missionBlock(eml, 'app', { budget: limit })!
        const b = r.budget!
        // Header, status and hints are the floor; below it the block reports fits=false.
        if (!b.fits) break
        expect(r.markdown.length).toBeLessThanOrEqual(limit)
        // Nothing is cut: every rule body is whole or absent.
        for (let i = 0; i < 3; i++) {
          const body = 'z'.repeat(150 + i)
          if (r.markdown.includes(`alw-${i}** `)) expect(r.markdown).toContain(body)
        }
        expect(r.markdown).not.toMatch(/y{101}/)
        const now = { tasks_title_only: b.tasks_title_only, tasks_left_out: b.tasks_left_out, log: b.log_left_out ? 1 : 0, situational: b.situational_title_only, always: b.always_title_only }
        // A later stage only starts once the earlier ones are exhausted.
        if (now.tasks_left_out > 0) expect(now.tasks_title_only + now.tasks_left_out).toBe(10)
        if (now.log > 0) expect(now.tasks_left_out).toBe(10)
        if (now.situational > 0) expect(now.log).toBe(1)
        if (now.always > 0) expect(now.situational + b.rules_left_out).toBeGreaterThanOrEqual(3)
        expect(now.tasks_left_out).toBeGreaterThanOrEqual(last.tasks_left_out)
        sawAlways ||= now.always > 0
        sawLeftOut ||= b.rules_left_out > 0
        last = now
      }
      expect(sawAlways && sawLeftOut).toBe(true)
    })

    it('says in the hints that entries gave way', () => {
      const r = missionBlock(eml, 'app', { budget: 2000 })!
      expect(r.markdown).toMatch(/- \d+ entries shortened or left out to fit the block's size budget — eml_show mission\.app/)
    })
  })
})

describe('mission parents', () => {
  let eml: EML
  beforeEach(() => {
    eml = new EML({ dbPath: ':memory:', namespace: 'assistant' })
    writes(eml).missions.create({ id: 'root', name: 'Root' })
    writes(eml).missions.create({ id: 'mid', name: 'Mid', parent_mission: 'root' })
    writes(eml).missions.create({ id: 'leaf', name: 'Leaf', parent_mission: 'mid' })
  })
  afterEach(() => eml.close())

  it('walks the chain nearest first', () => {
    expect(missionScopeChain(eml, 'leaf')).toEqual(['mission.leaf', 'mission.mid', 'mission.root'])
    expect(missionScopeChain(eml, 'nope')).toEqual([])
  })

  it('gives eml_show the parents\' rules, marked inherited', () => {
    writes(eml).store(validRule({ scope: 'mission.root', title: 'root-rule', content: 'root body' }))
    writes(eml).store(validRule({ scope: 'mission.leaf', title: 'leaf-rule', content: 'leaf body' }))
    expect(inheritedRules(eml, 'mission.leaf').map(r => r.title)).toEqual(['root-rule'])
    expect(inheritedRules(eml, 'global')).toEqual([])
    const state = eml.engrams.buildBrainState('mission.leaf')
    state.rules = [...(state.rules ?? []), ...inheritedRules(eml, 'mission.leaf')]
    const md = renderBrainStateMarkdown(state)
    expect(md).toContain('- **leaf-rule** — leaf body')
    expect(md).toContain('- **root-rule** (inherited from mission.root) — root body')
  })
})
