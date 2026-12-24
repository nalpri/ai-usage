/**
 * The TypeScript side of `../typescript.rs`: `bun peer.js <operation> <JSON input>`, one JSON line for each answer.
 * It needs the dependencies of the application, and works on the paths it is given.
 */
import path from 'node:path';
import { fill, publish } from './reports.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const say = (answer) => process.stdout.write(`${JSON.stringify(answer)}\n`);

/** From now on it is `now` for everything that asks. */
const stopClockAt = (now) => {
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...given) {
      super(...(given.length === 0 ? [now] : given));
    }
    static now() {
      return RealDate.parse(now);
    }
  };
};

const operations = {
  /** Takes the lease and keeps it until the input ends. */
  hold: async ({ databasePath, instanceId, stateDirectory }) => {
    const { acquireUsageEngineLock } = await load('apps/usage-engine/src/engine-lock.ts');
    // Starts that race are told to begin together.
    say({ outcome: 'ready' });
    const lines = Bun.stdin.stream().getReader();
    await lines.read();
    let lock;
    try {
      lock = await acquireUsageEngineLock({ databasePath, instanceId, stateDirectory });
    } catch (error) {
      const isContended = error.name === 'UsageEngineWriterLockContendedError';
      say({ message: error.message, outcome: isContended ? 'contended' : 'failed' });
      return;
    }
    say({ message: lock.path, outcome: 'acquired' });
    await lines.read();
    await lock.release();
    say({ outcome: 'released' });
  },
  inspect: async ({ databasePath }) => {
    const { inspectUsageEngineLock } = await load('apps/usage-engine/src/engine-lock.ts');
    say(await inspectUsageEngineLock(databasePath));
  },
  /** Opens stores to write them, which migrates them, at an instant of the test. */
  migrate: async ({ dbPaths, now }) => {
    stopClockAt(now);
    const { initializeUsageStore } = await load('packages/usage-store/src/testing.ts');
    const { runPromise } = await load('node_modules/effect/dist/Effect.js');
    for (const dbPath of dbPaths) {
      await runPromise(initializeUsageStore({ dbPath }));
    }
    say({ migrated: dbPaths.length });
  },
  /** Opens a store to write it, which migrates it, and imports one batch of quota readings. */
  import: async ({ batch, dbPath }) => {
    const { importProviderQuotaBatch } = await load('packages/usage-store/src/testing.ts');
    const { runPromise } = await load('node_modules/effect/dist/Effect.js');
    const importedAt = new Date(batch.importedAt);
    say(await runPromise(importProviderQuotaBatch({ ...batch, dbPath, importedAt })));
  },
  /** Makes a store with Sessions of every kind. */
  fill: async (asked) => say(await fill(asked)),
  /** Publishes the report of a store, at an instant of the test. */
  publish: async (asked) => {
    stopClockAt(asked.now);
    say(await publish(asked));
  },
};

const [operation = '', input = ''] = process.argv.slice(2);
await operations[operation](JSON.parse(input));
