#!/usr/bin/env node
// Build the eml-cockpit package: bundle the private building blocks (server, core)
// into dist/, copy the built frontend, the migrations and the contracts next to it, compile the host.
//
// Layout produced (everything the published package needs):
//   dist/index.js     host entry (bin)          — tsc, ESM
//   dist/server.cjs   brain server + core       — esbuild, CJS, better-sqlite3 external
//   dist/read-worker.cjs  the brain server's read worker (server read-pool.ts looks for it next to server.cjs) — esbuild, CJS
//   dist/core.cjs     core (provisioning)       — esbuild, CJS, better-sqlite3 external
//   dist/core-log.cjs core's op-log tools (move, verify) for the agent upgrade — esbuild, CJS
//   dist/channel-bridge.cjs      channel bridge process  — esbuild, CJS, better-sqlite3 and baileys external
//   dist/channel-bridge-mcp.cjs  a job's bridge tools    — esbuild, CJS
//   dist/gmail-mcp.cjs           the gmail plugin's MCP part — esbuild, CJS
//   dist/slack-mcp.cjs           the slack plugin's MCP part — esbuild, CJS
//   dist/whatsapp-mcp.cjs        the whatsapp plugin's MCP part — esbuild, CJS
//   ui/               frontend build            — copied from ../frontend/dist
//   migrations/       brain + control SQL       — copied from packages/core/migrations
//   plugins/<id>/plugin.json  official plugins' manifests — copied from the repo's plugins/
//   contracts/        contract + frozen log     — copied from packages/core/contracts
//   THIRD_PARTY_LICENSES.md                     — notices for the code bundled into dist/ and ui/
// The SQL files and the contracts sit next to dist/ so core's `__dirname/../migrations`
// and `__dirname/../contracts` resolve the same way inside the bundle as they do in
// the workspace checkout.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeThirdPartyLicenses } from './third-party-licenses.mjs'

const require = createRequire(import.meta.url)
const HOST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkgRoot = (name) => path.dirname(require.resolve(`${name}/package.json`))

const server = pkgRoot('@engramprotocol/server')
const core = pkgRoot('@engramprotocol/core')
const frontend = pkgRoot('@engramprotocol/cockpit-frontend')
const channelBridge = pkgRoot('@engramprotocol/channel-bridge')
const gmailMcp = pkgRoot('@engramprotocol/plugin-gmail-mcp')
const slackMcp = pkgRoot('@engramprotocol/plugin-slack-mcp')
const whatsappMcp = pkgRoot('@engramprotocol/plugin-whatsapp-mcp')

for (const p of ['dist', 'ui', 'migrations', 'plugins', 'contracts', 'THIRD_PARTY_LICENSES.md']) rmSync(path.join(HOST, p), { recursive: true, force: true })

const common = {
  bundle: true, platform: 'node', format: 'cjs', target: 'node20',
  external: ['better-sqlite3'], logLevel: 'warning', sourcemap: false, metafile: true,
}
const bundles = [
  await build({ ...common, entryPoints: [path.join(server, 'dist', 'server.js')], outfile: path.join(HOST, 'dist', 'server.cjs') }),
  await build({ ...common, entryPoints: [path.join(server, 'dist', 'read-worker.js')], outfile: path.join(HOST, 'dist', 'read-worker.cjs') }),
  await build({ ...common, entryPoints: [path.join(core, 'dist', 'index.js')], outfile: path.join(HOST, 'dist', 'core.cjs') }),
  // core keeps the move and the log verify out of its index (they need the EML class at runtime); the agent upgrade (agent-upgrade.ts) loads them from here.
  await build({
    ...common,
    stdin: {
      contents: [
        `export { moveEngrams, planMove } from ${JSON.stringify(path.join(core, 'dist', 'log', 'move-engrams.js'))}`,
        `export { verify } from ${JSON.stringify(path.join(core, 'dist', 'log', 'rebuild.js'))}`,
      ].join('\n'),
      resolveDir: HOST, loader: 'js',
    },
    outfile: path.join(HOST, 'dist', 'core-log.cjs'),
  }),
  // baileys (the whatsapp plugin's channel) is an ES module that finds its files by its own address: bundled, it cannot;
  // it is a dependency of this package and loaded from node_modules at run time.
  await build({ ...common, external: [...common.external, 'baileys'], entryPoints: [path.join(channelBridge, 'dist', 'entrypoints', 'main.js')], outfile: path.join(HOST, 'dist', 'channel-bridge.cjs') }),
  await build({ ...common, entryPoints: [path.join(channelBridge, 'dist', 'entrypoints', 'mcp-server.js')], outfile: path.join(HOST, 'dist', 'channel-bridge-mcp.cjs') }),
  await build({ ...common, entryPoints: [path.join(gmailMcp, 'dist', 'main.js')], outfile: path.join(HOST, 'dist', 'gmail-mcp.cjs') }),
  await build({ ...common, entryPoints: [path.join(slackMcp, 'dist', 'main.js')], outfile: path.join(HOST, 'dist', 'slack-mcp.cjs') }),
  await build({ ...common, entryPoints: [path.join(whatsappMcp, 'dist', 'main.js')], outfile: path.join(HOST, 'dist', 'whatsapp-mcp.cjs') }),
]
// esbuild metafile inputs are relative to the working directory.
const bundledFiles = bundles.flatMap((result) => Object.keys(result.metafile.inputs).map((input) => path.resolve(input)))

const uiDist = path.join(frontend, 'dist')
if (!existsSync(path.join(uiDist, 'index.html'))) throw new Error(`frontend not built: ${uiDist}`)
// bundled-modules.json is written by the frontend's vite config for this build only, not served.
const UI_MODULES = path.join(uiDist, 'bundled-modules.json')
if (!existsSync(UI_MODULES)) throw new Error(`frontend build has no bundled-modules.json: ${uiDist}`)
bundledFiles.push(...JSON.parse(readFileSync(UI_MODULES, 'utf8')))
cpSync(uiDist, path.join(HOST, 'ui'), { recursive: true, filter: (src) => src !== UI_MODULES })
const licensed = writeThirdPartyLicenses(bundledFiles, path.join(HOST, 'THIRD_PARTY_LICENSES.md'))
cpSync(path.join(core, 'migrations'), path.join(HOST, 'migrations'), { recursive: true })
// Only the manifests: a plugin's code parts are bundled where they run (the channel into dist/channel-bridge.cjs).
const PLUGINS = path.resolve(HOST, '..', '..', 'plugins')
for (const id of readdirSync(PLUGINS)) {
  const manifest = path.join(PLUGINS, id, 'plugin.json')
  if (existsSync(manifest)) cpSync(manifest, path.join(HOST, 'plugins', id, 'plugin.json'))
}
cpSync(path.join(core, 'contracts'), path.join(HOST, 'contracts'), { recursive: true })

execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', path.join(HOST, 'tsconfig.json')], { stdio: 'inherit' })
console.log(`eml-cockpit: dist/ ui/ migrations/ plugins/ contracts/ ready, THIRD_PARTY_LICENSES.md for ${licensed} packages`)
