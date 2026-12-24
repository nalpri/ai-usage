import type { Fault } from '../replay/faults';
import type { Scenario } from '../replay/replay';
import { engineCommandRefusal } from '../scenarios/engine-command-refusal';
import { engineToldToEnd } from '../scenarios/engine-told-to-end';
import { quotaTwoAccounts } from '../scenarios/quota-two-accounts';
import { quotaWindowCoverage } from '../scenarios/quota-window-coverage';
import { reportPinnedRevision } from '../scenarios/report-pinned-revision';
import { GIVES_UP_ITS_COMMAND } from './store';

/** A change of the implementation that nobody can observe where the comparison looks. It must go unreported. */
export interface Variation {
  readonly change: Fault;
  readonly id: string;
  readonly scenario: Scenario;
}

/** Fails when it leaves the bytes of the store as they were: it would then show nothing. */
const REWRITE_STORE = `
  const { Database } = require('bun:sqlite');
  const { readFileSync } = require('node:fs');
  const file = process.env.HOME + '/.config/ai-usage/usage-store.sqlite';
  const before = readFileSync(file);
  const store = new Database(file);
  store.run('CREATE TABLE padding (value TEXT)');
  store.run('INSERT INTO padding VALUES (hex(randomblob(50000)))');
  store.run('DROP TABLE padding');
  store.run('VACUUM');
  store.run('PRAGMA wal_checkpoint(TRUNCATE)');
  store.close();
  process.exit(before.equals(readFileSync(file)) ? 1 : 0);`;

export const VARIATIONS: readonly Variation[] = [
  {
    change: { action: 'import', kind: 'excess', program: REWRITE_STORE },
    id: 'store-pages-written-again',
    scenario: quotaWindowCoverage,
  },
  {
    change: {
      file: 'apps/cli/src/quota.ts',
      from: 'JSON.stringify(dataset, null, 2)',
      kind: 'source',
      to: 'JSON.stringify(Object.fromEntries(Object.entries(dataset).reverse()))',
    },
    id: 'feed-with-its-keys-in-another-order',
    scenario: quotaWindowCoverage,
  },
  {
    change: {
      file: 'packages/usage-store/src/served-revision.ts',
      from: 'const rowJson = JSON.stringify(row);',
      kind: 'source',
      to: 'const rowJson = JSON.stringify(Object.fromEntries(Object.entries(row).reverse()));',
    },
    id: 'stored-rows-with-their-keys-in-another-order',
    scenario: reportPinnedRevision,
  },
  {
    change: { action: 'first-collection', kind: 'excess', program: REWRITE_STORE },
    id: 'report-store-pages-written-again',
    scenario: reportPinnedRevision,
  },
  {
    // It is told to end only once each command is over. `engine.told-to-end` looks at the moment before.
    change: GIVES_UP_ITS_COMMAND,
    id: 'commands-given-up-by-an-engine-that-is-told-to-end',
    scenario: engineCommandRefusal,
  },
  {
    // What a command does is compared and not when it begins: the engine is told to end only once it has.
    change: {
      file: 'packages/usage-engine-runtime/src/runtime-command-coordinator.ts',
      from: 'const job = commandDrain.queue.shift();',
      kind: 'source',
      to: 'await Bun.sleep(2000);\n        const job = commandDrain.queue.shift();',
    },
    id: 'commands-that-wait-before-they-begin',
    scenario: engineToldToEnd,
  },
  {
    // It then only waits until the lock is gone. Who looked is known all the same: the lock is watched from the start.
    change: {
      file: 'packages/local-machine/src/machine-config.ts',
      from: 'if (await removeStaleConfigLock(lockPath)) {',
      kind: 'source',
      to: `const looked: Set<string> = ((globalThis as { looked?: Set<string> }).looked ??= new Set());
      if (!looked.has(lockPath) && looked.add(lockPath) && (await removeStaleConfigLock(lockPath))) {`,
    },
    id: 'writer-that-looks-at-a-lock-once',
    scenario: engineToldToEnd,
  },
  {
    // As on a disk that a busy machine keeps waiting: the log gives the write up and says so.
    change: {
      file: 'packages/effect-runtime/src/node/file-sink.ts',
      from: 'const metadata = await handle.stat();',
      kind: 'source',
      to: 'await Bun.sleep(1500);\n  const metadata = await handle.stat();',
    },
    id: 'log-that-waits-for-its-disk',
    scenario: quotaTwoAccounts,
  },
];
