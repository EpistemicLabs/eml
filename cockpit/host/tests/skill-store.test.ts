import { describe, it, expect, afterAll } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SkillStore } from '../src/infrastructure/plugins/skill-store.js'
import { emptySpaceSkills, setSkill } from '../src/domain/space-skills.js'

// plugins/skills.json (infrastructure/plugins/skill-store.ts): owner-only, read through the schema; a broken file
// throws and stays as it is, a missing one is the empty state.

const dir = mkdtempSync(join(tmpdir(), 'cockpit-skill-store-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the skill store', () => {
  it('reads a missing file as the empty state, and writes nothing for it', async () => {
    const file = join(dir, 'missing', 'skills.json')
    expect(await new SkillStore(file).read()).toEqual(emptySpaceSkills())
    expect(existsSync(file)).toBe(false)
  })

  it('writes owner-only and reads back what it wrote', async () => {
    const file = join(dir, 'round', 'skills.json')
    const store = new SkillStore(file)
    const written = await store.update((state) => setSkill(state, 'lib:review', 'space-a', false, ['space-a', 'space-b']))
    expect(written.skills).toEqual({ 'lib:review': { on: ['space-b'], newSpaces: true } })
    expect(await new SkillStore(file).read()).toEqual(written)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('refuses a file the schema does not take, and leaves it as it is', async () => {
    const file = join(dir, 'broken', 'skills.json')
    mkdirSync(join(dir, 'broken'))
    const text = JSON.stringify({ version: 1, skills: { 'lib:review': { on: 'space-a', newSpaces: true } } })
    writeFileSync(file, text)
    const store = new SkillStore(file)
    await expect(store.read()).rejects.toThrow()
    await expect(store.update((state) => state)).rejects.toThrow()
    expect(readFileSync(file, 'utf8')).toBe(text)
  })

  it('keeps what it does not know across a write: an id of an unknown kind, a field of a later cockpit', async () => {
    const file = join(dir, 'later', 'skills.json')
    mkdirSync(join(dir, 'later'))
    writeFileSync(file, JSON.stringify({ version: 1, skills: { 'future:x': { on: ['space-a'], newSpaces: false } }, done: [], adopted: { 'space-a': true } }))
    const store = new SkillStore(file)
    await store.update((state) => setSkill(state, 'lib:review', 'space-a', false, ['space-a']))
    const written = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    expect(written.adopted).toEqual({ 'space-a': true })
    expect(written.skills).toEqual({ 'future:x': { on: ['space-a'], newSpaces: false }, 'lib:review': { on: [], newSpaces: true } })
  })

  it('refuses a file that is no JSON', async () => {
    const file = join(dir, 'garbled.json')
    writeFileSync(file, '{ not json')
    await expect(new SkillStore(file).read()).rejects.toThrow()
  })

  it('writes one change after the other', async () => {
    const store = new SkillStore(join(dir, 'queue', 'skills.json'))
    await Promise.all([
      store.update((state) => setSkill(state, 'lib:one', 'space-a', false, ['space-a'])),
      store.update((state) => setSkill(state, 'lib:two', 'space-a', false, ['space-a'])),
    ])
    expect(Object.keys((await store.read()).skills).sort()).toEqual(['lib:one', 'lib:two'])
  })
})
