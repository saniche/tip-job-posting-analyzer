import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const DEFAULT_ISSUER = 'http://localhost:8080/realms/job-process';
const DEFAULT_CLIENT = 'job-process-extension';

test('builds with the API base, Keycloak settings and matching manifest host permissions', () => {
  const project = process.cwd();
  const temp = mkdtempSync(join(tmpdir(), 'job-analyzer-build-'));
  try {
    cpSync(join(project, 'src'), join(temp, 'src'), { recursive: true });
    cpSync(join(project, 'manifest.json'), join(temp, 'manifest.json'));
    const cases = [
      {
        expectedBase: 'http://localhost:8000/api/v1',
        expectedPermissions: ['http://localhost:8000/*', 'http://localhost:8080/*'],
      },
      {
        file: 'API_BASE="https://file.example.com/api/v1"\n',
        expectedBase: 'https://file.example.com/api/v1',
        expectedPermissions: ['https://file.example.com/*', 'http://localhost:8080/*'],
      },
      {
        file: 'API_BASE="https://file.example.com/api/v1"\n',
        env: {
          API_BASE: 'https://env.example.com/custom/v1',
          KEYCLOAK_ISSUER: 'https://auth.example.com/realms/job-process/',
          KEYCLOAK_CLIENT_ID: 'custom-client',
        },
        expectedBase: 'https://env.example.com/custom/v1',
        expectedIssuer: 'https://auth.example.com/realms/job-process',
        expectedClient: 'custom-client',
        expectedPermissions: ['https://env.example.com/*', 'https://auth.example.com/*'],
      },
      {
        env: { API_BASE: 'https://same.example.com/api/v1', KEYCLOAK_ISSUER: 'https://same.example.com/realms/job-process' },
        expectedBase: 'https://same.example.com/api/v1',
        expectedIssuer: 'https://same.example.com/realms/job-process',
        expectedPermissions: ['https://same.example.com/*'],
      },
    ];
    for (const {
      file, env: overrides = {}, expectedBase, expectedPermissions,
      expectedIssuer = DEFAULT_ISSUER, expectedClient = DEFAULT_CLIENT,
    } of cases) {
      rmSync(join(temp, '.env'), { force: true });
      if (file) writeFileSync(join(temp, '.env'), file);
      const env = { ...process.env };
      for (const key of ['API_BASE', 'KEYCLOAK_ISSUER', 'KEYCLOAK_CLIENT_ID']) delete env[key];
      Object.assign(env, overrides);
      const result = spawnSync(process.execPath, [resolve(project, 'build.mjs')], { cwd: temp, env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const manifest = JSON.parse(readFileSync(join(temp, 'dist', 'manifest.json'), 'utf8'));
      assert.deepEqual(manifest.host_permissions, expectedPermissions);
      assert.ok(manifest.permissions.includes('identity'));
      assert.match(manifest.key, /^MII/);
      const background = readFileSync(join(temp, 'dist', 'background', 'index.js'), 'utf8');
      assert.ok(background.includes(expectedBase));
      assert.ok(background.includes(`"${expectedIssuer}"`), `issuer ${expectedIssuer} not embedded`);
      assert.ok(background.includes(`"${expectedClient}"`), `client ${expectedClient} not embedded`);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
