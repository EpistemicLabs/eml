// A plugin's parts, each switched on or off for every space (Settings › EML Plugins › a plugin's page).
import { useSetPart, type PluginView } from '@/lib/plugins-admin';
import { cn } from '@/lib/utils';
import { HUE, Switch } from '@/shared/view/ui';

import SettingsPanel, { SettingsPanelLine } from '../SettingsPanel';
import { PART_LABEL } from './PluginShared';

const partNote = (plugin: PluginView, part: PluginView['parts'][number]) => ({
  pane: 'UI in a pane, next to the sessions',
  mcp: plugin.channel === 'slack' ? 'Tools for your own sessions: read, search, and send messages under your name'
    : plugin.channel ? 'Tools for your own sessions (a task woken by messages sends through the bridge)' : 'Tools the agent can call',
  channel: plugin.channel === 'slack' ? 'An answer in a thread an agent wrote in wakes that thread\'s task'
    : plugin.channel === 'whatsapp' ? 'A message in a chat a task holds wakes that task; one from a number no task holds is a new contact in the Inbox'
      : 'Incoming messages wake the matching task; replies leave through the bridge outbox',
}[part]);

export default function PartsPanel({ plugin }: { plugin: PluginView }) {
  const setPart = useSetPart();
  return (
    <SettingsPanel title="Parts">
      {plugin.parts.map((part) => (
        <SettingsPanelLine key={part} inline label={PART_LABEL[part]} note={part === 'mcp' && plugin.mcp ? `${partNote(plugin, part)} · ${plugin.mcp.target}` : partNote(plugin, part)}>
          <Switch
            checked={!plugin.partsOff.includes(part)}
            disabled={setPart.isPending || plugin.parts.length === 1}
            onChange={(enabled) => setPart.mutate({ id: plugin.id, part, enabled })}
            ariaLabel={`${plugin.name} ${PART_LABEL[part]}`}
          />
        </SettingsPanelLine>
      ))}
      {setPart.isError && <p role="alert" className="py-2.5 text-ui text-stopped-ink">{setPart.error.message}</p>}
      {setPart.data?.note && <p role="status" className={cn('py-2.5 text-ui leading-4.5', HUE.warn.ink)}>{setPart.data.note}</p>}
    </SettingsPanel>
  );
}
