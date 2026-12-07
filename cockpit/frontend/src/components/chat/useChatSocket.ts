import { useCallback, useEffect, useRef, useState } from 'react';

import * as paneStore from '@/stores/usePaneStore';
import { readSettings } from '@/components/settings/utils/settingsStorage';
import { chatInitFrame, clearChatStart, peekChatStart } from './chat-start';

import { receiveEvent, refuseSentMessage, resetChat, resumePoint, setConnection, setProblem, setSwitching, setLimits, setTerminalBusy, setToolServerSignIn, setToolServers, showSentMessage, type SessionLimits } from './chat-store';
import type { SentFile } from './attachments';
import type { ChatEvent, ToolServer } from './chat-state';
import { CONNECTION_LOST, NOT_SENT, pointsOf, rewindResultOf, type RewindPoint, type RewindResult } from './rewind';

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
  // Asks waiting for the host's answer (rewind_points, rewind_result), by their id. One that changes something keeps its
  // frame: it is asked again under the same id once the connection is back, and the host answers what it did.
  const asks = useRef(new Map<string, { resolve: (answer: unknown) => void; frame: Record<string, unknown> | null }>());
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
    // Their answers would come on the other session's connection: what happened shows in that chat.
    for (const ask of asks.current.values()) ask.resolve(CONNECTION_LOST);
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
      socket.onmessage = (message) => {
        if (disposed || typeof message.data !== 'string') return;
        const frame = JSON.parse(message.data) as { type: string; state?: 'working' | 'waiting'; seq?: number; event?: ChatEvent; epoch?: number; reason?: string; message?: string; servers?: ToolServer[]; error?: string | null; name?: string; url?: string; takesCode?: boolean; refused?: string; code?: string; opId?: string } & Partial<SessionLimits>;
        if ((frame.type === 'rewind_points' || frame.type === 'rewind_result') && typeof frame.opId === 'string') {
          const answered = asks.current.get(frame.opId);
          asks.current.delete(frame.opId);
          answered?.resolve(frame);
          return;
        }
        if (frame.type === 'joined') {
          joinedRef.current = true;
          clearChatStart(sessionId);
          if (draftRef.current) socket.send(JSON.stringify({ type: 'presence', draft: true, input: false }));
          for (const waiting of waitingRef.current.splice(0)) socket.send(JSON.stringify(waiting));
          for (const [opId, ask] of asks.current) if (ask.frame) socket.send(JSON.stringify({ ...ask.frame, opId }));
          waitingFiles.current.clear();
          return;
        }
        if (frame.type === 'terminal_busy') {
          setTerminalBusy(sessionId, frame.state ?? 'working');
          busyRetry = setTimeout(() => sendInit(true), BUSY_RETRY_MS);
          return;
        }
        if (frame.type === 'event' || frame.type === 'reset' || frame.type === 'switching') clearBusy();
        if (frame.type === 'event' && frame.event && typeof frame.seq === 'number') {
          setSwitching(sessionId, null);
          receiveEvent(sessionId, frame.seq, frame.event);
        } else if (frame.type === 'reset' && typeof frame.epoch === 'number') {
          resetChat(sessionId, frame.epoch);
          for (const waiting of waitingRef.current) {
            if (waiting.type !== 'send') continue;
            const id = waiting.id as string;
            showSentMessage(sessionId, id, waiting.text as string, waitingFiles.current.get(id));
          }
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
        // A read is asked again by whoever needs it; a rewind waits for the next connection.
        for (const [opId, ask] of asks.current) {
          if (ask.frame) continue;
          asks.current.delete(opId);
          ask.resolve(null);
        }
        clearBusy();
        if (disposed) return;
        if (NO_RECONNECT.has(event.reason)) { setConnection(sessionId, 'superseded'); return; }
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

  /**
   * Sends a frame that the host answers by its opId; resolves with that answer, or null when it went nowhere. `again`:
   * it changes something, so a dropped connection does not end it: it is asked again once the connection is back.
   */
  const ask = useCallback((frame: Record<string, unknown>, again = false): Promise<unknown> => new Promise((resolve) => {
    const opId = crypto.randomUUID();
    asks.current.set(opId, { resolve, frame: again ? frame : null });
    if (!joinedRef.current || !sendFrame({ ...frame, opId })) {
      asks.current.delete(opId);
      resolve(null);
    }
  }), [sendFrame]);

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
    /** Back to before the message; `onlyUnanswered`: take back the message of a running turn only while nothing came of it. */
    rewind: useCallback(async (messageId: string, what: { conversation: boolean; code: boolean; onlyUnanswered?: boolean }): Promise<RewindResult> => {
      const answer = await ask({ type: 'rewind', messageId, conversation: what.conversation, code: what.code, ...(what.onlyUnanswered ? { onlyUnanswered: true } : {}) }, true);
      return answer === null ? NOT_SENT : answer === CONNECTION_LOST ? CONNECTION_LOST : rewindResultOf(answer);
    }, [ask]),
    /** Takes back a message that waits for the agent. */
    withdraw: useCallback(async (messageId: string): Promise<RewindResult> => {
      const answer = await ask({ type: 'withdraw', messageId }, true);
      return answer === null ? NOT_SENT : answer === CONNECTION_LOST ? CONNECTION_LOST : rewindResultOf(answer);
    }, [ask]),
    takeOver: useCallback(() => sendInitRef.current?.(false), []),
    reconnect: useCallback(() => setAttempt((n) => n + 1), []),
  };
}
