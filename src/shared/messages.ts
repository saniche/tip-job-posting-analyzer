export type Request =
  | { type: 'login' }
  | { type: 'register' }
  | { type: 'logout' }
  | { type: 'authState' }
  | { type: 'submitActive' }
  | { type: 'clearFinished' };

export type Response<T = unknown> =
  | { ok: true; data?: T }
  | { ok: false; error: string; authRequired?: boolean };

export function send<T = unknown>(req: Request): Promise<Response<T>> {
  return chrome.runtime.sendMessage(req);
}
