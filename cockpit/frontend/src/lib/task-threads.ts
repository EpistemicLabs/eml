// A task's linked conversations (Slack threads, WhatsApp chats), from the channel bridge (host channel-bridge-api.ts).
export interface TaskThread {
  accountId: string;
  channelId: string;
  threadTs: string;
  url: string | null;
  linkedAt: string;
  endedAt: string | null;
  /** Answers no agent is woken for: a guest's, another company's, or one after the link ended. Read them in the channel. */
  waiting: number;
  /** The channel the conversation is on; null when the bridge no longer has its account. */
  channel: 'slack' | 'whatsapp' | null;
  /** A chat's number (E.164); null for a thread, or when WhatsApp did not show it. */
  address: string | null;
}

/** The channel's name as the person reads it. */
export function channelName(channel: TaskThread['channel']): string {
  return channel === 'slack' ? 'Slack' : channel === 'whatsapp' ? 'WhatsApp' : 'the channel';
}

/** Throws when the bridge does not answer; a cockpit without a bridge has no threads. */
export async function readTaskThreads(taskId: string): Promise<TaskThread[]> {
  const res = await fetch(`/api/bridge/tasks/${encodeURIComponent(taskId)}/threads`);
  if (res.status === 503 || res.status === 404) return [];
  if (!res.ok) throw new Error(`threads: ${res.status}`);
  return ((await res.json()) as { threads?: TaskThread[] }).threads ?? [];
}

export async function unlinkTaskThread(taskId: string, { accountId, channelId, threadTs }: TaskThread): Promise<boolean> {
  const res = await fetch(`/api/bridge/tasks/${encodeURIComponent(taskId)}/threads/unlink`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId, channelId, threadTs }),
  });
  return res.ok;
}
