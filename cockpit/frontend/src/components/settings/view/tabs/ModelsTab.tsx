// Settings › Models — the agent CLIs sessions run with. On top, the logins
// (one subscription each, with the agents on it and the account they report), then which CLI new sessions start with;
// below, one provider at a time (opening on the default), each in the same
// order: permissions, version. Signing in is per agent, in Settings › Agents. Qwen Code's endpoint is kept per login:
// with several logins its tab has a picker for the login it acts on. A session keeps the CLI it was
// started with; the "+" in the sidebar starts one with another.
import { useEffect, useState } from 'react';

import { useLogins } from '@/lib/logins';
import { useProviders, useSetDefaultProvider, type AgentProviderInfo } from '@/lib/providers';
import { Select } from '@/shared/view/ui';
import { useActiveSpace } from '@/stores/useSpaceStore';
import { takeModelsForSettings, useAgents } from '../../hooks/useAgents';
import type { LLMProvider } from '@/types/app';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';
import SettingsTabs from '../SettingsTabs';
import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import ClaudeSettings from './ClaudeSettings';
import CodexSettings from './CodexSettings';
import QwenSettings from './QwenSettings';
import LoginsCard from './LoginsCard';

/** Codex and Qwen Code are still beta in the cockpit — their labels say so everywhere here. */
const providerLabel = (provider: AgentProviderInfo) => (provider.id === 'claude' ? provider.label : `${provider.label} (beta)`);

export default function ModelsTab({ onCloseSettings }: { onCloseSettings?: () => void }) {
  const { data: providers, isError } = useProviders({ refresh: true });
  const setDefault = useSetDefaultProvider();
  // Opened from Settings › Agents for one CLI and login (an agent's Qwen Code endpoint).
  const [target] = useState(takeModelsForSettings);
  const [shown, setShown] = useState<LLMProvider | null>(target?.provider ?? null);
  const { data: loginList } = useLogins();
  const space = useActiveSpace();
  const { agents, loaded: agentsLoaded } = useAgents();
  // The open space's login: an agent with a runtime of its own runs on the login its record names, whatever the space's.
  const ownAgentLogin = space?.ownRuntime ? agents.find((a) => a.id === space.agent)?.login ?? undefined : undefined;
  const activeLoginId = space?.ownRuntime ? ownAgentLogin : space?.login?.id;
  // Until the agents are read, the open space's login is not known here; the host's default for the space is right.
  const spaceLoginKnown = !space?.ownRuntime || agentsLoaded;
  const [pickedLogin, setPickedLogin] = useState<string | null>(target?.login ?? null);
  const logins = loginList?.logins ?? [];
  // The login the provider settings act on: picked here (or asked for), else the open space's, else the default.
  const picked = logins.find((l) => l.id === pickedLogin);
  const shownLogin = logins.length > 1 && (picked || spaceLoginKnown)
    ? picked ?? logins.find((l) => l.id === activeLoginId) ?? logins.find((l) => l.default)
    : undefined;
  const defaultProvider = providers?.find((provider) => provider.isDefault) ?? providers?.[0];
  // Only Qwen Code keeps a setting per login (its endpoint); signing in is per agent, in Settings › Agents.
  const onQwen = (shown ?? defaultProvider?.id) === 'qwen';
  // Named to the host when asked for, or when it is not the open space's own.
  const login = onQwen && shownLogin && (shownLogin.id === target?.login || shownLogin.id !== activeLoginId) ? shownLogin.id : undefined;
  const { data: loginProviders } = useProviders({ refresh: true, login });
  // The setup-token belongs to the home login.
  const homeLogin = logins.find((l) => l.home)?.id;
  useEffect(() => {
    if (shown === null && defaultProvider) setShown(defaultProvider.id);
  }, [shown, defaultProvider]);

  if (!providers || !defaultProvider) {
    return isError
      ? <p role="alert" className="text-ui leading-4.5 text-stopped-ink">The cockpit host is not reachable. Check that the cockpit is running, then reopen Settings.</p>
      : <p className="text-ui text-(--color-v2-faint)">Checking…</p>;
  }

  const shownId = shown ?? defaultProvider.id;
  const loginCurrent = loginProviders?.find((provider) => provider.id === shownId);
  // Whether the picked login is signed in is the logins list's answer.
  const current = loginCurrent && shownLogin && login
    ? { ...loginCurrent, signedIn: shownLogin.providers[loginCurrent.id]?.signedIn ?? loginCurrent.signedIn }
    : loginCurrent;
  const claude = current?.id === 'claude' ? current : null;
  const codex = current?.id === 'codex' ? current : null;
  const qwen = current?.id === 'qwen' ? current : null;

  return (
    <>
      {loginList && (
        <SettingsSection title={logins.length > 1 ? 'Logins' : 'Login'} description="One subscription per agent CLI each.">
          <LoginsCard providers={providers} />
        </SettingsSection>
      )}

      <SettingsSection title="New sessions">
        <SettingsCard divided>
          <SettingsRow label="Start with" description="A running session keeps the CLI it was started with.">
            <SettingsSegmented
              value={defaultProvider.id}
              options={providers.map((provider) => ({ value: provider.id, label: providerLabel(provider), disabled: !provider.version }))}
              onChange={(id) => setDefault.mutate(id)}
              ariaLabel="Default for new sessions"
              disabled={setDefault.isPending}
            />
          </SettingsRow>
          {setDefault.isError && <p role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">{setDefault.error.message}</p>}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Per CLI">
        {shownLogin && onQwen && (
          <SettingsCard className="mb-3">
            <SettingsRow label="Login" description="The login whose model endpoint these settings are for." inline>
              <Select aria-label="Login" value={shownLogin.id} onChange={(e) => setPickedLogin(e.target.value)} className={SETTINGS_INPUT_CLASS}>
                {logins.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
              </Select>
            </SettingsRow>
          </SettingsCard>
        )}
        <SettingsTabs
          items={providers.map((provider) => ({ id: provider.id, label: providerLabel(provider) }))}
          value={shownId}
          onChange={(id) => setShown(id)}
          ariaLabel="Provider settings"
        />
        <div className="flex flex-col gap-7 pt-5">
          {!current && <p className="text-ui text-(--color-v2-faint)">Checking…</p>}
          {claude && <ClaudeSettings key={homeLogin ?? ''} claude={claude} login={homeLogin} />}
          {codex && <CodexSettings codex={codex} />}
          {qwen && <QwenSettings key={login ?? ''} qwen={qwen} login={login} />}
        </div>
      </SettingsSection>
    </>
  );
}
