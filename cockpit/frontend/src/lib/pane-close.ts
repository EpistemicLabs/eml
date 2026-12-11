import * as paneStore from '@/stores/usePaneStore';
import { api } from '@/utils/api';

/**
 * Close a pane (×). A session's fallback terminal ends after the host's detach
 * timeout once no pane shows it; the session stays resumable. The pane's shell (Shell plugin) ends with it, like a closed terminal window.
 * Pinned and main panes stay, as removePane keeps them.
 */
export function closePane(paneId: string): void {
  const pane = paneStore.getPane(paneId);
  if (!pane || paneStore.isPaneProtected(paneId)) return;
  if (pane.shellId) {
    void api.endShell(pane.shellId).catch(() => {
      // Unreachable host: the shell ends after the host's detach timeout.
    });
  }
  paneStore.removePane(paneId);
}

/**
 * Whether × may close this pane, as in the desktop pane toolbar: the last pane of a desk closes only when it holds
 * something, and a pinned or main pane never.
 */
export function canClosePane(pane: Pick<paneStore.PaneState, 'id' | 'projectId'> | undefined, panesOnDesk: number): boolean {
  return !!pane && !paneStore.isPaneProtected(pane.id) && (panesOnDesk > 1 || pane.projectId !== null);
}

/** A phone pane that draws its own header (the shared chat header): a session's chat, not its terminal fallback. */
export const hasPhoneHeader = (pane: Pick<paneStore.PaneState, 'paneView' | 'sessionId' | 'terminalFallback'> | undefined): boolean =>
  pane?.paneView === 'chat' && Boolean(pane.sessionId) && !pane.terminalFallback;
