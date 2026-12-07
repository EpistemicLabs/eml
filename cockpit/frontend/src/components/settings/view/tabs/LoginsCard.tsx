// Settings › Models › Logins: the subscriptions this cockpit keeps, the agents that run on each, and per agent CLI the
// account they report from their own folders (signing in is Settings › Agents'), with a warning when the agents on one
// login report different accounts. With one login it only says who is signed in and offers another; with several,
// each can be renamed, made the default for new spaces or removed once no space or agent uses it.
import { useState } from 'react';
import { AlertTriangle, Plus } from 'lucide-react';

import type { AgentProviderInfo } from '@/lib/providers';
import { accountLine, useCreateLogin, useLogins, useRemoveLogin, useRenameLogin, useSetDefaultLogin, type LoginInfo, type LoginProviderState } from '@/lib/logins';
import { namesInWords } from '@/lib/runtime-migration';
import { cn } from '@/lib/utils';
import { Button } from '@/shared/view/ui';
import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import { agentName, useAgents, type AgentInfo } from '../../hooks/useAgents';

/** A login's account for one CLI: the one its agents (and its own folder) report, or who reports which when they differ. */
function signInLine(state: LoginProviderState | undefined, agents: AgentInfo[]): { text: string; differ: boolean } {
  const reported = state?.agents ?? [];
  if (state?.accountsAgree === false) {
    const whose = reported.map((a) => `${agentName(agents, a.id) ?? a.id}: ${accountLine({ signedIn: true, account: a.account })}`);
    if (state.signedIn && state.account) whose.unshift(`this login: ${accountLine(state)}`);
    return { text: `different accounts — ${whose.join('; ')}`, differ: true };
  }
  if (state?.signedIn) return { text: accountLine(state), differ: false };
  return { text: accountLine(reported[0] ? { signedIn: true, account: reported[0].account } : state), differ: false };
}

function AccountLines({ login, providers, agents }: { login: LoginInfo; providers: AgentProviderInfo[]; agents: AgentInfo[] }) {
  const users = (login.agents ?? []).map((id) => agentName(agents, id) ?? id);
  return (
    <ul className="mt-px text-ui leading-4.5 font-normal text-(--color-v2-faint)">
      {providers.filter((provider) => provider.id in login.providers).map((provider) => {
        const line = signInLine(login.providers[provider.id], agents);
        return line.differ ? (
          // One subscription per login: agents on it that report different accounts need a look.
          <li key={provider.id} className="flex items-start gap-1 text-warn-ink">
            <AlertTriangle aria-hidden className="mt-0.5 size-3 flex-shrink-0" />
            <span>{provider.label}: {line.text}</span>
          </li>
        ) : (
          <li key={provider.id}>{provider.label}: {line.text}</li>
        );
      })}
      {users.length > 0 && <li>Used by {namesInWords(users)}</li>}
    </ul>
  );
}

export default function LoginsCard({ providers }: { providers: AgentProviderInfo[] }) {
  const { data } = useLogins();
  const { agents } = useAgents();
  const create = useCreateLogin();
  const rename = useRenameLogin();
  const setDefault = useSetDefaultLogin();
  const remove = useRemoveLogin();
  const [adding, setAdding] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  if (!data) return null;
  const several = data.logins.length > 1;
  const busy = create.isPending || rename.isPending || setDefault.isPending || remove.isPending;
  const failed = [create, rename, setDefault, remove].find((mutation) => mutation.isError)?.error?.message;

  const add = () => {
    const label = newLabel.trim();
    if (!label) return;
    create.mutate(label, { onSuccess: () => { setAdding(false); setNewLabel(''); } });
  };
  const commitRename = (login: LoginInfo) => {
    const label = renameDraft.trim();
    if (!label || label === login.label) { setRenaming(null); return; }
    rename.mutate({ id: login.id, label }, { onSuccess: () => setRenaming(null) });
  };

  const actions = (login: LoginInfo) => {
    if (renaming === login.id) {
      return (
        <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); commitRename(login); }}>
          <input
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setRenaming(null); }}
            maxLength={60}
            autoFocus
            aria-label="Login name"
            className={cn(SETTINGS_INPUT_CLASS, 'w-40')}
          />
          <Button size="sm" type="submit" disabled={busy}>Save</Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => setRenaming(null)}>Cancel</Button>
        </form>
      );
    }
    const reason = login.removalProblem;
    const reasonId = `login-remove-reason-${login.id}`;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setRenaming(login.id); setRenameDraft(login.label); }}>Rename</Button>
        {!login.default && <Button variant="ghost" size="sm" disabled={busy} onClick={() => setDefault.mutate(login.id)}>Make default</Button>}
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || reason !== null}
          title={reason ?? undefined}
          aria-describedby={reason ? reasonId : undefined}
          onClick={() => remove.mutate(login.id)}
        >
          Remove
        </Button>
      </div>
    );
  };

  return (
    <SettingsCard divided>
      {data.logins.map((login) => (
        <SettingsRow
          key={login.id}
          // Why Remove is off, said where it can be read without hovering.
          description={several && login.removalProblem ? <span id={`login-remove-reason-${login.id}`}>{login.removalProblem}</span> : undefined}
          label={
            <>
              <span className="flex flex-wrap items-baseline gap-1">
                {login.label}
                {several && login.default && <span className="text-ui font-normal text-(--color-v2-faint)"><span aria-hidden>· </span>Default</span>}
              </span>
              <AccountLines login={login} providers={providers} agents={agents} />
            </>
          }
        >
          {several ? actions(login) : null}
        </SettingsRow>
      ))}
      <SettingsRow
        label="Another subscription"
        description="A work account, for example. New agents and spaces start on the default login."
      >
        {adding ? (
          <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
            <input
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setAdding(false); }}
              placeholder="Name"
              maxLength={60}
              autoFocus
              aria-label="New login name"
              className={cn(SETTINGS_INPUT_CLASS, 'w-40')}
            />
            <Button size="sm" type="submit" disabled={busy || !newLabel.trim()}>Add</Button>
            <Button size="sm" type="button" variant="ghost" onClick={() => { setAdding(false); setNewLabel(''); }}>Cancel</Button>
          </form>
        ) : (
          <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
            <Plus aria-hidden />
            Add a login
          </Button>
        )}
      </SettingsRow>
      {failed && <p role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">{failed}</p>}
    </SettingsCard>
  );
}
