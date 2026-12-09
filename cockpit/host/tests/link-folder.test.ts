import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { linkMissionFolder } from '../src/http.js'
import { ProjectRegistry } from '../src/project-registry.js'
import { linkFolder } from '../src/application/session-tools.js'
import type { LinkFolderRequest } from '../src/domain/session-tools.js'

// The link_folder tool: a session links a mission's working folder the user confirmed, as the Folder… dialog does.
const dir = mkdtempSync(join(tmpdir(), 'cockpit-link-folder-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const spaceWith = (missions: string[]) => ({
  id: 'main', main: true, name: 'Main', agent: null, mcpToken: 't', files: {},
  runtime: { kind: 'login' }, login: { id: 'default', label: 'Default', configDirs: {} },
  registry: new ProjectRegistry(join(dir, `projects-${randomUUID()}.json`), join(dir, 'workspaces')),
  projects: { list: async () => missions.map((id) => ({ id, name: id.toUpperCase() })) },
})
// Trusting the folder per agent CLI is the Folder… dialog's own path (http.ts trustProject); no CLI here.
const deps = { providers: { all: () => [] } }

describe('linkMissionFolder', () => {
  it('links an existing folder to a mission of the space', async () => {
    const folder = join(dir, 'acme')
    mkdirSync(folder)
    const space = spaceWith(['acme'])
    expect(await linkMissionFolder(deps as never, space as never, 'acme', folder)).toBeNull()
    expect(space.registry.get('bp-acme')?.path).toBe(realpathSync(folder))
  })

  it('refuses an unknown mission, a missing or relative folder, the root and the home folder', async () => {
    const space = spaceWith(['acme'])
    expect(await linkMissionFolder(deps as never, space as never, 'nope', dir)).toMatch(/no mission "nope"/)
    expect(await linkMissionFolder(deps as never, space as never, 'acme', join(dir, 'missing'))).toMatch(/does not exist/)
    expect(await linkMissionFolder(deps as never, space as never, 'acme', 'acme')).toMatch(/absolute path/)
    expect(await linkMissionFolder(deps as never, space as never, 'acme', '/')).toMatch(/home folder/)
    expect(await linkMissionFolder(deps as never, space as never, 'acme', homedir())).toMatch(/home folder/)
    expect(space.registry.get('bp-acme')?.path ?? null).toBeNull()
  })
})

describe('the link_folder tool', () => {
  it('needs both fields, takes the mission with or without its scope prefix, and passes a refusal on', async () => {
    const asked: LinkFolderRequest[] = []
    const link = async (r: LinkFolderRequest) => { asked.push(r); return r.mission === 'gone' ? 'there is no mission "gone" in this space' : null }
    expect((await linkFolder({ link }, { mission: 'acme' })).isError).toBe(true)
    expect(asked).toEqual([])
    expect(await linkFolder({ link }, { mission: 'project.acme', path: '/work/acme' })).toEqual({ text: 'Linked: the mission\'s new sessions start in /work/acme.', isError: false })
    expect(asked).toEqual([{ mission: 'acme', path: '/work/acme' }])
    expect(await linkFolder({ link }, { mission: 'gone', path: '/work/x' })).toEqual({ text: 'Not done: there is no mission "gone" in this space.', isError: true })
  })
})
