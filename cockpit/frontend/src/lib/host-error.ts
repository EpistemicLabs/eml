export const FALLBACK_ERROR_MESSAGE = 'Something went wrong';

/** The host's `{ error: { message } }` (or `{ error: "…" }`), else the fallback text. */
export async function hostErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.clone().json()) as { error?: { message?: unknown } | string } | null;
    const error = body?.error;
    if (typeof error === 'string' && error) return error;
    if (error && typeof error === 'object' && typeof error.message === 'string' && error.message) return error.message;
  } catch {
    // not JSON
  }
  return FALLBACK_ERROR_MESSAGE;
}

/** A POST to the host: its answer, or what to tell the person when it refused or could not be reached. */
export type HostPost = { ok: true; res: Response } | { ok: false; message: string };

/** POSTs `body` as JSON. A refusal reads as the host's message, else its status; no answer as unreachable. */
export async function postToHost(path: string, body: unknown): Promise<HostPost> {
  try {
    const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
    if (res.ok) return { ok: true, res };
    const message = await hostErrorMessage(res);
    return { ok: false, message: message === FALLBACK_ERROR_MESSAGE ? `The cockpit answered ${res.status}.` : message };
  } catch {
    return { ok: false, message: 'The cockpit could not be reached.' };
  }
}
