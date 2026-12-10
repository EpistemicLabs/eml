import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

// The skills per space against the real agent CLIs, opt-in (EML_LIVE_CLI=1; never in CI): the CLIs the cockpit
// installed under ~/.eml-cockpit/<cli>/current, run read-only and without a sign-in, each in a throwaway home here.
// The library is linked into each CLI folder (skill-library.ts syncLinks) and skill B switched off in the space
// (domain/space-skills.ts) through the files and arguments the cockpit writes: each CLI must list A and not B as on.
// B's folder name differs from its SKILL.md name, so both go into the off lists.
const live = process.env.EML_LIVE_CLI === '1'
const home = mkdtempSync(join(tmpdir(), 'cockpit-space-skills-live-'))
process.env.EML_COCKPIT_HOME = home
afterAll(() => rmSync(home, { recursive: true, force: true }))

const installed = join(homedir(), '.eml-cockpit')
const SPACE = 'space-live'

/** Runs a CLI until a line of its JSON output passes `done`, then stops it; that line. */
function firstLine(bin: string, args: string[], env: Record<string, string>, cwd: string, done: (line: Record<string, unknown>) => boolean, input?: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    let buffer = ''
    let stderr = ''
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`no answer in time; stderr: ${stderr.slice(-2000)}`)) }, 60_000)
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString()
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const text = buffer.slice(0, end)
        buffer = buffer.slice(end + 1)
        let line: Record<string, unknown>
        try { line = JSON.parse(text) as Record<string, unknown> } catch { continue }
        if (!done(line)) continue
        clearTimeout(timer)
        child.kill('SIGKILL')
        resolve(line)
        return
      }
    })
    child.on('error', (err) => { clearTimeout(timer); reject(err) })
    if (input !== undefined) child.stdin.write(input)
  })
}

const { LIBRARY_DIR } = await import('../src/paths.js')
const { foundInLibrary, syncLinks } = await import('../src/infrastructure/plugins/skill-library.js')
const { emptySpaceSkills, offListFor, setSkill } = await import('../src/domain/space-skills.js')
const { writeSpaceFiles } = await import('../src/infrastructure/providers/claude/isolation.js')
const { codexSkillArgs } = await import('../src/infrastructure/providers/codex/plugin-servers.js')

describe.runIf(live)('the skills per space with the real agent CLIs', () => {
  const project = join(home, 'project')
  const baseEnv = { HOME: join(home, 'user'), PATH: process.env.PATH ?? '/usr/bin:/bin' }
  let off = offListFor(emptySpaceSkills(), [], SPACE)
  let files = { settings: '', qwenSettings: '' }
  /** A CLI folder with the library linked into its skills/. */
  const folder = (cli: string) => {
    const dir = join(home, `${cli}-config`)
    syncLinks(LIBRARY_DIR, [join(dir, 'skills')])
    return dir
  }

  beforeAll(() => {
    const skill = (name: string, skillName: string, description: string) => {
      mkdirSync(join(LIBRARY_DIR, name), { recursive: true })
      writeFileSync(join(LIBRARY_DIR, name, 'SKILL.md'), `---\nname: ${skillName}\ndescription: ${description}\n---\n${description}\n`)
    }
    skill('live-a', 'live-a', 'Skill A of the live test')
    skill('live-b', 'live-b-skill', 'Skill B of the live test')
    off = offListFor(setSkill(emptySpaceSkills(), 'lib:live-b', SPACE, false, [SPACE, 'space-other']), foundInLibrary(LIBRARY_DIR), SPACE)
    const turnHook = join(home, 'turn-hook.json')
    writeFileSync(turnHook, '{}')
    files = writeSpaceFiles(SPACE, turnHook, { mcpUrl: 'http://127.0.0.1:9/mcp', hooksUrl: 'http://127.0.0.1:9/hooks', mcpToken: 't' }, undefined, off)
    mkdirSync(project)
  })

  it('Claude Code loads A and not B with the space\'s settings.json', async () => {
    const init = await firstLine(join(installed, 'claude', 'current', 'claude'), [
      '-p', '--output-format', 'stream-json', '--verbose', '--settings', files.settings, '--setting-sources', 'user', 'hi',
    ], { ...baseEnv, CLAUDE_CONFIG_DIR: folder('claude'), DISABLE_AUTOUPDATER: '1' }, project, (line) => line.type === 'system' && line.subtype === 'init')
    expect(init.skills).toEqual(expect.arrayContaining(['live-a']))
    expect(init.skills).not.toContain('live-b-skill')
    expect(init.skills).not.toContain('live-b')
  }, 70_000)

  it('Codex lists B as switched off with the space\'s config override', async () => {
    const requests = [
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'eml-live-test', version: '1' } } },
      { method: 'initialized' },
      { id: 2, method: 'skills/list', params: { cwds: [project] } },
    ].map((message) => JSON.stringify(message)).join('\n') + '\n'
    const answer = await firstLine(join(installed, 'codex', 'current', 'bin', 'codex'), ['app-server', ...codexSkillArgs(off.codex)],
      { ...baseEnv, CODEX_HOME: folder('codex') }, project, (line) => line.id === 2, requests)
    const skills = (answer.result as { data: Array<{ skills: Array<{ name: string; enabled: boolean }> }> }).data[0].skills
    expect(skills.find((one) => one.name === 'live-a')?.enabled).toBe(true)
    expect(skills.find((one) => one.name === 'live-b-skill')?.enabled).toBe(false)
  }, 70_000)

  it('Qwen Code leaves B out with the space\'s system settings file', async () => {
    const qwenHome = folder('qwen')
    writeFileSync(join(qwenHome, 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'openai' } } }))
    const init = await firstLine(process.execPath, [join(installed, 'qwen', 'current', 'package', 'cli.js'), '-p', 'hi', '--output-format', 'stream-json'], {
      ...baseEnv, QWEN_HOME: qwenHome, QWEN_CODE_SYSTEM_SETTINGS_PATH: files.qwenSettings,
      OPENAI_BASE_URL: 'http://127.0.0.1:9/v1', OPENAI_MODEL: 'none', OPENAI_API_KEY: 'none',
    }, project, (line) => line.type === 'system' && line.subtype === 'init')
    expect(init.slash_commands).toEqual(expect.arrayContaining(['live-a']))
    expect(init.slash_commands).not.toContain('live-b-skill')
  }, 70_000)
})
