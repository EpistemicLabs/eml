// Settings › Skills:
// which skills each space's sessions load, built like Settings › EML Plugins: the cockpit's own EML skills (always on),
// the library's, claude.ai's, the Claude Code plugins' and the projects', each switched on or off per space. Two tabs:
// Skills (one space, in groups) and Spaces (every skill in every space); a skill opens on its own page.
import { useState } from 'react';

import { useSignInNeeds } from '@/lib/sign-in-needs';
import { checkedWords, sentence, useCheckSkills, useSetSkill, useSkillCatalogue } from '@/lib/skill-catalogue';
import { Empty } from '@/shared/view/ui';
import { useSpaces, type SpaceInfo } from '@/stores/useSpaceStore';

import { useBrainInfo } from '../../hooks/useBrainInfo';
import { useSettingsBack, useSettingsPlace } from '../SettingsNav';
import SettingsTabs from '../SettingsTabs';
import SkillDetail from './SkillDetail';
import SkillsList from './SkillsList';
import SkillsSpaces from './SkillsSpaces';

type View = 'skills' | 'spaces';

const TABS: Array<{ id: View; label: string }> = [{ id: 'skills', label: 'Skills' }, { id: 'spaces', label: 'Spaces' }];

export default function SkillsTab() {
  const [view, setView] = useState<View>('skills');
  const [picked, setPicked] = useState<string | null>(null);
  // A link elsewhere in Settings may open the tab at a skill's page ("Switch it in Skills" for a plugin's server); that
  // page goes back where the link was ("‹ EML Plugins") where the link asked for it, until another page opens.
  const at = useSettingsPlace()?.item ?? null;
  const back = useSettingsBack();
  const [open, setOpenPage] = useState<string | null>(at);
  const [arrived, setArrived] = useState(at !== null && back !== null);
  const setOpen = (id: string | null) => { setArrived(false); setOpenPage(id); };
  // The list's search and its EML fold live here, so a skill's page and back finds them as they were.
  const [query, setQuery] = useState('');
  const [emlOpen, setEmlOpen] = useState(false);
  const catalogue = useSkillCatalogue();
  const known = useSpaces();
  const needs = useSignInNeeds();
  const setSkill = useSetSkill();
  const checkAgain = useCheckSkills();
  const { info } = useBrainInfo();
  const data = catalogue.data;
  const home = info?.home ?? 'the cockpit home';
  // The catalogue's spaces (the open ones), with their colour and agent where the space list has them.
  const spaces: SpaceInfo[] = (data?.spaces ?? []).map((s) => known.find((k) => k.id === s.id) ?? { id: s.id, name: s.name, main: false, agent: null, upgrade: null, shared: null });
  const space = spaces.find((s) => s.id === picked) ?? spaces[0];
  const entries = data?.entries ?? [];

  const opened = open ? entries.find((entry) => entry.id === open) : undefined;
  if (opened) {
    const away = arrived && back ? back : null;
    return <SkillDetail entry={opened} entries={entries} spaces={spaces} back={away?.label ?? 'Skills'} onBack={away ? away.go : () => setOpen(null)} onOpen={setOpen} />;
  }

  const busy = (spaceId: string, skillId: string) => setSkill.isPending && setSkill.variables?.space === spaceId && setSkill.variables.skill === skillId;
  const onSwitch = (spaceId: string, skillId: string, enabled: boolean) => setSkill.mutate({ space: spaceId, skill: skillId, enabled });

  return (
    <>
      <SettingsTabs items={TABS} value={view} onChange={setView} ariaLabel="Skills" />
      {catalogue.isError && (
        <p role="alert" className="text-ui leading-4.5 text-stopped-ink">
          {sentence(catalogue.error.message)} The cockpit keeps the skill switches in {home}/plugins/skills.json. If that file was edited by hand, correct it, then reopen Settings; else check that the cockpit is running.
        </p>
      )}
      {catalogue.isPending && <p className="text-ui text-(--color-v2-faint)">Reading the skills…</p>}
      {setSkill.isError && <p role="alert" className="text-ui leading-4.5 text-stopped-ink">{setSkill.error.message}</p>}
      {data && !space && <Empty>No space is open, so there is nothing to switch yet. Spaces are made under Settings › Spaces.</Empty>}
      {data && space && view === 'skills' && (
        <SkillsList
          entries={entries}
          space={space}
          spaces={spaces}
          home={home}
          signedOut={needs.filter((need) => need.spaces.some((s) => s.id === space.id))}
          onPick={setPicked}
          onOpen={setOpen}
          onSwitch={onSwitch}
          busy={busy}
          onCheck={() => checkAgain.mutate()}
          checking={checkAgain.isPending || data.checking}
          checked={checkedWords(data, checkAgain.isPending, checkAgain.error)}
          query={query}
          onQuery={setQuery}
          emlOpen={emlOpen}
          onEmlOpen={setEmlOpen}
        />
      )}
      {data && space && view === 'spaces' && <SkillsSpaces entries={entries} spaces={spaces} onOpen={setOpen} onSwitch={onSwitch} busy={busy} />}
    </>
  );
}
