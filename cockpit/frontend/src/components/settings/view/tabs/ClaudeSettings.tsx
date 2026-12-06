// Settings › Models › Claude Code, in the order every provider uses: sign-in,
// permissions, version, then the advanced setup-token. Sign-in default: the regular Claude Code sign-in, which the host
// runs here without a terminal (AgentSignIn) and Claude Code keeps in the
// config dir of the active space's sessions. The setup-token is for runtimes without a
// browser; it goes to the host once (PUT /api/agents/login) and is never read
// back — only a short prefix.
import { useCallback, useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';

import type { AgentProviderInfo } from '@/lib/providers';
import { cn } from '@/lib/utils';
import { Button, FOCUS, Input, Switch } from '@/shared/view/ui';
import { api } from '@/utils/api';
import AgentSignIn from '@/components/sign-in/AgentSignIn';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import RuntimeRows from './RuntimeRows';

type LoginMode = 'login' | 'token';
type PermissionMode = 'auto' | 'bypassPermissions';
type Account = { loggedIn: boolean; authMethod: string | null; subscriptionType: string | null; email: string | null };
type LoginStatus = {
  mode: LoginMode;
  /** The sessions sign in through their own folder (an added login or the space's own agent); the setup-token does not apply. Missing from an older host. */
  ownLogin?: boolean;
  permissionMode: PermissionMode;
  /** Sessions of this login get Claude in Chrome. Missing from an older host. */
  chrome?: boolean;
  token: { set: boolean; prefix: string | null };
  account: Account | null;
};

function accountLabel(status: LoginStatus | null): string {
  if (!status) return 'Checking…';
  const account = status.account;
  if (!account) return 'Unknown — Claude Code did not report a status.';
  if (!account.loggedIn) return 'Not signed in yet.';
  const plan = account.subscriptionType ? `Claude ${account.subscriptionType[0].toUpperCase()}${account.subscriptionType.slice(1)}` : null;
  const via = account.authMethod === 'oauth_token' ? 'setup-token' : account.authMethod;
  return [account.email, plan, via ? `via ${via}` : null].filter(Boolean).join(' · ') || 'Signed in.';
}

/** `login`: the login these settings act on; without it the open space's. */
export default function ClaudeSettings({ claude, login }: { claude: AgentProviderInfo; login?: string }) {
  const [status, setStatus] = useState<LoginStatus | null>(null);
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const load = useCallback(async (refresh = false) => {
    try {
      const response = await api.claudeLogin(refresh, login);
      if (response.ok) setStatus((await response.json()) as LoginStatus);
    } catch {
      setStatus(null);
    }
  }, [login]);

  useEffect(() => { void load(); }, [load]);

  const run = async (request: () => Promise<Response>, onOk?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      const response = await request();
      const body = await response.json();
      if (!response.ok) {
        setError(body?.error?.message ?? `Could not save (HTTP ${response.status})`);
        return;
      }
      setStatus(body as LoginStatus);
      onOk?.();
    } catch {
      setError('The cockpit host is not reachable.');
    } finally {
      setBusy(false);
    }
  };

  const saveToken = () => run(() => api.setClaudeLogin(token, login), () => { setToken(''); setEditing(false); });
  const removeToken = () => run(() => api.clearClaudeLogin(login));
  const setMode = (mode: LoginMode) => run(() => api.setLoginMode(mode, login));
  const setPermissionMode = (mode: PermissionMode) => run(() => api.setPermissionMode(mode, login));
  const setChrome = (on: boolean) => run(() => api.setClaudeChrome(on, login));
  const bypass = status?.permissionMode === 'bypassPermissions';

  // The setup-token signs in the home login's sessions only, never an added login or a space's own agent.
  const tokenMode = status?.mode === 'token' && status.ownLogin !== true;
  // The switch itself is the cockpit's, whichever space is active.
  const tokenModeOn = status?.mode === 'token';
  const showTokenForm = editing || status?.token.set === false;
  // A token in use keeps the advanced part open — it decides how sessions sign in.
  const showAdvanced = advancedOpen || tokenModeOn;

  return (
    <div className="flex flex-col gap-7">
      <SettingsSection
        title="Sign-in"
        description="Sessions run on your Claude subscription. The sign-in belongs to this cockpit only — your own Claude Code setup is not touched."
      >
        <SettingsCard divided>
          <SettingsRow
            label={tokenMode ? 'Signed in via setup-token' : 'Claude Code login'}
            description={accountLabel(status)}
            inline
          >
            <Button variant="ghost" size="sm" onClick={() => void load(true)} disabled={busy}>
              Refresh
            </Button>
          </SettingsRow>
          {!tokenMode && status?.account?.loggedIn !== true && (
            <div className="space-y-3 py-2.5">
              <p className="text-ui leading-4.5 text-(--color-v2-faint)">
                {claude.version
                  ? status?.ownLogin
                    ? "Sign in to Claude for this space's agent: it keeps a login of its own."
                    : 'Sign in to Claude with your subscription.'
                  : 'Claude Code is not set up yet — see Version below.'}
              </p>
              <AgentSignIn provider="claude" label="Sign in to Claude" login={login} disabled={busy || !claude.version} onDone={() => void load(true)} />
            </div>
          )}
          {error && !showAdvanced && <p className="py-2.5 text-ui leading-4.5 text-stopped-ink">{error}</p>}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="Permissions"
        description="How much a Claude Code session may do without asking. Applies to sessions started from now on."
      >
        <SettingsCard divided>
          <SettingsRow
            inline
            label="Ask before risky actions (auto mode)"
            description={
              bypass
                ? 'Off — your sessions never ask, they run every command and edit directly. Only for throwaway work.'
                : 'On (recommended) — Claude Code approves what it judges safe and asks before risky actions; the session then shows as waiting.'
            }
          >
            <Switch
              checked={!bypass}
              onChange={(checked: boolean) => void setPermissionMode(checked ? 'auto' : 'bypassPermissions')}
              ariaLabel="Ask before risky actions"
              disabled={busy || status === null}
            />
          </SettingsRow>
          <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">
            Worker sessions opened by another session always run in auto mode — nobody is watching them.
          </div>
          {status?.ownLogin !== true && (
            <SettingsRow
              inline
              label="Claude in Chrome"
              description="Sessions, scheduled runs and workers included, can use your Chrome: every site it is signed in to on the connected browser."
            >
              <Switch
                checked={status?.chrome === true}
                onChange={(checked: boolean) => void setChrome(checked)}
                ariaLabel="Claude in Chrome"
                disabled={busy || status?.chrome === undefined}
              />
            </SettingsRow>
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title="Version"
        description="The cockpit runs its own Claude Code, separate from any Claude Code installed on this computer. Updates apply to new sessions; running sessions keep their version."
      >
        <SettingsCard divided>
          <RuntimeRows provider={claude} />
        </SettingsCard>
      </SettingsSection>

      <div className="flex flex-col gap-3">
        <button
          type="button"
          onClick={() => setAdvancedOpen((open) => !open)}
          disabled={tokenModeOn}
          aria-expanded={showAdvanced}
          className={cn('flex min-h-(--target-comfortable) w-full items-center gap-2 border-y border-border text-left text-body font-medium text-foreground disabled:cursor-default', FOCUS)}
        >
          <ChevronRight aria-hidden className={cn('size-3.5 flex-shrink-0 text-(--color-v2-faint) transition-transform duration-(--duration-fast)', showAdvanced && 'rotate-90')} />
          Advanced: setup-token
          <span className="ml-auto text-ui font-normal text-(--color-v2-faint) max-md:hidden">for runtimes without a browser</span>
        </button>
        {showAdvanced && (
          <>
            <p className="text-ui leading-4.5 text-(--color-v2-faint)">
              A long-lived token from <code className="font-code text-ui text-foreground">claude setup-token</code> for
              runtimes without a browser (servers, tests). Also billed to your subscription, but Claude Code then shows
              “Claude API” and its default model.
            </p>
            <SettingsCard divided>
              <SettingsRow
                label="Use the token for sessions"
                description={tokenModeOn ? 'On — new sessions use the setup-token instead of the login.' : 'Off — new sessions use the Claude Code login.'}
                inline
              >
                <Switch
                  checked={tokenModeOn}
                  onChange={(checked: boolean) => void setMode(checked ? 'token' : 'login')}
                  ariaLabel="Use the setup-token for sessions"
                  disabled={busy || (!tokenModeOn && !status?.token.set)}
                />
              </SettingsRow>

              <SettingsRow
                label="Token"
                description={status?.token.set ? 'Stored in the cockpit home (owner-only), never shown again.' : 'None stored.'}
              >
                {status?.token.set ? (
                  <div className="flex items-center gap-2">
                    <span className="font-code text-ui text-foreground">{status.token.prefix}</span>
                    {!editing && (
                      <Button variant="ghost" size="sm" onClick={() => setEditing(true)} disabled={busy}>
                        Replace
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => void removeToken()} disabled={busy}>
                      Remove
                    </Button>
                  </div>
                ) : (
                  <span className="text-body text-muted-foreground">None</span>
                )}
              </SettingsRow>

              {showTokenForm && (
                <div className="space-y-3 py-2.5">
                  <p className="text-ui leading-4.5 text-(--color-v2-faint)">
                    Run <code className="font-code text-ui text-foreground">claude setup-token</code> in a terminal, sign in,
                    and paste the token it prints (it starts with <code className="font-code text-ui text-foreground">sk-ant-oat</code>).
                  </p>
                  <form
                    className="flex items-center gap-2"
                    onSubmit={(event) => { event.preventDefault(); if (token.trim()) void saveToken(); }}
                  >
                    <Input
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="sk-ant-oat…"
                      value={token}
                      onChange={(event) => setToken(event.target.value)}
                      className="flex-1 font-code text-ui"
                    />
                    <Button type="submit" size="sm" disabled={busy || !token.trim()}>
                      Save
                    </Button>
                    {editing && status?.token.set && (
                      <Button type="button" variant="ghost" size="sm" onClick={() => { setEditing(false); setToken(''); setError(null); }}>
                        Cancel
                      </Button>
                    )}
                  </form>
                </div>
              )}
              {error && <p className="py-2.5 text-ui leading-4.5 text-stopped-ink">{error}</p>}
            </SettingsCard>
          </>
        )}
      </div>
    </div>
  );
}
