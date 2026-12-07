// Settings › About: logo and name, the cockpit's updates, then the agent CLIs it runs (each the cockpit's own copy:
// version, check now, background updates, going back; Codex's network in the sandbox and reasoning effort), every
// version in one read-only list with a Copy button for bug reports — cockpit, Claude Code and Node from the host
// (GET /api/about), Codex and Qwen Code from the providers. The License section carries the AGPL §5(d) legal notice.
import { Brain } from 'lucide-react';

import { useState } from 'react';

import { useAboutInfo } from '@/hooks/useAboutInfo';
import { useProviders, useSetProviderSettings, type AgentProviderInfo } from '@/lib/providers';
import { durationMs } from '@/lib/time';
import { cn } from '@/lib/utils';
import { Button, Switch } from '@/shared/view/ui';
import { copyTextToClipboard } from '@/utils/clipboard';
import { useAppUpdate, type UpdateChannel } from '@/hooks/useAppUpdate';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';
import { SETTINGS_BUTTON_CLASS } from '../../constants/constants';
import RuntimeRows from './RuntimeRows';
import { when } from '@/lib/task-board';

export default function AboutTab() {
  const { info, failed } = useAboutInfo();

  const { data: providers } = useProviders();
  const [copied, setCopied] = useState(false);

  const codexVersion = providers?.find((provider) => provider.id === 'codex')?.version ?? null;
  const qwenVersion = providers?.find((provider) => provider.id === 'qwen')?.version ?? null;
  const versions: Array<[string, string]> = info
    ? [
        ['EML Cockpit', `${info.version}${info.runMode === 'dev' ? ' (dev)' : ''}`],
        ['Claude Code', info.claudeVersion || '—'],
        ...(codexVersion ? [['Codex', codexVersion] as [string, string]] : []),
        ...(qwenVersion ? [['Qwen Code', qwenVersion] as [string, string]] : []),
        ['Node', info.node],
        ['OS', navigator.platform || '—'],
      ]
    : [];

  const copyVersions = async () => {
    if (await copyTextToClipboard(versions.map(([name, value]) => `${name}: ${value}`).join('\n'))) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), durationMs('--duration-feedback'));
    }
  };

  return (
    <div className="flex flex-col gap-7">
      {/* Logo, name and the version running */}
      <div className="flex items-center gap-3">
        <div className="flex size-10 flex-shrink-0 items-center justify-center rounded-xl bg-foreground">
          <Brain aria-hidden className="size-5 text-background" />
        </div>
        <div className="min-w-0">
          <div className="text-title font-semibold text-foreground">EML Cockpit</div>
          <div className="text-ui text-(--color-v2-faint)">{info ? `v${info.version}${info.runMode === 'dev' ? ' (dev)' : ''}` : failed ? 'Version unknown' : '…'}</div>
        </div>
      </div>

      <SettingsSection title="Updates">
        <UpdatesCard />
      </SettingsSection>

      {providers?.map((provider) => <AgentCli key={provider.id} provider={provider} />)}

      <SettingsSection
        title="Versions"
        description="Paste these into a bug report."
      >
        <SettingsCard divided>
          {versions.length === 0 && <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">{failed ? 'unknown' : '…'}</div>}
          {versions.map(([name, value]) => (
            <SettingsRow key={name} label={name} inline>
              <Mono>{value}</Mono>
            </SettingsRow>
          ))}
          {versions.length > 0 && (
            <div className="flex justify-end py-2.5">
              <Button variant="outline" size="sm" onClick={() => void copyVersions()}>
                {copied ? 'Copied' : 'Copy versions'}
              </Button>
            </div>
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="License">
        <SettingsCard>
          <p className="py-2.5 text-ui leading-4.5 text-muted-foreground">
            EML Cockpit is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0-only).
            {' '}Copyright © 2026 Dominik Tilman and Lasse Lung.
            {' '}<a href="https://github.com/EpistemicLabs/eml/blob/main/LICENSE" target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-2 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-(--focus-offset) focus-visible:outline-ring">
              Read the license
            </a>
          </p>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}

/** What "Set up now" does for each CLI the cockpit installs on request. */
const NOT_SET_UP_HINT: Record<string, string> = {
  codex: 'Downloads the Codex CLI from the npm registry into the cockpit home (a few hundred MB) and verifies it.',
  qwen: 'Downloads the Qwen Code CLI from the npm registry into the cockpit home and verifies it.',
};

// Host: providers/codex/settings.ts reasoningEffort. The ids are Codex's own; a model that does not take
// the chosen one runs with its default, and a chat session can choose its own in its status bar.
const EFFORTS: ReadonlyArray<{ value: string; label: string; description: string }> = [
  { value: 'default', label: 'Default', description: 'Default — each model thinks as hard as it does by default.' },
  { value: 'low', label: 'Low', description: 'Low — fast answers with lighter reasoning.' },
  { value: 'medium', label: 'Medium', description: 'Medium — balances speed and depth for everyday tasks.' },
  { value: 'high', label: 'High', description: 'High — more depth for complex problems; slower and uses more of your limits.' },
  { value: 'xhigh', label: 'Extra high', description: 'Extra high — the most depth most models offer; slowest, and uses the most of your limits.' },
];

/**
 * One agent CLI: the cockpit's own copy, separate from any installed on this computer (RuntimeRows); for Codex also
 * its network in the sandbox and the reasoning effort a chat starts with, which hold for every agent.
 */
function AgentCli({ provider }: { provider: AgentProviderInfo }) {
  const setSettings = useSetProviderSettings(provider.id);
  const title = provider.id === 'claude' ? provider.label : `${provider.label} (beta)`;
  const codex = provider.id === 'codex' && provider.version !== null;
  const network = provider.settings?.sandboxNetwork === true;
  const effort = EFFORTS.find((option) => option.value === provider.settings?.reasoningEffort) ?? EFFORTS[0];
  return (
    <SettingsSection title={title}>
      <SettingsCard divided>
        <RuntimeRows provider={provider} notSetUpHint={NOT_SET_UP_HINT[provider.id]} />
        {codex && (
          <>
            <SettingsRow
              inline
              label="Network in the sandbox"
              description={network
                ? 'On — commands in Codex\'s sandbox can reach the network (package installs, git push, any other host) without asking.'
                : 'Off — commands in Codex\'s sandbox have no network; one that needs it asks first.'}
            >
              <Switch checked={network} onChange={(checked: boolean) => setSettings.mutate({ sandboxNetwork: checked })} ariaLabel="Network in the Codex sandbox" disabled={setSettings.isPending} />
            </SettingsRow>
            <SettingsRow label="Reasoning effort" description={`${effort.description} What a chat session starts with; it can choose its own next to the model.`}>
              <SettingsSegmented
                value={effort.value}
                options={EFFORTS}
                onChange={(value) => setSettings.mutate({ reasoningEffort: value })}
                ariaLabel="Codex reasoning effort"
                disabled={setSettings.isPending}
              />
            </SettingsRow>
            <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">
              The first Codex session asks once whether to trust the cockpit’s hooks — choose “Trust all”; they report the
              session’s state to the cockpit and load your brain.
            </div>
            {setSettings.isError && <p role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">{setSettings.error.message}</p>}
          </>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

function Mono({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span className={`block font-code text-ui text-foreground ${className ?? ''}`}>
      {children}
    </span>
  );
}

const CHANNELS: ReadonlyArray<{ value: UpdateChannel; label: string }> = [
  { value: 'stable', label: 'Stable' },
  { value: 'alpha', label: 'Alpha (experimental)' },
];

const CHANNEL_DESCRIPTION: Record<UpdateChannel, string> = {
  stable: 'Releases only.',
  alpha: 'Early builds for testing. Things may break; your brain stays compatible only while everyone in a shared space runs the same alpha.',
};

function formatTime(iso: string | null): string {
  return iso ? when(iso, Date.now()) : 'never';
}

/**
 * Settings › About › Updates: the channel (stable, or alpha with the
 * experimental pre-releases), the release the host last saw through the EML
 * account, check now, install and go back. A dev cockpit runs from source and
 * has no updater.
 */
function UpdatesCard() {
  const { status, phase, error, check, apply, rollback, setChannel } = useAppUpdate();

  if (!status) {
    return (
      <SettingsCard>
        <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">…</div>
      </SettingsCard>
    );
  }
  if (!status.managed) {
    return (
      <SettingsCard>
        <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">
          This cockpit runs from source (development) — update it with git. Installed cockpits update here.
        </div>
      </SettingsCard>
    );
  }

  const busy = phase !== 'idle' || status.busy;
  const button = SETTINGS_BUTTON_CLASS;

  return (
    <SettingsCard divided>
      <SettingsRow label="Channel" description={CHANNEL_DESCRIPTION[status.channel]}>
        <SettingsSegmented
          value={status.channel}
          options={CHANNELS}
          onChange={(channel) => void setChannel(channel)}
          ariaLabel="Update channel"
          disabled={busy}
        />
      </SettingsRow>
      <SettingsRow
        label="Release"
        description={
          status.latest
            ? `Latest: v${status.latest.version} · last checked ${formatTime(status.lastCheckAt)}`
            : `No release seen yet · last checked ${formatTime(status.lastCheckAt)}`
        }
      >
        <div className="flex items-center gap-2">
          {status.available && status.latest && (
            <button type="button" className={button} disabled={busy} onClick={() => void apply(status.latest!.version)}>
              Update to v{status.latest.version}
            </button>
          )}
          <button type="button" className={button} disabled={busy} onClick={() => void check()}>
            {phase === 'checking' ? 'Checking…' : 'Check now'}
          </button>
        </div>
      </SettingsRow>
      {(status.previous || status.rollbackBlocked) && (
        <SettingsRow
          label="Previous version"
          description={status.rollbackBlocked ?? `v${status.previous} is kept — go back if this version misbehaves.`}
        >
          <button type="button" className={button} disabled={busy || !status.canRollback} onClick={() => rollback()}>
            Go back
          </button>
        </SettingsRow>
      )}
      {(error || status.error || status.lastResult?.outcome === 'failed') && (
        <div role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">
          {error ?? status.error ?? `Last update failed: ${status.lastResult?.error ?? 'unknown error'}`}
        </div>
      )}
      {(phase === 'installing' || phase === 'restarting') && (
        <div role="status" className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">
          {phase === 'installing' ? 'Installing…' : 'Restarting — the page reloads when the cockpit is back.'}
        </div>
      )}
    </SettingsCard>
  );
}
