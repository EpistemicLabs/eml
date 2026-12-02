// Settings › Models › Logins: the subscriptions this cockpit keeps, one sign-in
// per agent CLI each. With one login it only says who is signed in and offers
// another; with several, each can be renamed, made the default for new spaces
// or removed once no space uses it.
import { useState } from 'react';
import { Plus } from 'lucide-react';

import type { AgentProviderInfo } from '@/lib/providers';
import { accountLine, removalReason, useCreateLogin, useLogins, useRemoveLogin, useRenameLogin, useSetDefaultLogin, type LoginInfo } from '@/lib/logins';
import { cn } from '@/lib/utils';
import { Button, Chip } from '@/shared/view/ui';
import { useSpaces } from '@/stores/useSpaceStore';
import { SETTINGS_INPUT_CLASS } from '../../constants/constants';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';

function AccountLines({ login, providers }: { login: LoginInfo; providers: AgentProviderInfo[] }) {
  return (
    <ul className="mt-0.5 font-normal text-muted-foreground">
      {providers.filter((provider) => provider.id in login.providers).map((provider) => (
        <li key={provider.id}>{provider.label}: {accountLine(login.providers[provider.id])}</li>
      ))}
    </ul>
  );
}

export default function LoginsCard({ providers }: { providers: AgentProviderInfo[] }) {
  const { data } = useLogins();
  const spaces = useSpaces();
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
  const spaceName = (id: string) => spaces.find((space) => space.id === id)?.name ?? id;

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
        </form>
      );
    }
    const reason = removalReason(login, spaceName);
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
        {reason && <span id={reasonId} className="sr-only">{reason}</span>}
      </div>
    );
  };

  return (
    <SettingsCard divided>
      {data.logins.map((login) => (
        <SettingsRow
          key={login.id}
          label={
            <>
              <span className="flex items-center gap-2">
                {login.label}
                {several && login.default && <Chip className="py-0.5">Default</Chip>}
              </span>
              <AccountLines login={login} providers={providers} />
            </>
          }
        >
          {several ? actions(login) : null}
        </SettingsRow>
      ))}
      <SettingsRow
        label="Another subscription"
        description="A work account, for example. New spaces use the default login."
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
      {failed && <p className="px-4 pb-4 text-body text-stopped-ink">{failed}</p>}
    </SettingsCard>
  );
}
