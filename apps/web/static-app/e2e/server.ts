import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { candidateDirectory } from './programs';
import { staticQuotaReadings } from './quota-fixture';
import { publishReport, staticSessions } from './report-fixture';
import { REVIEW_SETTINGS, storeReviews } from './review-fixture';
import { storeAt } from './store';
import { storeTasks } from './work-fixture';

/**
 * A web server and its pages, over a synthetic store in a home made for the run: quotas, a report of 5,000 Sessions, tasks
 * and reviews. The server has the clock of the machine, so everything is dated from the start of the run. Nothing else is
 * in that home, and nothing else is started.
 *
 * With `--demo` the server is a demo, which shows nothing of all that.
 */

const isDemo = process.argv.includes('--demo');
const PORT = isDemo ? '4186' : '4185';

const home = await realpath(await mkdtemp(path.join(tmpdir(), 'ai-usage-static-')));
try {
  const configuration = path.join(home, '.config', 'ai-usage');
  await mkdir(configuration, { mode: 0o700, recursive: true });
  await writeFile(
    path.join(configuration, 'machine.json'),
    `${JSON.stringify({ id: 'machine-one', label: 'Machine one' })}\n`,
    { mode: 0o600 },
  );
  await writeFile(
    path.join(configuration, 'config.json'),
    `${JSON.stringify({
      campaignLabelOverrides: [{ campaignKey: 'machine-two:claude-code:release', label: 'The spring release' }],
      ...REVIEW_SETTINGS,
    })}\n`,
    { mode: 0o600 },
  );
  // Another directory than the home, as it always is: what is read from the wrong one of the two is not there.
  const installation = path.join(home, 'installation');
  await mkdir(installation, { mode: 0o700 });
  // No client of a provider is in the empty directory that stands for the programs of the machine.
  const environment = {
    AI_USAGE_ROOT_DIR: installation,
    HOME: home,
    PATH: path.join(home, 'programs'),
    TZ: 'Europe/Paris',
  };
  const store = storeAt(path.join(configuration, 'usage-store.sqlite'), environment);
  const now = new Date();
  await store([
    {
      importedAt: now,
      items: staticQuotaReadings(now).map((observation) => ({ observation })),
      step: 'import-quota',
    },
  ]);
  await publishReport(store, now, staticSessions(now));
  await storeTasks(store, now);
  await storeReviews(store, now);

  const server = Bun.spawn([path.join(candidateDirectory(), 'bin/ai-usage-web')], {
    cwd: home,
    env: { ...environment, PORT, ...(isDemo ? { VITE_AI_USAGE_DEMO: '1' } : {}) },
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
