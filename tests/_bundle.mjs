import { build } from 'esbuild';

// Bundles a source module for Node with the same build-time constants build.mjs injects by default.
export async function importBundled(entry) {
  const bundle = await build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    define: {
      __API_BASE__: JSON.stringify('http://localhost:8000/api/v1'),
      __KEYCLOAK_ISSUER__: JSON.stringify('http://localhost:8080/realms/job-process'),
      __KEYCLOAK_CLIENT_ID__: JSON.stringify('job-process-extension'),
    },
  });
  return import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
}
