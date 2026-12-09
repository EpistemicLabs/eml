// A sign-in the host runs with an agent CLI, without a terminal (host:
// /api/providers/:id/sign-in, domain AgentSignIn). The user opens the sign-in
// page in a tab of their own; Claude Code's page ends with a code the user
// pastes here, Codex's page asks for the code shown here and finishes by
// itself. Settings › Agents (into an agent's own folders), Settings ›
// Subscriptions & APIs (a Claude Code subscription signed in once, `path`)
// and the first-run card use it.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';

import { Button, Input, LINK } from '@/shared/view/ui';

export type SignInAttempt = {
  id: string;
  state: 'waiting' | 'checking' | 'done' | 'failed' | 'cancelled';
  url: string;
  userCode: string | null;
  takesCode: boolean;
  error: string | null;
  /** A subscription's sign-in, once done: the name Claude Code's word on the token suggests; null for none. */
  suggestedName?: string | null;
};

// How often an open attempt is read again: it can end without this page (Codex
// finishing, Claude Code taking a sign-in in a browser on the host's computer).
const POLL_MS = 2500;

const ENDED = 'This sign-in ended. Start it again.';

/** The host's refusal, with its status and code: a 404 NOT_FOUND says the attempt is no longer open. */
class SignInRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null) {
    super(message);
  }
}

async function call(path: string, init?: RequestInit): Promise<SignInAttempt> {
  const response = await fetch(path, init);
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new SignInRequestError(body?.error?.message ?? `Request failed (${response.status})`, response.status, body?.error?.code ?? null);
  return body as SignInAttempt;
}

/** The host no longer knows the attempt: it ended (replaced, open too long, the host restarted). */
const isGone = (error: unknown): boolean => error instanceof SignInRequestError && error.status === 404 && error.code === 'NOT_FOUND';

/**
 * The query that says whose sign-in it is: the agent's (its own folders), the sign-ins a space without an agent of its
 * own runs on (`login`), else the open space's (the first run's).
 */
const signInPath = (path: string, agent?: string, subscription?: string): string => {
  const query = agent ? `agent=${encodeURIComponent(agent)}` : '';
  const account = subscription ? `&subscription=${encodeURIComponent(subscription)}` : '';
  return query ? `${path}${path.includes('?') ? '&' : '?'}${query}${account}` : path;
};

const post = (body?: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export default function AgentSignIn({
  provider,
  label = 'Sign in',
  disabled = false,
  onDone,
  wide = false,
  agent,
  quiet = false,
  path,
  onOpenChange,
  subscription,
  ariaLabel,
  onProblem,
}: {
  provider: 'claude' | 'codex';
  label?: string;
  disabled?: boolean;
  /** The sign-in is stored (a subscription's: its token is held for a name): read the status again. */
  onDone: (attempt: SignInAttempt) => void;
  /** The start button takes the full width (the first-run card). */
  wide?: boolean;
  /** The agent to sign in, into its own folders (Settings › Agents); without it the open space's agent (the first run). */
  agent?: string;
  /** An outlined start button, where several sign-ins share a view and none is its one main action. */
  quiet?: boolean;
  /** The host's route for the attempt, in place of the provider's own sign-in (a subscription's sign-in). */
  path?: string;
  /** Whether a sign-in is open (its own Cancel shows), so the view around it can leave out one of its own. */
  onOpenChange?: (open: boolean) => void;
  subscription?: string;
  /** The start button's name for screen readers, where its label alone does not say what it signs in. */
  ariaLabel?: string;
  /** What went wrong, for the view around it to say under its own line; given, none is shown beside the button. */
  onProblem?: (problem: string | null) => void;
}) {
  const base = path ?? `/api/providers/${provider}/sign-in`;
  const target = (path: string) => signInPath(path, agent, subscription);
  const [attempt, setAttempt] = useState<SignInAttempt | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const qc = useQueryClient();
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  const open = attempt !== null && (attempt.state === 'waiting' || attempt.state === 'checking');
  const openRef = useRef(onOpenChange);
  openRef.current = onOpenChange;
  useEffect(() => { openRef.current?.(open); }, [open]);
  // An attempt still open when the view goes away (its Back or Cancel) is ended, as the user's Cancel ends it.
  const openAttempt = useRef<string | null>(null);
  openAttempt.current = open && attempt ? target(`${base}/${attempt.id}`) : null;
  useEffect(() => () => {
    if (openAttempt.current) void fetch(openAttempt.current, { method: 'DELETE' }).catch(() => {});
  }, []);

  // The open attempt ended without the user (a 404 for it): shown as ended, with the reason the host gave, if any.
  const ended = (id: string) => setAttempt((now) => (now?.id === id && (now.state === 'waiting' || now.state === 'checking') ? { ...now, state: 'cancelled' } : now));

  useEffect(() => {
    if (!attempt || attempt.state !== 'waiting') return;
    const timer = window.setInterval(() => {
      call(signInPath(`${base}/${attempt.id}`, agent, subscription))
        .then((next) => { if (next.state !== 'waiting') setAttempt((now) => (now?.id === next.id && now.state === 'waiting' ? next : now)); })
        // The host is away for a moment: the next read tells.
        .catch((e: unknown) => { if (isGone(e)) ended(attempt.id); });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [attempt, base, agent, subscription]);

  useEffect(() => {
    if (attempt?.state !== 'done') return;
    // Every place that shows whether a provider is signed in (the host forgot its cached answer).
    void qc.invalidateQueries({ queryKey: ['agent-providers'] });
    void qc.invalidateQueries({ queryKey: ['subscriptions'] });
    doneRef.current(attempt);
  }, [attempt, qc]);

  const run = async (request: () => Promise<SignInAttempt>, id?: string) => {
    setBusy(true);
    setError(null);
    try {
      setAttempt(await request());
    } catch (e) {
      if (id && isGone(e)) ended(id);
      else setError((e as Error).message || 'The cockpit host is not reachable.');
    } finally {
      setBusy(false);
    }
  };

  const start = () => { setCode(''); setCopied(false); void run(() => call(target(base), post())); };
  const submit = () => { if (attempt) void run(() => call(target(`${base}/${attempt.id}/code`), post({ code })), attempt.id).then(() => setCode('')); };
  const cancel = () => {
    if (!attempt) return;
    void fetch(target(`${base}/${attempt.id}`), { method: 'DELETE' }).catch(() => {});
    setAttempt(null);
    setCode('');
    setError(null);
  };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(true); } catch { setCopied(false); }
  };

  const failed = attempt?.state === 'failed' ? attempt.error ?? 'The sign-in did not finish.'
    : attempt?.state === 'cancelled' ? attempt.error ?? ENDED
      : null;
  const problem = open ? error : failed ?? error;
  const problemRef = useRef(onProblem);
  problemRef.current = onProblem;
  useEffect(() => { problemRef.current?.(problem); }, [problem]);
  const shown = onProblem ? null : problem;

  if (attempt?.state === 'done') return <p className="text-body text-muted-foreground">Signed in.</p>;

  if (!open) {
    // The user's own Cancel clears the attempt; one still here as cancelled ended without them.
    return (
      <div className="space-y-2">
        <Button size={wide ? 'default' : 'sm'} variant={quiet ? 'outline' : undefined} className={wide ? 'w-full' : undefined} disabled={busy || disabled} onClick={start} aria-label={!busy && !failed ? ariaLabel : undefined}>
          {busy ? 'Starting…' : failed ? 'Try again' : label}
        </Button>
        {shown && <p className="text-body text-stopped-ink">{shown}</p>}
      </div>
    );
  }

  const page = (
    <a href={attempt.url} target="_blank" rel="noreferrer" className={`${LINK} inline-flex items-center gap-1`}>
      Open the sign-in page <ExternalLink aria-hidden className="size-3.5" />
    </a>
  );

  return (
    <div className="space-y-3 text-body">
      {attempt.takesCode ? (
        <>
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>{page}</li>
            <li>Sign in there. The page then shows a code: copy it.</li>
            <li>Paste the code here.</li>
          </ol>
          <form className="flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (code.trim()) submit(); }}>
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label="Code from the sign-in page"
              placeholder="Code from the sign-in page"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              disabled={attempt.state === 'checking'}
              className="flex-1 font-code text-ui"
            />
            <Button type="submit" size="sm" disabled={busy || !code.trim() || attempt.state === 'checking'}>
              {attempt.state === 'checking' ? 'Checking…' : 'Finish'}
            </Button>
          </form>
        </>
      ) : (
        <>
          <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
            <li>{page}</li>
            <li>Sign in there and enter this code when the page asks for it:</li>
          </ol>
          <div className="flex items-center gap-2 pl-5">
            <span className="rounded-md border border-border bg-card px-3 py-1 font-code text-heading tracking-wider text-foreground">{attempt.userCode}</span>
            <Button size="sm" variant="ghost" onClick={() => void copy(attempt.userCode ?? '')}>{copied ? 'Copied' : 'Copy'}</Button>
          </div>
          <p className="text-muted-foreground">This finishes by itself once you have signed in on that page.</p>
        </>
      )}
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" onClick={cancel} disabled={attempt.state === 'checking'}>Cancel</Button>
      </div>
      {shown && <p className="text-stopped-ink">{shown}</p>}
    </div>
  );
}
