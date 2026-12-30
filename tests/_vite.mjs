import { createServer } from 'vite';

/**
 * Create a lightweight Vite SSR server instance for loading TypeScript modules
 * directly inside Node's built-in `node:test` runner with zero extra dependencies.
 */
export async function createTestLoader() {
  const server = await createServer({
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
  });
  return {
    load: (specifier) => server.ssrLoadModule(specifier),
    close: () => server.close(),
  };
}
