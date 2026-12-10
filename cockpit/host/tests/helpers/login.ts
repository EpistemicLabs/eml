import type { SessionLogin } from '../../src/domain/login.js'

/** The login of a fake session space (domain/agent-provider.ts SessionSpace): every space's sessions run on one. */
export const TEST_LOGIN: SessionLogin = { id: 'home', label: 'Home', configDirs: { claude: '/login/claude', codex: '/login/codex', qwen: '/login/qwen' } }
