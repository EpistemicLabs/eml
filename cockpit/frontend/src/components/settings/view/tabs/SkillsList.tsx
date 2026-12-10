// Settings › Skills › Skills: one space's skills in groups by where they come from (EML folded, always on), found by a
// search. A row opens the skill's page; its switch switches it in this space. A Claude Code plugin's skills follow it.
import { GROUP_LABEL, groupSkills, shortDescription, type SkillEntry, type SkillGroup } from '@/lib/skill-catalogue';
import { CLI_NAMES } from '@/lib/subscriptions';
import type { SignInNeed } from '@/lib/sign-in-needs';
import { cn } from '@/lib/utils';
import { Button, Empty, Select } from '@/shared/view/ui';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import { SettingsPanelLine } from '../SettingsPanel';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSign from '../SettingsSign';
import { CatalogueRow, FoldTitle, Rows } from './CatalogueRows';
import { APPLIES_TO_NEW_SESSIONS, SkillControl, SkillIcon, sourceBeyondGroup } from './SkillShared';

/** What an empty group says, where it is shown at all. */
const EMPTY: Partial<Record<SkillGroup, (home: string) => string>> = {
  library: (home) => `No skills in the library yet. Put a skill's folder with its SKILL.md into ${home}/library/skills, then use Check again.`,
};

export default function SkillsList({ entries, space, spaces, home, signedOut, onPick, onOpen, onSwitch, busy, onCheck, checking, checked, query, onQuery, emlOpen, onEmlOpen }: {
  entries: SkillEntry[];
  space: SpaceInfo;
  spaces: SpaceInfo[];
  /** The cockpit's home folder, as the library's path starts. */
  home: string;
  /** The space's subscriptions that are not signed in on this computer. */
  signedOut: SignInNeed[];
  onPick: (spaceId: string) => void;
  onOpen: (skillId: string) => void;
  onSwitch: (spaceId: string, skillId: string, enabled: boolean) => void;
  busy: (spaceId: string, skillId: string) => boolean;
  onCheck: () => void;
  checking: boolean;
  /** When the folders were read, or that they are being read, or why Check again did not start. */
  checked: string;
  /** The search, kept by the tab while a skill's page is open. */
  query: string;
  onQuery: (query: string) => void;
  /** Whether the EML group is unfolded, kept by the tab as the search is. */
  emlOpen: boolean;
  onEmlOpen: (open: boolean) => void;
}) {
  const searching = query.trim() !== '';
  const groups = groupSkills(entries, space.id, query);
  const none = searching && groups.every((group) => group.entries.length === 0);

  const row = (entry: SkillEntry) => {
    const short = shortDescription(entry.description);
    const source = sourceBeyondGroup(entry, entries);
    const pieces = [...(source ? [source] : []), ...(entry.sameNameAs ? ['Same name as a library skill'] : []), ...(short ? [short] : [])];
    return (
      <div key={entry.id} className={cn(entry.parent && 'pl-11')}>
        <CatalogueRow
          icon={<SkillIcon entry={entry} />}
          name={entry.name}
          pieces={pieces}
          onOpen={() => onOpen(entry.id)}
          control={<SkillControl entry={entry} entries={entries} spaceId={space.id} spaceName={space.name} busy={busy(space.id, entry.id)} onSwitch={(enabled) => onSwitch(space.id, entry.id, enabled)} />}
        />
      </div>
    );
  };

  return (
    <>
      <div className="flex flex-col gap-2">
        <SettingsRow label="Space" description={checked} inline>
          <Select aria-label="Space" value={space.id} onChange={(e) => onPick(e.target.value)}>
            {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          <Button variant="ghost" size="sm" onClick={onCheck} disabled={checking}>Check again</Button>
        </SettingsRow>
        <input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); onQuery(''); } }}
          placeholder="Search by name or description"
          aria-label="Search the skills"
          spellCheck={false}
          className={cn(SETTINGS_INPUT_CLASS, 'w-full')}
        />
      </div>
      {signedOut.length > 0 && (
        <SettingsSection title={<>Needs you <SettingsSign tone="you" label={signedOut.length === 1 ? '1 needs you' : `${signedOut.length} need you`}>{signedOut.length}</SettingsSign></>}>
          <Rows>
            {signedOut.map((need) => (
              <SettingsPanelLine
                key={need.subscription.id}
                label={<span className="flex items-center gap-2"><SettingsSign tone="stopped" label={`${CLI_NAMES[need.subscription.cli]} signed out`}>!</SettingsSign>{CLI_NAMES[need.subscription.cli]} is signed out for {space.name}</span>}
                note={need.subscription.cli === 'claude'
                  ? `${space.name}'s claude.ai skills and Claude Code plugins cannot be read until it is signed in. Sign in under Settings › Subscriptions & APIs. Nothing you switched on is lost.`
                  : `${space.name}'s sessions cannot start until it is signed in. Sign in under Settings › Subscriptions & APIs. Nothing you switched on is lost.`}
              />
            ))}
          </Rows>
        </SettingsSection>
      )}
      {none && <Empty>No skill in {space.name} matches “{query.trim()}”.</Empty>}
      {groups.map(({ group, entries: rows }) => {
        const empty = EMPTY[group];
        if (rows.length === 0 && (searching || !empty)) return null;
        if (group === 'eml') {
          const open = emlOpen || searching;
          return (
            <SettingsSection key={group} title={<FoldTitle open={open} onToggle={() => onEmlOpen(!emlOpen)} label={GROUP_LABEL.eml} hint={`${rows.length} · always on`} />}>
              {open && <Rows>{rows.map(row)}</Rows>}
            </SettingsSection>
          );
        }
        return (
          <SettingsSection key={group} title={GROUP_LABEL[group]}>
            {rows.length > 0 ? <Rows>{rows.map(row)}</Rows> : empty && <Empty>{empty(home)}</Empty>}
          </SettingsSection>
        );
      })}
      <p className="max-w-measure text-ui leading-4.5 text-(--color-v2-faint)">
        {APPLIES_TO_NEW_SESSIONS} Check again reads the library, the Claude folders and the projects anew.
      </p>
    </>
  );
}
