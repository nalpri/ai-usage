import { expect, test } from 'bun:test';

const READ_SERVER_REUSE = `
  import config from './playwright.config.ts';
  const webServer = Array.isArray(config.webServer) ? config.webServer[0] : config.webServer;
  process.stdout.write(String(webServer?.reuseExistingServer));
`;

test('owns the functional server even outside CI', async () => {
  const child = Bun.spawn(['bun', '-e', READ_SERVER_REUSE], {
    cwd: import.meta.dir,
    env: { ...process.env, CI: '' },
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [exitCode, stderr, stdout] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
    new Response(child.stdout).text(),
  ]);

  expect({ exitCode, stderr, stdout }).toEqual({ exitCode: 0, stderr: '', stdout: 'false' });
});

test('builds the pages of the tests and waits for the server that has the port', async () => {
  const child = Bun.spawn(
    [
      'bun',
      '-e',
      `
        import config from './playwright.config.ts';
        const server = Array.isArray(config.webServer) ? config.webServer[0] : config.webServer;
        const ready = server?.wait?.stdout;
        process.stdout.write(JSON.stringify({
          hasEarlyNetworkProbe: server?.url !== undefined || server?.port !== undefined,
          acceptsOwnedListener: ready?.test('The pages of the browser tests are on http://127.0.0.1:4174/'),
          acceptsOtherPort: ready?.test('The pages of the browser tests are on http://127.0.0.1:41740/'),
          acceptsOtherHost: ready?.test('The pages of the browser tests are on http://0.0.0.0:4174/'),
          acceptsInitialization: ready?.test('vite v8.2.0 building client environment for e2e...'),
          command: server?.command,
          stdout: server?.stdout,
          timeout: server?.timeout,
          gracefulShutdown: server?.gracefulShutdown,
        }));
      `,
    ],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [exitCode, stderr, stdout] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
    new Response(child.stdout).text(),
  ]);

  expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
  expect(JSON.parse(stdout)).toEqual({
    acceptsInitialization: false,
    acceptsOtherHost: false,
    acceptsOtherPort: false,
    acceptsOwnedListener: true,
    command:
      'bun --no-env-file static-app/build.ts --e2e && bun --no-env-file static-app/build.ts --demo && ' +
      'exec bun --no-env-file e2e/web-server.ts --port 4174',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 8000 },
    hasEarlyNetworkProbe: false,
    stdout: 'pipe',
    timeout: 240_000,
  });
});

test('leaves the production-only Manage spec out of the functional suite', async () => {
  const child = Bun.spawn(
    [
      'bun',
      '-e',
      `
        import config from './playwright.config.ts';
        process.stdout.write(JSON.stringify(config.testIgnore));
      `,
    ],
    { cwd: import.meta.dir, stderr: 'pipe', stdout: 'pipe' },
  );
  const [exitCode, stderr, stdout] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
    new Response(child.stdout).text(),
  ]);

  expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
  // It needs the supervised engine and the disposable home production-server.ts seeds.
  expect(JSON.parse(stdout)).toContain('manage-production.spec.ts');
});
