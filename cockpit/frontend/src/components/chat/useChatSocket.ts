import { useCallback, useEffect, useRef, useState } from 'react';

import * as paneStore from '@/stores/usePaneStore';
import { readSettings } from '@/components/settings/utils/settingsStorage';
import { chatInitFrame, clearChatStart, peekChatStart } from './chat-start';

import { receiveEvent, receiveHistory, refuseSentMessage, resetChat, resumePoint, setConnection, setProblem, setSwitching, setLimits, setTerminalBusy, setToolServerSignIn, setToolServers, showSentMessage, type SessionLimits, type WaitingSend } from './chat-store';
import type { SentFile } from './attachments';
import type { ChatEvent, LoggedEvent, ToolServer } from './chat-state';
import { heldBack, NOT_SENT, pointsOf, rewindResultOf, type Restored, type RewindPoint, type RewindResult } from './rewind';

// Reasons the host closes with on purpose: the session went elsewhere, so
// reconnecting would take it back.
const NO_RECONNECT = new Set(['superseded', 'deleted', 'timed out', 'archived', 'stopped']);
const RECONNECT_MAX_MS = 5_000;

export type PermissionReply =
  | { decision: 'allow' }
  | { decision: 'always' }
  /** `message`: why, for the agent; `interrupt`: stop the turn too. */
  | { decision: 'deny'; message?: string; interrupt?: boolean }
  | { decision: 'answer'; answers: Record<string, string> };

export type ToolServerAction = 'enable' | 'disable' | 'reconnect' | 'sign_in';

async function mintNonce(): Promise<string | null> {
  try {
    const res = await fetch('/api/chat', { method: 'POST' });
    if (!res.ok) return null;
    const body = await res.json() as { nonce?: unknown };
    return typeof body.nonce === 'string' ? body.nonce : null;
  } catch {
    return null;
  }
}

// How often a view waiting for the terminal asks again.
const BUSY_RETRY_MS = 3_000;

/** `spaceId` for a view outside the desks (the task panel); a pane's comes from its desk. */
/** The open chat socket of each session shown in a pane: controls outside the chat pane (the pane header) send through it. */
const senders = new Map<string, (frame: Record<string, unknown>) => boolean>();

/**
 * Rewinds and withdrawals waiting for the host's answer, per session, by opId. They outlive a pane that shows another
 * session (or closes): whichever view joins the session next asks them again under the same id, and the host answers
 * what it did. `held`: what the view took back itself when it asked, for when that answer can't be had; `again`: it was
 * asked again, so an answer that the host does not know the message means it forgot the ask.
 */
interface PendingChange {
  frame: Record<string, unknown>;
  held: Restored;
  again: boolean;
  resolve: (result: RewindResult) => void;
}
const pendingChanges = new Map<string, Map<string, PendingChange>>();
const pendingOf = (sessionId: string): Map<string, PendingChange> => {
  let pending = pendingChanges.get(sessionId);
  if (!pending) { pending = new Map(); pendingChanges.set(sessionId, pending); }
  return pending;
};

/** The user lifts the session's limits and it restarts; forJob: its job's future runs too. False when no chat view of it is open. */
export function liftLimits(sessionId: string, forJob: boolean): boolean {
  return senders.get(sessionId)?.({ type: 'restart', unlimited: true, forJob }) ?? false;
}

export function useChatSocket(paneId: string, projectId: string, sessionId: string, whenIdle = false, spaceId?: string | null) {
  const sendInitRef = useRef<((wait: boolean) => void) | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  // The host has this socket on the session: until then frames wait here, so a
  // message sent while the view connects or loads still goes out.
  const joinedRef = useRef(false);
  // What the host was last told of the message box: said again after a reconnect, which is a new client to it.
  const draftRef = useRef(false);
  const waitingRef = useRef<Array<Record<string, unknown>>>([]);
  // The files a waiting message shows with, by its id: its frame names them by upload id only.
  const waitingFiles = useRef(new Map<string, SentFile[]>());
  // The messages sent with images or files: a refusal of one asks for them again.
  const attachedSends = useRef(new Set<string>());
  // Reads waiting for the host's answer (rewind_points), by their id; a dropped connection ends them.
  const asks = useRef(new Map<string, { resolve: (answer: unknown) => void }>());
  // Bumped by "Reconnect": starts the effect over.
  const [attempt, setAttempt] = useState(0);
  // What waits belongs to the session it was written in: another session's view never sends it.
  const waitingFor = useRef(sessionId);
  useEffect(() => {
    if (waitingFor.current === sessionId) return;
    // What never went out goes back to its own chat's box, as a refused message does.
    for (const waiting of waitingRef.current) if (waiting.type === 'send') refuseSentMessage(waitingFor.current, waiting.id as string);
    waitingFor.current = sessionId;
    waitingRef.current = [];
    for (const ask of asks.current.values()) ask.resolve(null);
    asks.current.clear();
    waitingFiles.current.clear();
    attachedSends.current.clear();
  }, [sessionId]);

  useEffect(() => {
    // Set on cleanup, so StrictMode's double effect leaves one socket: every async
    // step checks it, and a socket still connecting closes once it is open.
    let disposed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let backoff = 500;
    let busyRetry: ReturnType<typeof setTimeout> | null = null;
    const clearBusy = () => {
      if (busyRetry) clearTimeout(busyRetry);
      busyRetry = null;
      setTerminalBusy(sessionId, null);
    };

    const connect = async () => {
      setConnection(sessionId, 'connecting');
      const nonce = await mintNonce();
      if (disposed) return;
      const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = nonce ? new WebSocket(`${scheme}//${window.location.host}/ws/chat?nonce=${encodeURIComponent(nonce)}`) : null;
      if (!socket) { schedule(); return; }
      socketRef.current = socket;
      joinedRef.current = false;
      const sendInit = (wait: boolean) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        const space = spaceId !== undefined ? spaceId : paneStore.getDeskOfPane(paneId)?.spaceId ?? null;
        socket.send(JSON.stringify(chatInitFrame({
          paneId, projectId, sessionId, spaceId: space, resume: resumePoint(sessionId), wait,
          greet: readSettings().greetOnStart,
          provider: paneStore.chatProviderOfPane(paneId),
          start: peekChatStart(sessionId),
          taskId: paneStore.getPane(paneId)?.taskId ?? null,
        })));
      };
      sendInitRef.current = (wait) => { clearBusy(); sendInit(wait); };

      socket.onopen = () => {
        if (disposed) { socket.close(); return; }
        backoff = 500;
        setConnection(sessionId, 'open');
        sendInit(whenIdle);
      };
      // The messages the view shows though they wait for the connection.
      const unsent = (): WaitingSend[] => waitingRef.current.flatMap((waiting) => (waiting.type === 'send'
        ? [{ id: waiting.id as string, text: waiting.text as string, files: waitingFiles.current.get(waiting.id as string) }]
        : []));
      socket.onmessage = (message) => {
        if (disposed || typeof message.data !== 'string') return;
        const frame = JSON.parse(message.data) as { type: string; state?: 'working' | 'waiting'; seq?: number; event?: ChatEvent; epoch?: number; reason?: string; message?: string; servers?: ToolServer[]; error?: string | null; name?: string; url?: string; takesCode?: boolean; refused?: string; code?: string; opId?: string; history?: boolean; events?: LoggedEvent[]; last?: boolean } & Partial<SessionLimits>;
        if (frame.type === 'rewind_points' && typeof frame.opId === 'string') {
          const answered = asks.current.get(frame.opId);
          asks.current.delete(frame.opId);
          answered?.resolve(frame);
          return;
        }
        if (frame.type === 'rewind_result' && typeof frame.opId === 'string') {
          const pending = pendingOf(sessionId);
          const change = pending.get(frame.opId);
          pending.delete(frame.opId);
          if (!change) return;
          const result = rewindResultOf(frame);
          // Asked again and the message is unknown: the host forgot the ask (it restarted), so what was done is not known.
          change.resolve(change.again && !result.ok && result.reason === 'unknown_message' ? heldBack(change.held) : result);
          return;
        }
        if (frame.type === 'joined') {
          joinedRef.current = true;
          clearChatStart(sessionId);
          if (draftRef.current) socket.send(JSON.stringify({ type: 'presence', draft: true, input: false }));
          for (const waiting of waitingRef.current.splice(0)) socket.send(JSON.stringify(waiting));
          for (const [opId, change] of pendingOf(sessionId)) {
            change.again = true;
            socket.send(JSON.stringify({ ...change.frame, opId }));
          }
          waitingFiles.current.clear();
          return;
        }
        if (frame.type === 'terminal_busy') {
          setTerminalBusy(sessionId, frame.state ?? 'working');
          busyRetry = setTimeout(() => sendInit(true), BUSY_RETRY_MS);
          return;
        }
        if (frame.type === 'event' || frame.type === 'history' || frame.type === 'reset' || frame.type === 'switching') clearBusy();
        if (frame.type === 'event' && frame.event && typeof frame.seq === 'number') {
          setSwitching(sessionId, null);
          receiveEvent(sessionId, frame.seq, frame.event);
        } else if (frame.type === 'history' && typeof frame.epoch === 'number' && frame.events) {
          receiveHistory(sessionId, frame.epoch, frame.events, frame.last === true, unsent());
        } else if (frame.type === 'reset' && typeof frame.epoch === 'number') {
          resetChat(sessionId, frame.epoch, frame.history === true);
          // With history to come, they show with it.
          if (frame.history !== true) for (const { id, text, files } of unsent()) showSentMessage(sessionId, id, text, files);
        }
        else if (frame.type === 'switching') setSwitching(sessionId, frame.reason ?? 'Switching…');
        else if (frame.type === 'tool_servers') setToolServers(sessionId, frame.servers ?? [], frame.error ?? null);
        else if (frame.type === 'tool_server_sign_in' && frame.name && frame.url) setToolServerSignIn(sessionId, frame.name, { url: frame.url, takesCode: frame.takesCode === true });
        else if (frame.type === 'limits') setLimits(sessionId, { deniedTools: frame.deniedTools ?? [], mcpServers: frame.mcpServers ?? null, job: frame.job ?? null, liftable: frame.liftable === true });
        else if (frame.type === 'error') {
          // A refusal for a gone file asks for it in its own words already.
          const attached = !!frame.refused && attachedSends.current.delete(frame.refused);
          const again = attached && frame.code !== 'FILE_GONE' ? ' Attach the files again.' : '';
          if (frame.refused) refuseSentMessage(sessionId, frame.refused);
          setProblem(sessionId, `${frame.message ?? 'Something went wrong'}${again}`);
        }
      };
      socket.onclose = (event) => {
        if (socketRef.current === socket) socketRef.current = null;
        joinedRef.current = false;
        // A read is asked again by whoever needs it; a rewind waits for the next connection to the session.
        for (const ask of asks.current.values()) ask.resolve(null);
        asks.current.clear();
        clearBusy();
        if (disposed) return;
        if (NO_RECONNECT.has(event.reason)) {
          // The session went elsewhere: no connection asks again, so what the view took back goes into the box.
          for (const change of pendingOf(sessionId).values()) change.resolve(heldBack(change.held));
          pendingChanges.delete(sessionId);
          setConnection(sessionId, 'superseded');
          return;
        }
        setConnection(sessionId, 'closed');
        schedule();
      };
    };

    const schedule = () => {
      if (disposed) return;
      retry = setTimeout(() => { void connect(); }, backoff);
      backoff = Math.min(backoff * 2, RECONNECT_MAX_MS);
    };

    void connect();
    return () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      if (busyRetry) clearTimeout(busyRetry);
      sendInitRef.current = null;
      const socket = socketRef.current;
      socketRef.current = null;
      // A CONNECTING socket closes itself in onopen (closing it now only logs an error).
      if (socket && socket.readyState === WebSocket.OPEN) socket.close();
    };
  }, [paneId, projectId, sessionId, attempt, whenIdle, spaceId]);

  const sendFrame = useCallback((frame: Record<string, unknown>): boolean => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(frame));
    return true;
  }, []);

  /** Sends a read that the host answers by its opId; resolves with that answer, or null when it went nowhere. */
  const ask = useCallback((frame: Record<string, unknown>): Promise<unknown> => new Promise((resolve) => {
    const opId = crypto.randomUUID();
    asks.current.set(opId, { resolve });
    if (!joinedRef.current || !sendFrame({ ...frame, opId })) {
      asks.current.delete(opId);
      resolve(null);
    }
  }), [sendFrame]);

  /** Sends a change (rewind, withdraw) that is kept until the host answers it, also across connections (pendingChanges). */
  const change = useCallback((frame: Record<string, unknown>, held: Restored): Promise<RewindResult> => new Promise((resolve) => {
    if (!joinedRef.current) { resolve(NOT_SENT); return; }
    const opId = crypto.randomUUID();
    const pending = pendingOf(sessionId);
    pending.set(opId, { frame, held, again: false, resolve });
    if (!sendFrame({ ...frame, opId })) {
      pending.delete(opId);
      resolve(NOT_SENT);
    }
  }), [sendFrame, sessionId]);

  useEffect(() => {
    senders.set(sessionId, sendFrame);
    return () => { if (senders.get(sessionId) === sendFrame) senders.delete(sessionId); };
  }, [sessionId, sendFrame]);

  return {
    send: useCallback((text: string, images: string[] = [], files: SentFile[] = []) => {
      // A UUID: the agent CLI keeps the message under it, and a rewind names the turn it drops by it.
      const id = crypto.randomUUID();
      showSentMessage(sessionId, id, text, files);
      if (images.length > 0 || files.length > 0) attachedSends.current.add(id);
      const frame = { type: 'send', id, text, ...(images.length > 0 ? { images } : {}), ...(files.length > 0 ? { files: files.map((file) => file.id) } : {}) };
      if (!joinedRef.current || !sendFrame(frame)) {
        waitingRef.current.push(frame);
        if (files.length > 0) waitingFiles.current.set(id, files);
      }
      return true;
    }, [sendFrame, sessionId]),
    start: useCallback(() => {
      if (joinedRef.current) sendFrame({ type: 'start' });
      else if (!waitingRef.current.some((frame) => frame.type === 'start')) waitingRef.current.push({ type: 'start' });
    }, [sendFrame]),
    interrupt: useCallback(() => sendFrame({ type: 'interrupt' }), [sendFrame]),
    answer: useCallback((requestId: string, answer: PermissionReply) => sendFrame({ type: 'answer', requestId, answer }), [sendFrame]),
    setMode: useCallback((mode: string) => sendFrame({ type: 'set_mode', mode }), [sendFrame]),
    setModel: useCallback((model: string) => sendFrame({ type: 'set_model', model }), [sendFrame]),
    setEffort: useCallback((effort: string) => sendFrame({ type: 'set_effort', effort }), [sendFrame]),
    stopAgent: useCallback((taskId: string) => sendFrame({ type: 'stop_agent', taskId }), [sendFrame]),
    // Whether the box holds a draft, and that the pane had input just now: the host holds the last step's close back meanwhile.
    presence: useCallback((draft: boolean, input: boolean) => {
      draftRef.current = draft;
      if (joinedRef.current) sendFrame({ type: 'presence', draft, input });
    }, [sendFrame]),
    restart: useCallback(() => sendFrame({ type: 'restart' }), [sendFrame]),
    askToolServers: useCallback(() => sendFrame({ type: 'tool_servers' }), [sendFrame]),
    changeToolServer: useCallback((name: string, action: ToolServerAction) => sendFrame({ type: 'tool_server', name, action }), [sendFrame]),
    // What the user pasted back from a sign-in's page: a secret, sent once and kept nowhere.
    finishToolServerSignIn: useCallback((name: string, code: string) => sendFrame({ type: 'tool_server', name, action: 'sign_in_code', code }), [sendFrame]),
    /** The messages to rewind to, a page after the message `before`; null when the host could not be asked. */
    rewindPoints: useCallback(async (before?: string): Promise<{ points: RewindPoint[]; more: boolean } | null> => (
      pointsOf(await ask({ type: 'rewind_points', ...(before ? { before } : {}) }))
    ), [ask]),
    /** The point picked, with what restoring its files changes; the host starts a sleeping session for it. Null: it can't be had. */
    rewindPreview: useCallback(async (messageId: string): Promise<RewindPoint | null> => (
      pointsOf(await ask({ type: 'rewind_points', preview: messageId }))?.points[0] ?? null
    ), [ask]),
    /**
     * Back to before the message; `onlyUnanswered`: take back the message of a running turn only while nothing came of
     * it. `held`: what the view takes back itself (localRestore), for when the host's answer can't be had.
     */
    rewind: useCallback((messageId: string, what: { conversation: boolean; code: boolean; onlyUnanswered?: boolean }, held: Restored): Promise<RewindResult> => (
      change({ type: 'rewind', messageId, conversation: what.conversation, code: what.code, ...(what.onlyUnanswered ? { onlyUnanswered: true } : {}) }, held)
    ), [change]),
    /** Takes back a message that waits for the agent; `held` as for rewind. */
    withdraw: useCallback((messageId: string, held: Restored): Promise<RewindResult> => change({ type: 'withdraw', messageId }, held), [change]),
    takeOver: useCallback(() => sendInitRef.current?.(false), []),
    reconnect: useCallback(() => setAttempt((n) => n + 1), []),
  };
}
