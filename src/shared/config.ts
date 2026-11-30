// Injected at build time; the generated manifest receives the matching host permissions.
declare const __API_BASE__: string;
declare const __KEYCLOAK_ISSUER__: string;
declare const __KEYCLOAK_CLIENT_ID__: string;
export const API_BASE = __API_BASE__;

// Keycloak (OIDC): public client, Authorization Code + PKCE through chrome.identity.
export const KEYCLOAK_ISSUER = __KEYCLOAK_ISSUER__.replace(/\/+$/, '');
export const KEYCLOAK_CLIENT_ID = __KEYCLOAK_CLIENT_ID__;
export const OIDC_SCOPE = 'openid email profile';
export const OIDC = {
  authorize: `${KEYCLOAK_ISSUER}/protocol/openid-connect/auth`,
  token: `${KEYCLOAK_ISSUER}/protocol/openid-connect/token`,
  logout: `${KEYCLOAK_ISSUER}/protocol/openid-connect/logout`,
};

export function resolveApiUrl(pathOrUrl: string): URL {
  const base = new URL(`${API_BASE.replace(/\/+$/, '')}/`);
  const path = pathOrUrl.startsWith('/') && !pathOrUrl.startsWith('//') ? pathOrUrl.slice(1) : pathOrUrl;
  const url = new URL(path, base);
  if (url.origin !== base.origin) throw new Error('Refusing cross-origin request');
  return url;
}

export const ENDPOINTS = {
  analyze: '/jobs/normalize',
  processingJob: (id: string) => `/processing-jobs/${encodeURIComponent(id)}`,
  result: (resultId: string) => `/jobs/${encodeURIComponent(resultId)}`,        // ASSUMPTION: adjust to your result endpoint
};

export const MAX_ACTIVE_JOBS = 10; // concurrent jobs on the server; extras wait locally as 'waiting'

// The server gives no polling hint, so the client backs off: 2s, 3s, 4.5s ... capped at 10s
export const POLL_INITIAL_MS = 2_000;
export const POLL_MAX_MS = 10_000;
export const POLL_BACKOFF = 1.5;

export const JOB_TIMEOUT_MS = 10 * 60_000;
export const MAX_CONSECUTIVE_FAILURES = 5;
export const MAX_CONTENT_CHARS = 50_000;
