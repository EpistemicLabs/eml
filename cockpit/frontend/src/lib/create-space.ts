// The space a new project or mission starts in when its dialog opens. The dialog shows it and lets the user change
// it; what is created goes to that space, never to whatever space is active when the request leaves.
import type { SpaceInfo } from '@/stores/useSpaceStore';

/**
 * The requested space if it exists, else the active one, else the first; null while no space is known. A requested
 * id that no longer exists counts as not requested. All three name a space by its id, main too.
 */
export function initialCreateSpace(
  requested: string | null | undefined,
  spaces: ReadonlyArray<Pick<SpaceInfo, 'id'>>,
  activeSpaceId: string | null,
): string | null {
  const known = (id: string | null | undefined) => (id ? spaces.find((s) => s.id === id) : undefined);
  return (known(requested) ?? known(activeSpaceId) ?? spaces[0])?.id ?? null;
}
