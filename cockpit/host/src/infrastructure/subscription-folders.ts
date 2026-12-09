import type { ProviderId } from '../domain/agent-provider.js'

/**
 * What of an agent CLI's folder is the user's config, and never a sign-in: the explicit list a new folder starts with
 * from an old one (infrastructure/runtime-migration-files.ts copyConfig).
 */

/** Files that hold a sign-in: never copied, whatever the list says. */
export const CREDENTIALS = new Set(['.credentials.json', 'auth.json', 'oauth_creds.json', 'qwen-api-key'])

/** The user's own config of each agent CLI: what a new folder of a second agent on the same login starts with. */
export const USER_CONFIG: Record<ProviderId, { files: string[]; dirs: string[] }> = {
  claude: { files: ['settings.json', '.claude.json', 'CLAUDE.md'], dirs: ['skills', 'commands', 'agents'] },
  codex: { files: ['config.toml'], dirs: [] },
  qwen: { files: ['settings.json'], dirs: [] },
}
/** Keys of Claude Code's .claude.json that are an account or a key, left out of the copy. */
const CLAUDE_JSON_ACCOUNT = ['oauthAccount', 'primaryApiKey', 'customApiKeyResponses', 'userID']
/** Keys of Qwen Code's settings.json that are a sign-in or the cockpit's, left out of the copy. */
const QWEN_NOT_USER = ['security', 'mcpServers', 'env']

/** What of a copied file is the user's: no account, no key, none of the cockpit's own tables (it writes them again). */
export function userPart(provider: ProviderId, name: string, text: string): string {
  if (provider === 'claude' && name === '.claude.json') {
    const parsed = JSON.parse(text) as Record<string, unknown>
    for (const key of CLAUDE_JSON_ACCOUNT) delete parsed[key]
    return JSON.stringify(parsed, null, 2)
  }
  if (provider === 'qwen' && name === 'settings.json') {
    const parsed = JSON.parse(text) as Record<string, unknown>
    for (const key of QWEN_NOT_USER) delete parsed[key]
    return JSON.stringify(parsed, null, 2)
  }
  if (provider === 'codex' && name === 'config.toml') {
    // The MCP servers and hooks tables are the cockpit's (codex/index.ts writes them per folder).
    const kept: string[] = []
    let skip = false
    for (const line of text.split('\n')) {
      const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*$/.exec(line)
      if (header) skip = /^(mcp_servers|hooks)(\.|$)/.test(header[1])
      if (!skip) kept.push(line)
    }
    return kept.join('\n')
  }
  return text
}
