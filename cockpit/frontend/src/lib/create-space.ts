// The space a new project or mission starts in when its dialog opens. The dialog shows it and lets the user change
// it; what is created goes to that space, never to whatever space is active when the request leaves.
import type { SpaceInfo } from '@/stores/useSpaceStore';

/**
 * The requested space if it exists, else the active one, else the first; null while no space is known. A requested
 * id that no longer exists counts as not requested. `activeSpaceKey` is the pane store's key (null for main); the
 * result is a space id, main named by its id like the board and the space list name it.
 */
export function initialCreateSpace(
  requested: string | null | undefined,
  spaces: ReadonlyArray<Pick<SpaceInfo, 'id' | 'main'>>,
  activeSpaceKey: string | null,
): string | null {
  const asked = requested ? spaces.find((s) => s.id === requested) : undefined;
  // paneSpaceKey, for the fields this needs: main is null in the pane store.
  const active = spaces.find((s) => (s.main ? null : s.id) === activeSpaceKey);
  return (asked ?? active ?? spaces[0])?.id ?? null;
}
