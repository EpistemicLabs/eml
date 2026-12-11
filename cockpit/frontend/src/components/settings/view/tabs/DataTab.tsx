// Settings › Data: where this cockpit keeps its files, and import & export to come.
import { useAboutInfo } from '@/hooks/useAboutInfo';

import { useBrainInfo } from '../../hooks/useBrainInfo';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';

export default function DataTab() {
  const { info, failed } = useBrainInfo();
  const { info: about } = useAboutInfo();
  const fallback = failed ? 'unavailable' : '…';

  return (
    <div className="flex flex-col gap-7">
      <SettingsSection title="Cockpit">
        <SettingsCard divided>
          <SettingsRow label="Cockpit home" description="All state of this cockpit instance lives here">
            <Path>{info?.home ?? fallback}</Path>
          </SettingsRow>
          <SettingsRow
            label="Claude config directory"
            description="The app's own Claude environment — your local ~/.claude stays untouched"
          >
            <Path>{about?.configDir ?? '—'}</Path>
          </SettingsRow>
          <SettingsRow label="Backups folder">
            <Path>{info ? `${info.home}/backups` : fallback}</Path>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      {/* Not built yet: the group says what comes, nothing pretends to work. */}
      <SettingsSection title="Import and export">
        <SettingsCard>
          <p className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">
            Comes later: bring settings and sessions over from an existing setup, and export them again.
          </p>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}

function Path({ children }: { children: React.ReactNode }) {
  return <span className="block max-w-sm break-all text-right font-code text-ui text-foreground max-md:text-left">{children}</span>;
}
