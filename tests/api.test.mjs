import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { importBundled } from './_bundle.mjs';

const api = await importBundled('src/background/api.ts');

let requests;
let storage;

beforeEach(() => {
  requests = [];
  storage = { auth: { accessToken: 'test-token', expiresAt: Date.now() + 60_000, signedInAt: Date.now() } };
  globalThis.chrome = {
    storage: {
      session: {
        get: async (key) => ({ [key]: storage[key] }),
        set: async (items) => Object.assign(storage, items),
        remove: async (key) => { delete storage[key]; },
      },
    },
  };
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    return { status: 200, ok: true, json: async () => ({}) };
  };
});

test('resolves endpoint paths under the API base path', async () => {
  await api.api('/jobs/normalize', { method: 'POST' });
  await api.api('/processing-jobs/job-id');
  await api.api('/results/result-id');
  assert.deepEqual(requests, [
    'http://localhost:8000/api/v1/jobs/normalize',
    'http://localhost:8000/api/v1/processing-jobs/job-id',
    'http://localhost:8000/api/v1/results/result-id',
  ]);
});

test('allows same-origin absolute URLs without changing their paths', async () => {
  await api.api('http://localhost:8000/other/status');
  assert.deepEqual(requests, ['http://localhost:8000/other/status']);
});

test('refuses cross-origin absolute and protocol-relative URLs', async () => {
  await assert.rejects(api.api('http://other.example/status'), /Refusing cross-origin request/);
  await assert.rejects(api.api('//other.example/status'), /Refusing cross-origin request/);
  assert.deepEqual(requests, []);
});

test('a 401 clears the session and reports the API message', async () => {
  globalThis.fetch = async () => ({
    status: 401, ok: false,
    json: async () => ({ error: { code: 'UNAUTHORIZED', message: 'Could not validate credentials' } }),
  });
  await assert.rejects(api.api('/jobs/normalize'), (e) =>
    e instanceof api.AuthError && /rejected your sign-in \(401: Could not validate credentials\)/.test(e.message));
  assert.equal(storage.auth, undefined);
  assert.match(storage.authNotice, /Could not validate credentials/);
});

test('a 401 without a JSON body still clears the session', async () => {
  globalThis.fetch = async () => ({ status: 401, ok: false, json: async () => { throw new SyntaxError('no body'); } });
  await assert.rejects(api.api('/jobs/normalize'), /rejected your sign-in \(401\)/);
  assert.equal(storage.auth, undefined);
});
