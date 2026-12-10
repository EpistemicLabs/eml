// Settings › Skills › Spaces: every skill in every space at once, a switch per cell where it has one and why not in
// words where it has none. A project's skill is in the spaces of its project only ("–" elsewhere).
import type { SkillEntry } from '@/lib/skill-catalogue';
import { cn } from '@/lib/utils';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import { SPACES_CELL, SpacesRowHead, SpacesTable } from './CatalogueSpaces';
import { SkillControl, sourceWords } from './SkillShared';

export default function SkillsSpaces({ entries, spaces, onOpen, onSwitch, busy }: {
  entries: SkillEntry[];
  spaces: SpaceInfo[];
  onOpen: (skillId: string) => void;
  onSwitch: (spaceId: string, skillId: string, enabled: boolean) => void;
  busy: (spaceId: string, skillId: string) => boolean;
}) {
  return (
    <SpacesTable
      title="Skills by space"
      description="A space's sessions load the skills switched on for it. A Claude Code plugin's skills follow the plugin; claude.ai's skills and the plugins load only where Claude Code runs on the account that has them."
      label="Skill"
      spaces={spaces}
    >
      {entries.map((entry) => (
        <tr key={entry.id}>
          <SpacesRowHead name={entry.name} note={sourceWords(entry, entries)} onOpen={() => onOpen(entry.id)} className={cn(entry.parent && 'pl-4')} />
          {spaces.map((space) => (
            <td key={space.id} className={cn(SPACES_CELL, 'text-ui text-(--color-v2-faint)')}>
              <SkillControl entry={entry} entries={entries} spaceId={space.id} spaceName={space.name} busy={busy(space.id, entry.id)} onSwitch={(enabled) => onSwitch(space.id, entry.id, enabled)} />
            </td>
          ))}
        </tr>
      ))}
    </SpacesTable>
  );
}
