// Settings › Account: your EML account (sign-in by email and a mailed code, the
// team-brain beta), who you are in this cockpit — the home's human, the same
// in every space (GET /api/agents; decision person-lives-in-the-home) — and
// your plan. Everyone runs the free open-source build from GitHub; Team is in
// a closed beta, Pro is announced. Changing the name comes later.
import { useState } from 'react';

import { Button } from '@/shared/view/ui';
import { SETTINGS_BUTTON_CLASS, SETTINGS_INPUT_CLASS } from '../../constants/constants';

import { useAccount, type AccountStatus } from '../../hooks/useAccount';
import { useAgents } from '../../hooks/useAgents';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';

const button = SETTINGS_BUTTON_CLASS;
const input = SETTINGS_INPUT_CLASS;

export default function AccountTab() {
  const { handle, name, loaded, failed } = useAgents();
  const fallback = failed ? 'unavailable' : '…';
  const account = useAccount();
  const beta = account.status?.signedIn === true && account.status.beta;

  return (
    <div className="flex flex-col gap-7">
      <SettingsSection
        title="EML account"
        description="Shared spaces need an EML account. Sign in with your email; the code arrives by mail."
      >
        <AccountCard account={account} />
      </SettingsSection>

      <SettingsSection title="You">
        <SettingsCard divided>
          <SettingsRow label="Name" description="How your agent knows you" inline>
            <span className="text-body text-muted-foreground">{loaded ? name ?? '—' : fallback}</span>
          </SettingsRow>
          <SettingsRow label="Writes as" description="The handle stamped on every engram your sessions write" inline>
            <Mono>{loaded ? handle ?? '—' : fallback}</Mono>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Plan">
        <SettingsCard divided>
          <SettingsRow label="Free" description="Open source, from GitHub." inline>
            <PlanState>Current</PlanState>
          </SettingsRow>
          <SettingsRow label="Pro" inline>
            <PlanState>Coming soon</PlanState>
          </SettingsRow>
          <SettingsRow label="Team" description={beta ? 'Your account is in the closed beta.' : undefined} inline>
            <PlanState>{beta ? 'Beta' : 'Coming soon'}</PlanState>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </div>
  );
}

/** Sign-in by email and code, or the signed-in account with sign-out. The cockpit's sign-in screen (AccountGate) shows it too. */
export function AccountCard({ account, stacked }: { account: ReturnType<typeof useAccount>; stacked?: boolean }) {
  const { status, failed, step, busy, error, refresh, sendCode, signIn, signOut, restart } = account;
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');

  if (failed) {
    return (
      <SettingsCard divided>
        <div role="alert" className="py-2.5 text-ui leading-4.5 text-stopped-ink">
          The cockpit could not read your account. Check that the cockpit is running, then try again.
        </div>
        <div className="flex justify-end py-2.5">
          <Button variant="outline" size="sm" onClick={() => void refresh()}>Try again</Button>
        </div>
      </SettingsCard>
    );
  }
  if (!status) {
    return (
      <SettingsCard>
        <div className="py-2.5 text-ui leading-4.5 text-(--color-v2-faint)">…</div>
      </SettingsCard>
    );
  }

  if (status.signedIn) {
    return (
      <SettingsCard divided>
        <SettingsRow
          label={`Signed in as ${status.email}`}
          description={signedInDescription(status)}
          stacked={stacked}
        >
          <button type="button" className={button} disabled={busy} onClick={() => void signOut()}>
            Sign out
          </button>
        </SettingsRow>
        {error && <Problem>{error}</Problem>}
      </SettingsCard>
    );
  }

  return (
    <SettingsCard divided>
      {step === 'email' ? (
        <SettingsRow label="Sign in" description="Enter the email of your EML account. We mail you a code." stacked={stacked}>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void sendCode(email);
            }}
          >
            <input
              type="email"
              autoComplete="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={`w-52 ${input}`}
            />
            <button type="submit" className={button} disabled={busy || !email.trim()}>
              {busy ? 'Sending…' : 'Send code'}
            </button>
          </form>
        </SettingsRow>
      ) : (
        <SettingsRow label="Enter the code" description={`We sent a 6-digit code to ${email.trim()}. It is valid for 24 hours.`} stacked={stacked}>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void signIn(code).then(() => setCode(''));
            }}
          >
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="123456"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={`w-28 font-code ${input}`}
            />
            <button type="submit" className={button} disabled={busy || code.replace(/\s/g, '').length !== 6}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
            <button type="button" className={button} disabled={busy} onClick={restart}>
              Use another email
            </button>
          </form>
        </SettingsRow>
      )}
      {error && <Problem>{error}</Problem>}
    </SettingsCard>
  );
}

function signedInDescription(status: Extract<AccountStatus, { signedIn: true }>): string | undefined {
  if (status.service === 'unavailable') return 'The account service cannot be reached right now. You stay signed in.';
  return status.beta ? undefined : 'Not in the team-brain beta yet.';
}

function Problem({ children }: { children: React.ReactNode }) {
  return <div className="py-2.5 text-ui leading-4.5 text-stopped-ink">{children}</div>;
}

/** Where a plan stands, in plain words on the right. */
function PlanState({ children }: { children: React.ReactNode }) {
  return <span className="text-body text-muted-foreground">{children}</span>;
}

function Mono({ children }: { children: React.ReactNode }) {
  return <span className="block font-code text-ui text-foreground">{children}</span>;
}
