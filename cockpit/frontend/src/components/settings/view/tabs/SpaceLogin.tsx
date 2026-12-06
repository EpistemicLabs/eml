// Settings › Spaces: the login a space runs on. Exactly one per space, so a
// single choice, offered only once there are two logins to choose from; a
// space whose agent has an environment of its own runs on that agent's login,
// shown read-only (Settings › Agents changes it). A switch says first what
// happens to the chats already there.
import { useState } from 'react';

import { useLogins, useSetSpaceLogin, type LoginInfo } from '@/lib/logins';
import { cn } from '@/lib/utils';
import { Button, Select } from '@/shared/view/ui';
import type { SpaceInfo } from '@/stores/useSpaceStore';
import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import type { AgentInfo } from '../../hooks/useAgents';
import SettingsRow from '../SettingsRow';

const SWITCH_NOTE = "Running chats keep the old login until they restart. Chats from the old login stay readable but can't be continued.";

export function LoginSelect({ logins, value, onChange, label, disabled }: { logins: LoginInfo[]; value: string; onChange: (id: string) => void; label: string; disabled?: boolean }) {
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} className={cn(SETTINGS_INPUT_CLASS, 'w-auto')}>
      {logins.map((login) => <option key={login.id} value={login.id}>{login.label}</option>)}
    </Select>
  );
}

/** The space's login row: its agent's login, read-only; a picker when there are several logins; nothing to say otherwise. */
export function SpaceLoginRow({ space, agents }: { space: SpaceInfo; agents: AgentInfo[] }) {
  const { data } = useLogins();
  const setLogin = useSetSpaceLogin();
  const [pending, setPending] = useState<string | null>(null);

  if (space.ownRuntime || space.login === null) {
    const agentLogin = agents.find((a) => a.id === space.agent)?.login;
    const label = data?.logins.find((login) => login.id === agentLogin)?.label;
    const who = space.agentName ?? 'its agent';
    return (
      <SettingsRow label="Login" description={`${who}'s login. Change it in Settings › Agents.`} inline>
        <span className="text-body text-muted-foreground">{label ?? `${who}'s own`}</span>
      </SettingsRow>
    );
  }
  const current = space.login;
  if (!current || !data || data.logins.length < 2) return null;
  const target = data.logins.find((login) => login.id === pending);

  const confirm = () => {
    if (!target) return;
    setLogin.mutate({ space: space.id, login: target.id }, { onSuccess: () => setPending(null) });
  };

  return (
    <>
      <SettingsRow label="Login" description={setLogin.isError ? <span role="alert" className="text-stopped-ink">{setLogin.error.message}</span> : undefined}>
        <LoginSelect
          logins={data.logins}
          value={target?.id ?? current.id}
          onChange={(id) => { setLogin.reset(); setPending(id === current.id ? null : id); }}
          label="Login"
          disabled={setLogin.isPending}
        />
      </SettingsRow>
      {target && (
        <div className="space-y-3 py-2.5">
          <p className="text-ui leading-4.5 text-muted-foreground">Switch to {target.label}? {SWITCH_NOTE}</p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={confirm} disabled={setLogin.isPending}>Switch</Button>
            <Button size="sm" variant="ghost" onClick={() => setPending(null)} disabled={setLogin.isPending}>Cancel</Button>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * The login a new space gets: a picker on the default when there are several,
 * nothing otherwise (the host then gives it the default). `login` is what the
 * create call sends.
 */
export function useNewSpaceLogin(label: string) {
  const { data } = useLogins();
  const [picked, setPicked] = useState<string | null>(null);
  const value = data && data.logins.length > 1 ? (data.logins.find((login) => login.id === picked) ?? data.logins.find((login) => login.default))?.id : undefined;
  return {
    login: value,
    picker: data && value ? <LoginSelect logins={data.logins} value={value} onChange={setPicked} label={label} /> : null,
  };
}
