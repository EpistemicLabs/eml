import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import AgentSignIn from "@/components/sign-in/AgentSignIn";
import { setTopView } from "@/stores/useTopViewStore";
import { Input, PRIMARY } from "@/shared/view/ui";

/**
 * First-run setup (host: setup.ts). While the home has no brain, the host
 * serves only the first run: an installed cockpit asks for the EML account
 * first (AccountGate), then this screen, where the user names themselves and
 * their agent; the host provisions the brain with those names and hands its
 * port over to the real cockpit; this page waits for it and reloads into the
 * app, which asks to connect Claude (FirstRunSignIn).
 */

type SetupState = "checking" | "needed" | "ready";

/** GET /api/setup: `account` says whether the first run has the account step (an installed cockpit). */
type SetupStatus = { needed?: boolean; signIn?: boolean; account?: boolean };

/**
 * The first run's steps: the EML account (only an installed cockpit has it, account-gate.ts), the two names, then
 * connecting Claude. The label each screen shows.
 */
export function stepLabel(step: "account" | "names" | "connect", account: boolean): string {
  const steps = account ? ["account", "names", "connect"] : ["names", "connect"];
  return `Step ${steps.indexOf(step) + 1} of ${steps.length}`;
}

/** GET /api/setup; a refusal (a host still starting, a locked one) throws, so no answer is taken for "nothing to do". */
export async function setupStatus(): Promise<SetupStatus> {
  const response = await fetch("/api/setup");
  if (!response.ok) throw new Error(`setup status: ${response.status}`);
  return (await response.json()) as SetupStatus;
}

/** How long the sign-in card waits before it asks a host that did not answer again. */
const SETUP_RETRY_MS = 2000;

async function setupNeeded(): Promise<boolean> {
  return (await setupStatus()).needed === true;
}

/** What the card signs in for (POST /api/setup/sign-in): the agent and its browser subscription, or nothing left to do. */
type SignInTarget = { agent: string; subscription: string } | { signedIn: true };

/**
 * The agent and the browser subscription of its own the card signs it in for, once `active`: the host makes the
 * subscription and the agent's account folder for it, or hands back the one an earlier try left. `retry` asks again
 * after a refusal.
 */
function useSignInTarget(active: boolean): { target: SignInTarget | null; failed: string | null; retry: () => void } {
  const [target, setTarget] = useState<SignInTarget | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    void (async () => {
      try {
        const response = await fetch("/api/setup/sign-in", { method: "POST" });
        const body = (await response.json().catch(() => null)) as (SignInTarget & { error?: { message?: string } }) | null;
        if (stopped) return;
        if (!response.ok || !body) throw new Error(body?.error?.message ?? `The sign-in could not start (${response.status}).`);
        setTarget(body);
      } catch (err) {
        if (!stopped) setFailed((err as Error).message || "The cockpit host is not reachable.");
      }
    })();
    return () => { stopped = true; };
  }, [active, round]);
  return { target, failed, retry: () => { setFailed(null); setRound((n) => n + 1); } };
}

/**
 * The last step of the first run, in the real cockpit: right after the setup Claude
 * is not signed in yet (GET /api/setup → signIn). The card runs Claude Code's
 * own sign-in right here (AgentSignIn: a link, then the code the page shows),
 * for a browser subscription of the agent's own (its account folder, never its
 * main one). The host names the subscription from the account, runs the main
 * space on it and opens the getting-started session once the sign-in is done
 * (onboarding.ts). The card is the only way on: no shortcut past the
 * onboarding (the setup-token stays in Settings › Subscriptions & APIs for later).
 */
export function FirstRunSignIn() {
  const [open, setOpen] = useState(false);
  const [account, setAccount] = useState(false);
  const { runtime, retry, failures } = useClaudeRuntime(open);
  const ready = runtime.version !== null;
  const signIn = useSignInTarget(open && ready);
  const signedInAlready = signIn.target !== null && "signedIn" in signIn.target;

  useEffect(() => { if (signedInAlready) setOpen(false); }, [signedInAlready]);

  // Asked until the host answers: right after the setup the page reloads into a host that may still be starting, and
  // one lost answer must not leave a new user without the card.
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ask = () => {
      setupStatus()
        .then((status) => {
          if (stopped) return;
          setAccount(status.account === true);
          // The first run goes on in a desk: the getting-started session opens there once Claude is signed in.
          if (status.signIn) { setTopView("desks"); setOpen(true); }
        })
        .catch(() => { if (!stopped) timer = setTimeout(ask, SETUP_RETRY_MS); });
    };
    ask();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, []);

  if (!open) return null;
  const target = signIn.target && "agent" in signIn.target ? signIn.target : null;

  return (
    <div className="animate-fade-in fixed inset-0 z-(--z-modal) flex items-center justify-center bg-(--scrim) p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="first-run-sign-in" className="glass-thick w-full max-w-sm space-y-5 rounded-3xl p-6 shadow-modal">
        <div className="space-y-1.5">
          <p className="text-caption text-muted-foreground">{stepLabel("connect", account)}</p>
          <h1 id="first-run-sign-in" className="text-heading font-semibold">Connect Claude</h1>
          <p className="text-ui text-muted-foreground">
            Your agent runs on Claude Code with your Claude subscription. Sign in on Claude's page and bring back the
            code it shows. Once you're signed in, your agent starts and takes you through the rest.
          </p>
        </div>
        <p className="text-ui text-muted-foreground">We recommend Claude Opus 5.5 or newer.</p>
        <p className="text-caption text-muted-foreground">
          The sign-in belongs to this cockpit only; a Claude Code you already use on this computer is not touched.
          Codex and more subscriptions can be added later in Settings › Subscriptions & APIs.
        </p>
        {!ready && (
          <p className="text-ui text-muted-foreground">
            {runtime.failed
              ? `The download failed: ${runtime.failed}`
              : "A one-time download of Claude Code into the cockpit, usually under a minute."}
          </p>
        )}
        {runtime.failed && failures >= 2 && (
          <div className="space-y-1.5 text-caption text-muted-foreground">
            <p>
              It keeps failing. The download comes from Anthropic's servers — check the internet connection, and a
              proxy or firewall that might block it.
            </p>
            <p>
              If that's not it, please{" "}
              <a href={ISSUES_URL} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-2 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-(--focus-offset) focus-visible:outline-ring">
                report the problem
              </a>{" "}
              with the error above and the host log (<code className="font-code">host.log</code> in the cockpit home,
              by default <code className="font-code">~/.eml-cockpit</code>).
            </p>
          </div>
        )}
        {runtime.failed ? (
          <button
            type="button"
            onClick={() => void retry()}
            autoFocus
            className={cn(PRIMARY, 'w-full')}
          >
            Try again
          </button>
        ) : ready && signIn.failed ? (
          <div className="space-y-2">
            <p role="alert" className="text-ui text-stopped-ink">{signIn.failed}</p>
            <button type="button" onClick={signIn.retry} className={cn(PRIMARY, 'w-full')}>
              Try again
            </button>
          </div>
        ) : ready && target ? (
          <AgentSignIn provider="claude" label="Sign in to Claude" wide agent={target.agent} subscription={target.subscription} onDone={() => setOpen(false)} />
        ) : ready ? (
          <button type="button" disabled className={cn(PRIMARY, 'w-full')}>
            Preparing the sign-in…
          </button>
        ) : (
          <button type="button" disabled className={cn(PRIMARY, 'w-full')}>
            Downloading Claude Code to the cockpit…
          </button>
        )}
      </div>
    </div>
  );
}

type ClaudeRuntime = { version: string | null; failed: string | null };

const ISSUES_URL = "https://github.com/EpistemicLabs/eml/issues";

/**
 * The cockpit's own Claude Code, which a fresh home downloads at the first
 * start: a sign-in before it is installed would end in "not set up yet".
 * Polls /api/providers while `active` until a version is there; `retry`
 * starts a failed download again.
 */
function useClaudeRuntime(active: boolean): { runtime: ClaudeRuntime; retry: () => Promise<void>; failures: number } {
  const [runtime, setRuntime] = useState<ClaudeRuntime>({ version: null, failed: null });
  // Failed attempts seen: the first download plus every Try again that failed.
  const [failures, setFailures] = useState(0);
  // Results older than the last Try again belong to the attempt before it.
  const retriedAt = useRef(0);
  const lastFailureAt = useRef<string | null>(null);
  useEffect(() => {
    if (!active || runtime.version) return;
    let stopped = false;
    const check = async () => {
      try {
        const body = (await (await fetch("/api/providers")).json()) as {
          providers?: Array<{ id: string; version: string | null; runtime?: { lastResult?: { at?: string; outcome?: string; error?: string } | null } }>;
        };
        const claude = body.providers?.find((provider) => provider.id === "claude");
        if (stopped || !claude) return;
        const last = claude.runtime?.lastResult;
        // Only a failed first download blocks; a failed update keeps the old version.
        const current = last?.at !== undefined && Date.parse(last.at) >= retriedAt.current;
        const failed = !claude.version && current && last?.outcome === "failed" ? last.error ?? "unknown error" : null;
        if (failed && last?.at !== lastFailureAt.current) {
          lastFailureAt.current = last?.at ?? null;
          setFailures((n) => n + 1);
        }
        setRuntime({ version: claude.version, failed });
      } catch { /* host busy — next round */ }
    };
    void check();
    const timer = setInterval(() => void check(), 2000);
    return () => { stopped = true; clearInterval(timer); };
  }, [active, runtime.version]);

  // A failed download: run the runtime check again (Settings › About ›
  // Check now does the same); polling picks up the outcome.
  const retry = async () => {
    retriedAt.current = Date.now();
    setRuntime({ version: null, failed: null });
    await fetch("/api/providers/claude/runtime/check", { method: "POST" }).catch(() => undefined);
  };
  return { runtime, retry, failures };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until the real host answers (the setup server is gone), then reload. */
async function reloadWhenHostIsUp(): Promise<void> {
  for (;;) {
    await sleep(500);
    try {
      if (!(await setupNeeded())) break;
    } catch { /* port is changing hands */ }
  }
  window.location.reload();
}

export function FirstRunGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SetupState>("checking");
  const [account, setAccount] = useState(false);
  useEffect(() => {
    setupStatus()
      .then((status) => { setAccount(status.account === true); setState(status.needed === true ? "needed" : "ready"); })
      .catch(() => setState("ready"));
  }, []);
  if (state === "checking") return null;
  if (state === "needed") return <FirstRun account={account} />;
  return <>{children}</>;
}

function FirstRun({ account }: { account: boolean }) {
  const [userName, setUserName] = useState("");
  const [agentName, setAgentName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const response = await fetch("/api/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userName, agentName }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(body.error?.message ?? `Setup failed (${response.status})`);
      }
      await reloadWhenHostIsUp();
    } catch (err) {
      setError((err as Error).message);
      setSubmitting(false);
    }
  };

  // Two names and nothing else (Dominik, onboarding test round 3); the card is the Connect card's, so the first run
  // reads as one flow.
  return (
    <div className="flex min-h-full items-center justify-center bg-background px-4 py-10">
      <form onSubmit={submit} className="glass-thick w-full max-w-sm space-y-5 rounded-3xl p-6 shadow-modal">
        <div className="space-y-1.5">
          <p className="text-caption text-muted-foreground">{stepLabel("names", account)}</p>
          <h1 className="text-heading font-semibold">Welcome to EML</h1>
        </div>
        <label className="block space-y-1.5">
          <span className="text-ui font-medium text-foreground">Give your agent a name</span>
          <Input value={agentName} onChange={(e) => setAgentName(e.target.value)} placeholder="e.g. Juno" autoFocus maxLength={60} disabled={submitting} />
        </label>
        <label className="block space-y-1.5">
          <span className="text-ui font-medium text-foreground">Your name</span>
          <Input value={userName} onChange={(e) => setUserName(e.target.value)} maxLength={60} disabled={submitting} />
        </label>
        {error && <p role="alert" className="text-ui text-stopped-ink">{error}</p>}
        <button
          type="submit"
          disabled={submitting || !userName.trim() || !agentName.trim()}
          className={cn(PRIMARY, 'w-full')}
        >
          {submitting ? "Setting up…" : "Continue"}
        </button>
      </form>
    </div>
  );
}
