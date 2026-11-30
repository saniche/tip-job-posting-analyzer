# Job Posting Analyzer (MV3, TypeScript)

    npm i && npm run build      # then chrome://extensions > Developer mode > Load unpacked > select the dist/ folder (it must contain manifest.json)

Requires Node.js 20.12 or later. Set `API_BASE` in a root `.env` file (for example,
`API_BASE=https://example.com/api/v1`) or in the environment when building to override
the default `http://localhost:8000/api/v1`. Environment variables take precedence
over `.env`. The URL is embedded in the extension and must not contain secrets.
The build sets the matching host permission in `dist/manifest.json`. After changing
the URL, rebuild and reload the extension in Chrome. Configure `ENDPOINTS` in
src/shared/config.ts.
Same endpoints, job pool (max 10 active) and polling as the generic Page Analyzer.
Endpoint paths are relative to `API_BASE`, including its path prefix: for example,
`/jobs/normalize` with `http://localhost:8000/api/v1` resolves to
`http://localhost:8000/api/v1/jobs/normalize`. Absolute URLs must have the same origin.

## Authentication
Sign-in goes through Keycloak (realm `job-process`), like the API and the web client. The extension is a
public OIDC client using Authorization Code + PKCE (S256) through `chrome.identity.launchWebAuthFlow`; it
never sees the password. **Sign in** (or **Create account**, which opens Keycloak's registration page)
opens a Keycloak window. The popup may close meanwhile; reopen it once you have signed in.

Build-time settings (environment or root `.env`, like `API_BASE`; the build adds their origins to `host_permissions`):

| Variable | Default |
|---|---|
| `KEYCLOAK_ISSUER` | `http://localhost:8080/realms/job-process` (production: `https://auth.saniche.dev/realms/job-process`) |
| `KEYCLOAK_CLIENT_ID` | `job-process-extension` |

The issuer host must be the one the API validates against (`localhost` and `127.0.0.1` are different issuers).

Tokens are kept in `chrome.storage.session` (memory only, cleared when the browser closes). The access token
(15 minutes in the dev realm) is refreshed with the refresh token when it expires. If the refresh fails or the
API answers 401, the extension asks you to sign in again. **Sign out** also ends the Keycloak session.

### Keycloak client and extension ID
The redirect URI is `https://<extension-id>.chromiumapp.org/`, so the extension ID is pinned by the public
`key` in `manifest.json`: every unpacked install gets `nodmifmcmbbhpgddnbdokkggbelfoobd`. The private key
(`extension-key.pem`) is not committed. The Keycloak client needs:

- Client ID `job-process-extension`: public, Standard flow on, Direct access grants off, PKCE method `S256`
- Valid redirect URI `https://nodmifmcmbbhpgddnbdokkggbelfoobd.chromiumapp.org/*`
- Web origin `chrome-extension://nodmifmcmbbhpgddnbdokkggbelfoobd` (the background script sends this `Origin`;
  without it Keycloak answers `403 Invalid origin` to the token, refresh and logout requests)
- An audience mapper adding `job-process-api` to the access token `aud`

The dev realm in `job-process-api/keycloak/realm-export.json` already contains it. Create the same client in
the production realm (`https://auth.saniche.dev/admin`). A Chrome Web Store listing gets its own ID; add its
redirect URI to the client if you publish there.

## What it sends
`POST /jobs/normalize` {url, content}
- `url`: the tab's URL
- `content`: `JSON.stringify(<job full text>)`: the page's full visible text (`document.body.innerText`) as it stands,
  or the highlighted text if the user selected some. Capped at MAX_CONTENT_CHARS (src/shared/config.ts).
  If the server wants the raw text instead of a JSON-encoded string, drop the `JSON.stringify` in `startJob()` (jobs.ts).

Duplicate detection ignores `#fragment` and tracking params (utm_*, gclid, fbclid, trk*, ref, refId, mc_*): the same
posting can't be submitted again while it is waiting/pending/processing.

## Polling / results
`GET /processing-jobs/{processing_job_id}` (pending|processing|completed|failed; `running`/`done` also accepted), then the
result is loaded from ENDPOINTS.result (assumed `GET /results/{result_id}`). Client polls 2s -> 10s with backoff.

## Local testing
Unit tests: `npm test`.

Sign-in always needs Keycloak: start it from `job-process-api` with
`docker compose -f docker-compose.postman.yml up -d keycloak` (see its `Docs/keycloak-local-dev.md`), load
`dist/` unpacked, check that chrome://extensions shows the ID `nodmifmcmbbhpgddnbdokkggbelfoobd`, and sign in
as `candidate@example.com` / `DevPassword123!`.

For the mock server, build with `API_BASE` set to `http://localhost:8000` and set
the analyze endpoint to `/jobs/analyze` in config.ts. The mock accepts any Bearer token.
Run `npm run mock`, build, and load dist/ unpacked. Test pages: http://localhost:8000/page/1, /page/2, ...
(a slug containing "fail" makes the job fail). `DURATION_MS=60000 npm run mock` for slow jobs; `GET /admin/expire`
makes the tokens seen so far get 401.
For the real server, restore the analyze endpoint and build with the appropriate `API_BASE`.
