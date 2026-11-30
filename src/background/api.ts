import { resolveApiUrl } from '../shared/config';
import { AuthError, getToken, rejectSession } from './auth';
export { AuthError };

export class ApiError extends Error {
  constructor(public status: number) { super(`Server error ${status}`); }
}

export async function api<T>(pathOrUrl: string, init: RequestInit = {}): Promise<T> {
  const url = resolveApiUrl(pathOrUrl);

  const token = await getToken();
  if (!token) throw new AuthError('Not authenticated');

  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init.headers, Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    throw new AuthError(await rejectSession(await errorMessage(res)));
  }
  if (!res.ok) throw new ApiError(res.status);
  return (await res.json()) as T;
}

/** Reads the API's error text: `{"error":{"message"}}` or FastAPI's `{"detail"}`. Untrusted, so kept short. */
async function errorMessage(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { error?: { message?: unknown }; detail?: unknown } | null;
    const message = body?.error?.message ?? body?.detail;
    return typeof message === 'string' && message.trim() ? message.trim().slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}
