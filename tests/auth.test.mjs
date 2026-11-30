import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import { importBundled } from './_bundle.mjs';

const auth = await importBundled('src/background/auth.ts');

const ISSUER = 'http://localhost:8080/realms/job-process';
const REDIRECT = 'https://nodmifmcmbbhpgddnbdokkggbelfoobd.chromiumapp.org/';

let storage;
let calls;          // fetch calls: { url, params }
let tokenResponses; // queued token endpoint responses
let authUrl;
let respond;        // (authorizeUrl) => redirect URL returned by launchWebAuthFlow

const tokens = (n, extra = {}) => ({
  access_token: `access-${n}`, refresh_token: `refresh-${n}`, id_token: `id-${n}`,
  expires_in: 900, refresh_expires_in: 1800, token_type: 'Bearer', ...extra,
});

beforeEach(() => {
  storage = {};
  calls = [];
  tokenResponses = [];
  authUrl = undefined;
  respond = (url) => `${REDIRECT}?state=${url.searchParams.get('state')}&code=the-code`;
  globalThis.chrome = {
    storage: {
      session: {
        get: async (key) => ({ [key]: storage[key] }),
        set: async (items) => Object.assign(storage, structuredClone(items)),
        remove: async (key) => { delete storage[key]; },
      },
    },
    identity: {
      getRedirectURL: () => REDIRECT,
      launchWebAuthFlow: async ({ url, interactive }) => {
        assert.equal(interactive, true);
        authUrl = new URL(url);
        return respond(authUrl);
      },
    },
  };
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), params: Object.fromEntries(new URLSearchParams(String(init.body))) });
    const next = tokenResponses.shift() ?? { status: 200, body: tokens(calls.length) };
    const status = next.status ?? 200;
    return { status, ok: status < 300, json: async () => next.body };
  };
});

test('signs in with Authorization Code + PKCE and stores the tokens', async () => {
  await auth.login();
  assert.equal(`${authUrl.origin}${authUrl.pathname}`, `${ISSUER}/protocol/openid-connect/auth`);
  const q = authUrl.searchParams;
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('client_id'), 'job-process-extension');
  assert.equal(q.get('redirect_uri'), REDIRECT);
  assert.equal(q.get('scope'), 'openid email profile');
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.equal(q.get('prompt'), null);

  assert.equal(calls.length, 1);
  const { url, params } = calls[0];
  assert.equal(url, `${ISSUER}/protocol/openid-connect/token`);
  assert.equal(params.grant_type, 'authorization_code');
  assert.equal(params.code, 'the-code');
  assert.equal(params.redirect_uri, REDIRECT);
  assert.equal(params.client_id, 'job-process-extension');
  assert.equal(createHash('sha256').update(params.code_verifier).digest('base64url'), q.get('code_challenge'));

  assert.equal(storage.auth.refreshToken, 'refresh-1');
  assert.ok(storage.auth.expiresAt > Date.now() + 800_000 && storage.auth.expiresAt <= Date.now() + 900_000);
  assert.equal(await auth.getToken(), 'access-1');
});

test('register opens the Keycloak account creation page', async () => {
  await auth.register();
  assert.equal(authUrl.searchParams.get('prompt'), 'create');
});

test('rejects a response whose state does not match', async () => {
  respond = () => `${REDIRECT}?state=forged&code=the-code`;
  await assert.rejects(auth.login(), (e) => e instanceof auth.AuthError && /did not match/.test(e.message));
  assert.equal(calls.length, 0);
  assert.equal(storage.auth, undefined);
});

test('reports a closed sign-in window or denied access as cancelled', async () => {
  chrome.identity.launchWebAuthFlow = async () => { throw new Error('The user did not approve access.'); };
  await assert.rejects(auth.login(), (e) => e instanceof auth.AuthError && /cancelled/.test(e.message));
  chrome.identity.launchWebAuthFlow = async ({ url }) =>
    `${REDIRECT}?state=${new URL(url).searchParams.get('state')}&error=access_denied`;
  await assert.rejects(auth.login(), (e) => e instanceof auth.AuthError && /cancelled/.test(e.message));
  assert.equal(storage.auth, undefined);
});

test('rejects token responses without a usable access_token', async () => {
  for (const body of [null, {}, { access_token: '' }, { access_token: 42 }]) {
    tokenResponses.push({ body });
    await assert.rejects(auth.login(), /access token|not valid/);
    assert.equal(storage.auth, undefined);
  }
});

test('refreshes an expired access token once for parallel callers', async () => {
  await auth.login();
  storage.auth.expiresAt = Date.now() - 1;
  const results = await Promise.all([auth.getToken(), auth.getToken(), auth.getToken()]);
  assert.deepEqual(results, ['access-2', 'access-2', 'access-2']);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].params.grant_type, 'refresh_token');
  assert.equal(calls[1].params.refresh_token, 'refresh-1');
  assert.equal(storage.auth.refreshToken, 'refresh-2');
  assert.equal(await auth.getToken(), 'access-2');
});

test('clears the session when the refresh fails or the refresh token expired', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    await auth.login();
    storage.auth.expiresAt = Date.now() - 1;
    tokenResponses.push({ status: 400, body: { error: 'invalid_grant' } });
    assert.equal(await auth.getToken(), null);
    assert.equal(storage.auth, undefined);
  } finally {
    console.warn = warn;
  }

  await auth.login();
  storage.auth.expiresAt = Date.now() - 1;
  storage.auth.refreshExpiresAt = Date.now() - 1;
  const before = calls.length;
  assert.equal(await auth.getToken(), null);
  assert.equal(calls.length, before);
  assert.equal(storage.auth, undefined);
});

test('does not restore a session signed out during a refresh', async () => {
  await auth.login();
  storage.auth.expiresAt = Date.now() - 1;
  const pending = auth.getToken();
  delete storage.auth; // signed out while the refresh request is in flight
  assert.equal(await pending, null);
  assert.equal(storage.auth, undefined);
});

test('rejects malformed stored authentication', async () => {
  for (const value of [
    { accessToken: undefined, expiresAt: Date.now() + 60_000 },
    { accessToken: 'test-token', expiresAt: NaN },
    { accessToken: 'test-token' },
  ]) {
    storage.auth = value;
    assert.equal(await auth.getToken(), null);
  }
});

test('logout ends the Keycloak session and removes the tokens', async () => {
  await auth.login();
  await auth.logout();
  assert.equal(storage.auth, undefined);
  assert.equal(await auth.getToken(), null);
  const last = calls.at(-1);
  assert.equal(last.url, `${ISSUER}/protocol/openid-connect/logout`);
  assert.deepEqual(last.params, { client_id: 'job-process-extension', refresh_token: 'refresh-1' });
});

test('a 401 right after sign-in explains the API/Keycloak mismatch', async () => {
  await auth.login();
  const notice = await auth.rejectSession('Could not validate credentials');
  assert.match(notice, /http:\/\/localhost:8000\) rejected your sign-in \(401: Could not validate credentials\)/);
  assert.match(notice, /API_BASE and KEYCLOAK_ISSUER/);
  assert.equal(storage.auth, undefined);
  assert.equal(await auth.getAuthNotice(), notice);
});

test('a 401 later in the session says the session ended; signing in clears the notice', async () => {
  await auth.login();
  storage.auth.signedInAt = Date.now() - 10 * 60_000;
  assert.match(await auth.rejectSession(), /^Your session has ended \(401\)/);
  await auth.login();
  assert.equal(await auth.getAuthNotice(), null);
});

test('logout clears the notice', async () => {
  await auth.login();
  await auth.rejectSession();
  await auth.logout();
  assert.equal(await auth.getAuthNotice(), null);
});

test('logout still clears the tokens when Keycloak is unreachable', async () => {
  await auth.login();
  globalThis.fetch = async () => { throw new TypeError('fetch failed'); };
  const warn = console.warn;
  console.warn = () => {};
  try { await auth.logout(); } finally { console.warn = warn; }
  assert.equal(storage.auth, undefined);
});
