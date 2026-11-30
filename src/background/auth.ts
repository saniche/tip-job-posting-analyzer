import { API_BASE, KEYCLOAK_CLIENT_ID, KEYCLOAK_ISSUER, OIDC, OIDC_SCOPE } from '../shared/config';

const KEY = 'auth';
const NOTICE_KEY = 'authNotice';
// Renew a little before the server-side expiry so a request never leaves with a token about to expire.
const EXPIRY_MARGIN_MS = 30_000;
// A 401 this soon after signing in means the API doesn't accept this Keycloak's tokens at all.
const FRESH_SIGN_IN_MS = 2 * 60_000;

interface AuthData {
  accessToken: string;
  expiresAt: number;
  /** When the user last signed in through Keycloak (kept across refreshes). */
  signedInAt?: number;
  refreshToken?: string;
  /** 0 when Keycloak gives no refresh-token lifetime. */
  refreshExpiresAt: number;
  idToken?: string;
}

export class AuthError extends Error {}

// Tokens live in storage.session: they survive service-worker restarts, are cleared when the
// browser closes and are never written to disk. Keycloak handles the credentials; the extension
// never sees the password.

/** Opens the Keycloak sign-in page (Authorization Code + PKCE) and stores the resulting tokens. */
export async function login(options: { register?: boolean } = {}): Promise<void> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = base64Url(crypto.getRandomValues(new Uint8Array(16)));
  const redirectUri = chrome.identity.getRedirectURL();

  const authorizeUrl = new URL(OIDC.authorize);
  authorizeUrl.search = new URLSearchParams({
    response_type: 'code',
    client_id: KEYCLOAK_CLIENT_ID,
    redirect_uri: redirectUri,
    scope: OIDC_SCOPE,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    ...(options.register ? { prompt: 'create' } : {}),
  }).toString();

  let responseUrl: string | undefined;
  try {
    responseUrl = await chrome.identity.launchWebAuthFlow({ url: authorizeUrl.toString(), interactive: true });
  } catch (e) {
    // Closing the sign-in window rejects with "The user did not approve access."
    throw new AuthError(`Sign-in was cancelled${e instanceof Error && e.message ? ` (${e.message})` : ''}`);
  }
  if (!responseUrl) throw new AuthError('Sign-in was cancelled');

  const params = new URL(responseUrl).searchParams;
  if (params.get('state') !== state) throw new AuthError('Sign-in response did not match the request');
  const error = params.get('error');
  if (error) {
    throw new AuthError(error === 'access_denied' ? 'Sign-in was cancelled' : `Sign-in failed: ${params.get('error_description') ?? error}`);
  }
  const code = params.get('code');
  if (!code) throw new AuthError('Sign-in response did not contain an authorization code');

  const data = await requestTokens({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  data.signedInAt = Date.now();
  await chrome.storage.session.set({ [KEY]: data });
  await chrome.storage.session.remove(NOTICE_KEY);
}

/** Same as {@link login}, but opens the Keycloak account creation page. */
export function register(): Promise<void> {
  return login({ register: true });
}

let refreshing: Promise<string | null> | null = null;

/** Returns a valid access token, refreshing it with the refresh token when needed; null when signed out. */
export async function getToken(): Promise<string | null> {
  const data = await readAuth();
  if (!data) return null;
  if (data.expiresAt > Date.now()) return data.accessToken;
  if (!data.refreshToken || (data.refreshExpiresAt && data.refreshExpiresAt <= Date.now())) {
    await clearSession();
    return null;
  }
  // Parallel callers (polling several jobs) share one refresh request.
  refreshing ??= refresh(data).finally(() => { refreshing = null; });
  return refreshing;
}

/**
 * Called when the API answers 401: forgets the tokens and records why, so the popup can say
 * more than "not signed in". Returns the message shown to the user.
 */
export async function rejectSession(serverMessage?: string): Promise<string> {
  const data = await readAuth();
  const fresh = data?.signedInAt !== undefined && Date.now() - data.signedInAt < FRESH_SIGN_IN_MS;
  const detail = serverMessage ? `: ${serverMessage}` : '';
  const notice = fresh
    ? `The API (${new URL(API_BASE).origin}) rejected your sign-in (401${detail}). ` +
      `It may not accept tokens from ${KEYCLOAK_ISSUER}: check that API_BASE and KEYCLOAK_ISSUER ` +
      'point to the same environment.'
    : `Your session has ended (401${detail}). Sign in again.`;
  await clearSession();
  await chrome.storage.session.set({ [NOTICE_KEY]: notice });
  return notice;
}

/** Why the user was last signed out by the API, if they haven't signed in since. */
export async function getAuthNotice(): Promise<string | null> {
  const notice = (await chrome.storage.session.get(NOTICE_KEY))[NOTICE_KEY];
  return typeof notice === 'string' && notice ? notice : null;
}

/** Ends the Keycloak session (best effort) and forgets the tokens. */
export async function logout(): Promise<void> {
  const data = await readAuth();
  await clearSession();
  await chrome.storage.session.remove(NOTICE_KEY);
  if (!data?.refreshToken) return;
  try {
    await fetch(OIDC.logout, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: KEYCLOAK_CLIENT_ID, refresh_token: data.refreshToken }),
    });
  } catch (e) {
    console.warn('Could not end the Keycloak session', e);
  }
}

/** Forgets the tokens locally without contacting Keycloak (e.g. after the API rejected them). */
export async function clearSession(): Promise<void> {
  await chrome.storage.session.remove(KEY);
}

async function refresh(current: AuthData): Promise<string | null> {
  let next: AuthData;
  try {
    next = await requestTokens({ grant_type: 'refresh_token', refresh_token: current.refreshToken! });
  } catch (e) {
    console.warn('Token refresh failed; sign-in required', e);
    if ((await readAuth())?.refreshToken === current.refreshToken) await clearSession();
    return null;
  }
  // Don't resurrect a session the user signed out of while the refresh was in flight.
  if ((await readAuth())?.refreshToken !== current.refreshToken) return null;
  next.refreshToken ??= current.refreshToken;
  next.idToken ??= current.idToken;
  next.signedInAt ??= current.signedInAt;
  await chrome.storage.session.set({ [KEY]: next });
  return next.accessToken;
}

async function requestTokens(params: Record<string, string>): Promise<AuthData> {
  const res = await fetch(OIDC.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: KEYCLOAK_CLIENT_ID, ...params }),
  });
  if (res.status === 400 || res.status === 401) throw new AuthError('Sign-in expired or was rejected');
  if (!res.ok) throw new Error(`Token request failed (${res.status})`);
  const body: unknown = await res.json();
  if (!body || typeof body !== 'object') throw new AuthError('Token response was not valid');
  const b = body as Record<string, unknown>;
  if (typeof b.access_token !== 'string' || !b.access_token.trim()) {
    throw new AuthError('Token response did not contain an access token');
  }
  const now = Date.now();
  const expiresIn = typeof b.expires_in === 'number' && b.expires_in > 0 ? b.expires_in : 60;
  const refreshExpiresIn = typeof b.refresh_expires_in === 'number' && b.refresh_expires_in > 0 ? b.refresh_expires_in : 0;
  return {
    accessToken: b.access_token,
    expiresAt: now + Math.max(expiresIn * 1000 - EXPIRY_MARGIN_MS, expiresIn * 500),
    refreshToken: typeof b.refresh_token === 'string' && b.refresh_token ? b.refresh_token : undefined,
    refreshExpiresAt: refreshExpiresIn ? now + refreshExpiresIn * 1000 - EXPIRY_MARGIN_MS : 0,
    idToken: typeof b.id_token === 'string' && b.id_token ? b.id_token : undefined,
  };
}

async function readAuth(): Promise<AuthData | null> {
  const data = (await chrome.storage.session.get(KEY))[KEY] as AuthData | undefined;
  if (!data || typeof data.accessToken !== 'string' || !data.accessToken.trim() ||
      typeof data.expiresAt !== 'number' || !Number.isFinite(data.expiresAt)) return null;
  return data;
}

function base64Url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
