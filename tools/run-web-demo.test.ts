import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDemoEnvironment, DEMO_HOST, DEMO_PORT, parseDemoRunMode } from './run-web-demo';

describe('web demo launcher', () => {
  test('uses a fixed loopback listener and an isolated child environment', () => {
    const temporaryHome = '/tmp/ai-usage-demo-test';
    const environment = createDemoEnvironment(temporaryHome, '/synthetic/bin');

    expect({ host: DEMO_HOST, port: DEMO_PORT }).toEqual({ host: '127.0.0.1', port: 4176 });
    expect(environment).toEqual({
      AI_USAGE_ROOT_DIR: temporaryHome,
      AI_USAGE_SVELTEKIT_PHASE: 'dev',
      BROWSER: 'none',
      HOME: temporaryHome,
      NO_COLOR: '1',
      PATH: '/synthetic/bin',
      TMPDIR: path.join(temporaryHome, 'tmp'),
      TZ: 'Europe/Paris',
      VITE_AI_USAGE_DEMO: '1',
      VITE_AI_USAGE_E2E: '0',
      XDG_CACHE_HOME: path.join(temporaryHome, '.cache'),
      XDG_CONFIG_HOME: path.join(temporaryHome, '.config'),
      XDG_DATA_HOME: path.join(temporaryHome, '.local', 'share'),
    });
    expect(environment.VITE_OPERATOR_SECRET).toBeUndefined();
    expect(environment.AI_USAGE_DATABASE_PATH).toBeUndefined();
    expect(environment.AI_USAGE_ENGINE_INSTANCE_ID).toBeUndefined();
    expect(environment.AI_USAGE_ENGINE_STATE_DIR).toBeUndefined();
    expect(environment.AI_USAGE_TEMP_ROOT).toBeUndefined();
  });

  test('serves what it built in a home of its own, which goes with it', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-demo-root-'));
    const tools = path.join(root, 'bin');
    await Promise.all([mkdir(tools), mkdir(path.join(root, 'tmp'))]);
    // The server of the demo says what it is given.
    const server = path.join(root, 'ai-usage-web');
    await writeFile(
      server,
      `#!${process.execPath}
import { existsSync, renameSync, writeFileSync } from 'node:fs';
const pages = existsSync(import.meta.dir + '/../web-demo/shell.html');
const started = ${JSON.stringify(path.join(root, 'started'))};
writeFileSync(started + '.partial', JSON.stringify({ cwd: process.cwd(), env: process.env, pages }));
renameSync(started + '.partial', started);
process.on('SIGTERM', () => process.exit(0));
setInterval(() => undefined, 1000);
`,
      { mode: 0o755 },
    );
    const artifact = { executable: server, reason: 'compiler-artifact', target: { name: 'ai-usage-web' } };
    await writeFile(path.join(tools, 'cargo'), `#!/bin/sh\necho '${JSON.stringify(artifact)}'\n`, { mode: 0o755 });
    await writeFile(
      path.join(tools, 'bun'),
      '#!/bin/sh\nfor out; do :; done\nmkdir "$out" && touch "$out/shell.html"\n',
      { mode: 0o755 },
    );
    const launcher = JSON.stringify(path.join(import.meta.dir, 'run-web-demo.ts'));
    const run = `import { runWebDemo } from ${launcher};
process.exitCode = await runWebDemo('build-and-serve', ${JSON.stringify(root)});`;
    const demo = Bun.spawn([process.execPath, '--no-orphans', '--no-env-file', '--eval', run], {
      env: {
        AI_USAGE_DATABASE_PATH: '/operator/store.sqlite',
        HOME: '/operator',
        PATH: `${tools}:${process.env.PATH ?? ''}`,
        PORT: '3000',
        TMPDIR: path.join(root, 'tmp'),
      },
      stderr: 'inherit',
      stdin: 'ignore',
      stdout: 'ignore',
    });
    try {
      const started = path.join(root, 'started');
      const deadline = Date.now() + 10_000;
      while (!existsSync(started) && Date.now() < deadline) {
        await Bun.sleep(10);
      }
      const { cwd, env, pages } = JSON.parse(await readFile(started, 'utf8'));
      const [home] = await readdir(path.join(root, 'tmp'));
      expect(home).toStartWith('ai-usage-demo-');
      expect(pages).toBe(true);
      expect(cwd).toEndWith(path.join('tmp', home ?? ''));
      expect(env).toEqual(createDemoEnvironment(path.join(root, 'tmp', home ?? ''), env.PATH));

      demo.kill('SIGTERM');
      await demo.exited;
      expect(await readdir(path.join(root, 'tmp'))).toEqual([]);
    } finally {
      demo.kill('SIGKILL');
      await rm(root, { force: true, recursive: true });
    }
  }, 20_000);

  test('splits finite preparation from the supervised demo server', () => {
    expect(parseDemoRunMode([])).toBe('build-and-serve');
    expect(parseDemoRunMode(['--prepare-only'])).toBe('prepare-only');
    expect(parseDemoRunMode(['--serve-only'])).toBe('serve-only');
    expect(() => parseDemoRunMode(['--prepare-only', '--serve-only'])).toThrow(
      'Usage: run-web-demo.ts [--prepare-only|--serve-only]',
    );
  });
});
