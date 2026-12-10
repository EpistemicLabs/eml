// Settings › Skills › one skill: the same page for every source. A clash with a library skill comes first, then what
// the skill does, where it lives, a plugin's own skills, and its switch in each space and for new spaces.
import { namesInWords } from '@/lib/runtime-migration';
import { OFF_IN_CLAUDE_CODE, skillFolder, useSetNewSpaces, useSetSkill, type SkillEntry } from '@/lib/skill-catalogue';
import { LINK, Switch } from '@/shared/view/ui';
import type { SpaceInfo } from '@/stores/useSpaceStore';

import { useBrainInfo } from '../../hooks/useBrainInfo';
import SettingsPanel, { SettingsPanelLine } from '../SettingsPanel';
import { useSettingsSubPage } from '../SettingsSubPage';
import { SpaceName } from './CatalogueSpaces';
import { APPLIES_TO_NEW_SESSIONS, SkillControl, SkillIcon, sourceWords, switchName } from './SkillShared';

export default function SkillDetail({ entry, entries, spaces, back = 'Skills', onBack, onOpen }: {
  entry: SkillEntry;
  /** Every skill: a twin's and a plugin's names, a plugin's skills. */
  entries: SkillEntry[];
  spaces: SpaceInfo[];
  /** Where its back control leads: Skills, or the section whose link opened the page. */
  back?: string;
  onBack: () => void;
  onOpen: (skillId: string) => void;
}) {
  const setSkill = useSetSkill();
  const setNewSpaces = useSetNewSpaces();
  const { info } = useBrainInfo();
  // Its own page: "‹ Skills" (or the section whose link opened it) and its name with its tile head it; where it comes
  // from under the name.
  useSettingsSubPage({
    key: entry.id,
    title: entry.name,
    lead: <SkillIcon entry={entry} small />,
    blurb: sourceWords(entry, entries),
    back,
    onBack,
  });
  const twin = entry.sameNameAs ? entries.find((e) => e.id === entry.sameNameAs) : undefined;
  const plugin = entry.parent ? entries.find((e) => e.id === entry.parent) : undefined;
  const children = entries.filter((e) => e.parent === entry.id);
  const inScope = spaces.filter((space) => entry.spaces[space.id] !== undefined);
  // A plugin its space's Claude folder leaves off (a plugin's skill says only that its plugin is off).
  const offInFolder = entry.group === 'ccplugin' && !entry.parent ? inScope.filter((space) => entry.spaces[space.id] === 'plugin-off') : [];
  const libraryFolder = info ? skillFolder(entry, info.home) : null;
  const openLink = (target: SkillEntry) => (
    <button type="button" className={LINK} aria-label={`Open ${target.name}`} onClick={() => onOpen(target.id)}>{target.name}</button>
  );

  return (
    <>
      {twin && (
        <SettingsPanel title="Same name as a library skill">
          <SettingsPanelLine
            label={<>It switches together with the library skill {openLink(twin)} in Claude Code</>}
            note="Claude Code knows a skill by its name: switching one off in a space switches off both there."
          />
        </SettingsPanel>
      )}

      <SettingsPanel title="What it does">
        <p className="max-w-measure py-2.5 text-body leading-relaxed whitespace-pre-wrap text-foreground">
          {entry.description ?? <span className="text-ui text-(--color-v2-faint)">{entry.group === 'synced' ? 'The cockpit does not read the descriptions of claude.ai\'s skills.' : 'No description in its SKILL.md.'}</span>}
        </p>
      </SettingsPanel>

      <SettingsPanel title="Where it lives">
        {(entry.group === 'eml' || entry.group === 'library') && (
          <SettingsPanelLine
            inline
            label="Folder"
            note={<span className="font-code break-all">{libraryFolder ?? 'library/skills in the cockpit home'}</span>}
          />
        )}
        {entry.group === 'eml' && <SettingsPanelLine inline label="Updates" note="With the cockpit (Settings › About › Updates)." />}
        {entry.group === 'library' && <SettingsPanelLine inline label="Reaches" note="Claude Code, Codex and Qwen Code, in every space where it is on." />}
        {entry.group === 'project' && entry.project && (
          <SettingsPanelLine inline label="Folder" note={`${entry.project.name}, in ${skillFolder(entry, '')}. It loads only in sessions working in that project.`} />
        )}
        {entry.group === 'synced' && (
          <SettingsPanelLine inline label="Comes from" note="claude.ai, which syncs it into the Claude folder of each account that has it. Only Claude Code loads it." />
        )}
        {entry.group === 'ccplugin' && (plugin
          ? <SettingsPanelLine inline label="Comes with" note={<>The Claude Code plugin {openLink(plugin)}. It is on wherever its plugin is.</>} />
          : <SettingsPanelLine inline label="Comes from" note="Claude Code, which installed it in the Claude folder of a space's account. Switched off in a space, its skills, commands, hooks and MCP servers are off there too." />)}
        {entry.onlyInProjects.length > 0 && (
          <SettingsPanelLine
            inline
            label="Loads in"
            note={`Sessions working in ${namesInWords(entry.onlyInProjects)} only: ${entry.onlyInProjects.length === 1 ? 'that project\'s' : 'those projects\''} own settings enable it.`}
          />
        )}
        {offInFolder.length > 0 && (
          <SettingsPanelLine
            inline
            label={OFF_IN_CLAUDE_CODE}
            note={`${namesInWords(offInFolder.map((space) => space.name))}: the Claude folder ${offInFolder.length === 1 ? 'it runs' : 'they run'} in does not enable it, so it does not load there; the cockpit does not switch it on. Enable it with /plugin in a session there, then use Check again.`}
          />
        )}
      </SettingsPanel>

      {children.length > 0 && (
        <SettingsPanel title="Skills">
          {children.map((child) => (
            <SettingsPanelLine key={child.id} label={<button type="button" className={LINK} onClick={() => onOpen(child.id)}>{child.name}</button>} note={child.description ?? undefined} />
          ))}
        </SettingsPanel>
      )}

      <SettingsPanel title="Spaces" description={APPLIES_TO_NEW_SESSIONS}>
        {inScope.map((space) => (
          <SettingsPanelLine
            key={space.id}
            inline
            label={<SpaceName space={space} />}
            note={`${space.agentName ?? space.agent ?? 'No agent'}${space.shared ? ' · shared' : ''}`}
          >
            <SkillControl
              entry={entry}
              entries={entries}
              spaceId={space.id}
              spaceName={space.name}
              busy={setSkill.isPending}
              onSwitch={(enabled) => setSkill.mutate({ space: space.id, skill: entry.id, enabled })}
            />
          </SettingsPanelLine>
        ))}
        {!entry.locked && (
          <SettingsPanelLine inline label="On in new spaces" note="A space made later starts with it on.">
            <Switch
              checked={entry.newSpaces}
              disabled={setNewSpaces.isPending}
              onChange={(enabled) => setNewSpaces.mutate({ skill: entry.id, enabled })}
              ariaLabel={`${switchName(entry, entries)} in new spaces`}
            />
          </SettingsPanelLine>
        )}
        {setSkill.isError && <p role="alert" className="py-2.5 text-ui text-stopped-ink">{setSkill.error.message}</p>}
        {setNewSpaces.isError && <p role="alert" className="py-2.5 text-ui text-stopped-ink">{setNewSpaces.error.message}</p>}
      </SettingsPanel>
    </>
  );
}

