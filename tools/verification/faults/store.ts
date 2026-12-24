import type { Fault } from '../replay/faults';
import { engineToldToEnd } from '../scenarios/engine-told-to-end';
import { quotaTwoAccounts } from '../scenarios/quota-two-accounts';
import { storeInterruptedWrite } from '../scenarios/store-interrupted-write';
import { storeMissing } from '../scenarios/store-missing';
import type { Mutation } from './mutation';

const QUOTA_WRITER = 'packages/usage-store/src/provider-quota-store.ts';
const PUBLISHER = 'packages/usage-store/src/served-report-store.ts';

const CONNECTIONS = 'packages/usage-store/src/connections.ts';

/**
 * An engine that publishes nothing more once it is told to end, whatever it promised. Its commands are slow to publish,
 * so that one that is not waited for is always cut short.
 */
export const GIVES_UP_ITS_COMMAND: Fault = {
  file: 'packages/usage-engine-runtime/src/live.ts',
  from: `    await ensureStarted(signal);
    await run((service) => service.publish, signal);
    return await currentSnapshot(signal);
  };

  const stopAutonomousCollection = async (): Promise<void> => await run((service) => service.stopAutonomousCollection);`,
  kind: 'source',
  to: `    await Bun.sleep(400);
    if (isToldToEnd) {
      throw new Error('told to end');
    }
    await ensureStarted(signal);
    await run((service) => service.publish, signal);
    return await currentSnapshot(signal);
  };

  let isToldToEnd = false;
  const stopAutonomousCollection = async (): Promise<void> => {
    isToldToEnd = true;
    await run((service) => service.stopAutonomousCollection);
  };`,
};

/** Some show only once the application was killed at the wrong moment, the others where there is nothing to read. */
export const STORE_MUTATIONS: readonly Mutation[] = [
  {
    // It has a patience of its own, shorter than that of whoever writes the file it waits for.
    fault: {
      file: 'packages/usage-engine-runtime/src/runtime-lifecycle.ts',
      from: 'await dependencies.settleCommands();',
      kind: 'source',
      to: 'setTimeout(() => process.exit(0), 4000);\n        await dependencies.settleCommands();',
    },
    id: 'engine-told-to-end-gives-up-its-command-after-four-seconds',
    invariants: ['public-files', 'carried-out', 'after-the-next-start'],
    parity: {
      // It leaves its lock behind, which the next engine takes away.
      'parity.files': ['told-to-end', 'started-again'],
      'parity.stored': ['told-to-end', 'store', 'started-again', 'store-started-again'],
    },
    scenario: engineToldToEnd,
  },
  {
    fault: GIVES_UP_ITS_COMMAND,
    id: 'engine-told-to-end-gives-up-its-command',
    // The next engine publishes the name all the same: only the report that was promised is missing meanwhile.
    invariants: ['carried-out'],
    parity: {
      'parity.stored': ['told-to-end', 'store', 'started-again', 'store-started-again'],
    },
    scenario: engineToldToEnd,
  },
  {
    fault: {
      file: 'packages/usage-engine-runtime/src/runtime-command-coordinator.ts',
      from: 'for (const job of [...commandQueue.splice(0), ...policyCommandQueue.splice(0)]) {',
      kind: 'source',
      to: 'for (const job of policyCommandQueue.splice(0)) {',
    },
    id: 'engine-told-to-end-carries-out-what-waited',
    invariants: ['public-files', 'carried-out', 'after-the-next-start'],
    parity: {
      'parity.files': ['told-to-end'],
      'parity.stored': ['told-to-end', 'store', 'store-started-again'],
    },
    scenario: engineToldToEnd,
  },
  {
    fault: {
      file: QUOTA_WRITER,
      from: 'inTransaction(db, () => {\n          for (const item of input.items) {',
      kind: 'source',
      to: `inTransaction(db, () => {
          for (const checkpoint of input.checkpointUpdates) {
            upsertQuotaCheckpoint(db, checkpoint, updatedAt);
          }
        });
        inTransaction(db, () => {
          for (const item of input.items) {`,
    },
    id: 'cursor-advances-before-its-events-are-stored',
    invariants: ['nothing-half-imported', 'nothing-pretended-after-restart', 'imported-after-restart', 'imported-once'],
    parity: {
      'parity.stored': [
        'import-interrupted',
        'restart',
        'import',
        'import-again',
        'publish-interrupted',
        'publish-again',
      ],
    },
    scenario: storeInterruptedWrite,
  },
  {
    fault: {
      file: PUBLISHER,
      from: "visitPublicationPhase('after-pointer');",
      kind: 'source',
      to: "database.exec('COMMIT'); database.exec('BEGIN IMMEDIATE');\nvisitPublicationPhase('after-pointer');",
    },
    id: 'publication-is-visible-before-it-ends',
    invariants: ['previous-revision-stays'],
    parity: {
      'parity.result': ['publish-again'],
      'parity.stored': ['publish-interrupted', 'publish-again'],
    },
    scenario: storeInterruptedWrite,
  },
  {
    fault: {
      file: PUBLISHER,
      from: "visitPublicationPhase('after-pointer');",
      kind: 'source',
      to: `if (process.env.VERIFICATION_INTERRUPTION === 'publication') { database.exec('COMMIT'); }
visitPublicationPhase('after-pointer');`,
    },
    id: 'publication-is-over-when-it-is-killed',
    invariants: ['killed-while-writing', 'previous-revision-stays'],
    parity: {
      'parity.result': ['publish-again', 'publish-interrupted'],
      'parity.stored': ['publish-interrupted', 'publish-again'],
    },
    scenario: storeInterruptedWrite,
  },
  {
    fault: {
      file: PUBLISHER,
      from: "visitPublicationPhase('after-pointer');",
      kind: 'source',
      // A run that ends has written them all, so only the killed one stops between the two.
      to: `if (process.env.VERIFICATION_INTERRUPTION === 'publication') {
  database.query('DELETE FROM served_report_rows WHERE revision = ?').run(input.revision);
  database.exec('COMMIT'); database.exec('BEGIN IMMEDIATE');
}
visitPublicationPhase('after-pointer');`,
    },
    id: 'publication-names-a-revision-before-its-rows',
    invariants: ['previous-revision-stays'],
    parity: { 'parity.stored': ['publish-interrupted', 'publish-again'] },
    scenario: storeInterruptedWrite,
  },
  {
    fault: {
      file: CONNECTIONS,
      from: `      if (!databaseStat) {
        throw usageStoreError('openUsageStoreReader',`,
      kind: 'source',
      to: `      if (!databaseStat) {
        fs.writeFileSync(dbPath, '', { mode: 0o600 });
        throw usageStoreError('openUsageStoreReader',`,
    },
    id: 'reader-makes-the-store-it-does-not-find',
    invariants: ['commands', 'effects', 'endings', 'no-store-made', 'pages', 'unsound-stores'],
    parity: {
      'parity.result': ['feed', 'pages', 'report'],
      'parity.stored': ['delegations', 'feed', 'pages', 'report'],
    },
    scenario: storeMissing,
  },
  {
    fault: {
      file: CONNECTIONS,
      from: `      if (!databaseStat) {
        throw usageStoreError('openUsageStoreReader',`,
      kind: 'source',
      to: `      if (!databaseStat) {
        fs.writeFileSync(\`\${dbPath}.missing\`, '');
        throw usageStoreError('openUsageStoreReader',`,
    },
    id: 'reader-leaves-a-file-behind',
    invariants: ['effects', 'public-files'],
    parity: { 'parity.files': ['delegations'] },
    scenario: storeMissing,
  },
  {
    fault: {
      action: 'feed',
      kind: 'excess',
      program: `require('node:fs').writeFileSync(
        process.env.HOME + '/.config/ai-usage/usage-store.sqlite-wal', 'x', { mode: 0o600 });`,
    },
    id: 'reader-leaves-a-log-beside-no-store',
    invariants: ['effects', 'public-files'],
    parity: { 'parity.files': ['feed'] },
    scenario: storeMissing,
  },
  {
    fault: {
      action: 'feed',
      kind: 'excess',
      // It says nothing new, so that what the store holds stays the same. Only its files tell.
      program: `const { Database } = require('bun:sqlite');
        const store = new Database(process.env.HOME + '/.config/ai-usage/usage-store.sqlite');
        const { user_version } = store.query('PRAGMA user_version').get();
        store.run('PRAGMA user_version = ' + user_version);
        store.run('PRAGMA wal_checkpoint(TRUNCATE)');
        store.close();`,
    },
    id: 'reader-folds-the-log-into-the-store',
    invariants: ['public-files'],
    parity: { 'parity.files': ['feed'] },
    scenario: quotaTwoAccounts,
  },
];
