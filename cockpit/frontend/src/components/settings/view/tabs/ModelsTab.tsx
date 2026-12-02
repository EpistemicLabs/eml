// Settings › Models — the agent CLIs sessions run with. On top, the logins
// (one subscription per CLI each), then which CLI new sessions start with;
// below, one provider at a time (opening on the default), each in the same
// order: sign-in, permissions, version. With several logins a picker says
// which login the provider settings act on. A session keeps the CLI it was
// started with; the "+" in the sidebar starts one with another.
import { useEffect, useState } from 'react';

import { useLogins } from '@/lib/logins';
import { useProviders, useSetDefaultProvider, type AgentProviderInfo } from '@/lib/providers';
import { Select } from '@/shared/view/ui';
import { useActiveSpace } from '@/stores/useSpaceStore';
import type { LLMProvider } from '@/types/app';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsPicker from '../SettingsPicker';
import SettingsSection from '../SettingsSection';
import SettingsSegmented from '../SettingsSegmented';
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
  const [shown, setShown] = useState<LLMProvider | null>(null);
  const { data: loginList } = useLogins();
  const activeLoginId = useActiveSpace()?.login?.id;
  const [pickedLogin, setPickedLogin] = useState<string | null>(null);
  const logins = loginList?.logins ?? [];
  // The login the provider settings act on: picked here, else the open space's, else the default.
  const shownLogin = logins.length > 1
    ? logins.find((l) => l.id === pickedLogin) ?? logins.find((l) => l.id === activeLoginId) ?? logins.find((l) => l.default)
    : undefined;
  // Named to the host only when it is not the open space's own.
  const login = shownLogin && shownLogin.id !== activeLoginId ? shownLogin.id : undefined;
  const { data: loginProviders } = useProviders({ refresh: true, login });

  const defaultProvider = providers?.find((provider) => provider.isDefault) ?? providers?.[0];
  useEffect(() => {
    if (shown === null && defaultProvider) setShown(defaultProvider.id);
  }, [shown, defaultProvider]);

  if (!providers || !defaultProvider) {
    return <p className="text-body text-muted-foreground">{isError ? 'The cockpit host is not reachable.' : 'Checking…'}</p>;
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
    <div className="space-y-8">
      {loginList && (
        <SettingsSection title={logins.length > 1 ? 'Logins' : 'Login'}>
          <LoginsCard providers={providers} />
        </SettingsSection>
      )}

      <SettingsSection title="Default for new sessions">
        <SettingsCard divided>
          <SettingsRow
            label="New sessions start with"
          >
            <SettingsSegmented
              value={defaultProvider.id}
              options={providers.map((provider) => ({ value: provider.id, label: providerLabel(provider), disabled: !provider.version }))}
              onChange={(id) => setDefault.mutate(id)}
              ariaLabel="Default for new sessions"
              disabled={setDefault.isPending}
            />
          </SettingsRow>
          {setDefault.isError && <p className="px-4 pb-4 text-body text-stopped-ink">{setDefault.error.message}</p>}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Settings">
        {shownLogin && (
          <SettingsCard>
            <SettingsRow label="Login" description="The login these sign-ins and settings are for.">
              <Select aria-label="Login" value={shownLogin.id} onChange={(e) => setPickedLogin(e.target.value)} className={SETTINGS_INPUT_CLASS}>
                {logins.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
              </Select>
            </SettingsRow>
          </SettingsCard>
        )}
        <div>
          <SettingsPicker
            items={providers.map((provider) => ({ id: provider.id, label: providerLabel(provider) }))}
            value={shownId}
            onChange={(id) => setShown(id as LLMProvider)}
            ariaLabel="Provider settings"
          />
          <div className="space-y-8 rounded-xl rounded-tl-none border border-border bg-card p-4">
            {!current && <p className="text-body text-muted-foreground">Checking…</p>}
            {claude && <ClaudeSettings key={login ?? ''} claude={claude} login={login} />}
            {codex && <CodexSettings key={login ?? ''} codex={codex} login={login} />}
            {qwen && <QwenSettings key={login ?? ''} qwen={qwen} login={login} />}
          </div>
        </div>
      </SettingsSection>
    </div>
  );
}
