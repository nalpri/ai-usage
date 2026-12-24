import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { importProviderQuotaBatch } from '@ai-usage/usage-store/testing';
import { runPromise } from 'effect/Effect';
import { staticQuotaReadings } from './quota-fixture';

/**
 * The Rust web server of a candidate and its pages, over a synthetic store in a home made for the run. The server has the
 * clock of the machine, so the readings are dated from the start of the run. Nothing else is in that home, and nothing
 * else is started.
 */

const candidate = process.env.AI_USAGE_STATIC_E2E_CANDIDATE;
if (candidate === undefined || !path.isAbsolute(candidate)) {
  throw new Error('AI_USAGE_STATIC_E2E_CANDIDATE names no candidate. Make one: bun run build:rust --out <directory>');
}
const PORT = '4185';

const home = await realpath(await mkdtemp(path.join(tmpdir(), 'ai-usage-static-')));
try {
  const configuration = path.join(home, '.config', 'ai-usage');
  await mkdir(configuration, { mode: 0o700, recursive: true });
  await writeFile(
    path.join(configuration, 'machine.json'),
    `${JSON.stringify({ id: 'machine-one', label: 'Machine one' })}\n`,
    { mode: 0o600 },
  );
  await runPromise(
    importProviderQuotaBatch({
      checkpointUpdates: [],
      dbPath: path.join(configuration, 'usage-store.sqlite'),
      items: staticQuotaReadings(new Date()).map((observation) => ({ observation })),
    }),
  );

  const server = Bun.spawn([path.join(candidate, 'bin', 'ai-usage-web')], {
    cwd: home,
    env: { HOME: home, PORT, TZ: 'Europe/Paris' },
    stderr: 'inherit',
    stdin: 'ignore',
    stdout: 'inherit',
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => server.kill('SIGTERM'));
  }
  process.exitCode = await server.exited;
} finally {
  rmSync(home, { force: true, recursive: true });
}
