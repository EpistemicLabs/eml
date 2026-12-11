// How a new chat started from a launcher (the empty pane, the sidebar's New session, a pane's "+")
// begins: its agent, first message and model wait here until the chat's socket opens, go to the host
// with the init, and are dropped once the host has the session.
export interface ChatStart {
  /** The agent picker's choice; null: the pane's agent, else the cockpit's default. */
  provider: string | null;
  prompt: string | null;
  model: string | null;
  /** The page wrote the prompt, not the user: it shows as a system line. */
  byCockpit?: boolean;
}

/**
 * The frame a chat's socket opens with. `provider`: the agent CLI a new session starts with, the
 * launcher's choice before the pane's; the host ignores it for a session it knows, which keeps its own.
 * `prompt` and `model` likewise. `batch`: the log so far comes as history frames, not event by event.
 */
export function chatInitFrame(opts: {
  paneId: string;
  projectId: string;
  sessionId: string;
  spaceId: string | null;
  /** Where the view stands in the session's events (chat-store resumePoint). */
  resume: Record<string, unknown>;
  wait: boolean;
  /** The Settings switch; the frame asks for the greeting only with a launcher's `start`. */
  greet: boolean;
  provider: string | null;
  start: ChatStart | null;
  /** The brain task the pane's session advances (a task run): recorded with a new session, as the terminal's init did. */
  taskId?: string | null;
}): Record<string, unknown> {
  const { start } = opts;
  const provider = start?.provider ?? opts.provider;
  return {
    type: 'init', paneId: opts.paneId, projectId: opts.projectId, sessionId: opts.sessionId, spaceId: opts.spaceId, ...opts.resume, batch: true, readOnly: true,
    ...(opts.wait ? { whenIdle: true } : {}),
    // Settings › Preferences › Sessions. Only a chat someone started on purpose (a launcher queued its start)
    // may greet: a pane that merely shows an id the host does not know (restored, switched to, or whose old
    // session the host forgot) must not start a session nobody asked for. Its first message starts it.
    greet: opts.greet && start !== null,
    ...(provider ? { provider } : {}),
    // A chat started from a launcher: its first message and model.
    ...(start?.prompt ? { prompt: start.prompt, ...(start.byCockpit ? { promptByCockpit: true } : {}) } : {}),
    ...(start?.model ? { model: start.model } : {}),
    ...(opts.taskId ? { taskId: opts.taskId } : {}),
  };
}

const starts = new Map<string, ChatStart>();

export function queueChatStart(sessionId: string, start: ChatStart): void {
  starts.set(sessionId, start);
}

export function peekChatStart(sessionId: string): ChatStart | null {
  return starts.get(sessionId) ?? null;
}

export function clearChatStart(sessionId: string): void {
  starts.delete(sessionId);
}
