import { storeInterruptedWrite } from '../scenarios/store-interrupted-write';
import type { Mutation } from './mutation';

const QUOTA_WRITER = 'packages/usage-store/src/provider-quota-store.ts';
const PUBLISHER = 'packages/usage-store/src/served-report-store.ts';

/** What each of these breaks shows only once the application was killed at the wrong moment. */
export const INTERRUPTION_MUTATIONS: readonly Mutation[] = [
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
];
