/**
 * Writes `source-warnings.json`: what the TypeScript engine says of the warnings of a Codex collection, for the tests of
 * `src/sources/warnings.rs`. `docs/development.md` has the command.
 */
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const runtime = path.join(root, 'packages/usage-engine-runtime/src');
const { sanitizeSourceWarnings } = await import(path.join(runtime, 'source-warnings.ts'));

const NOW = new Date('2026-07-15T10:00:00.000Z');
const COUNTED = [
  'deferredUsageOwnership',
  'historyFileBudget',
  'malformedHistoryLine',
  'oversizedHistoryLine',
  'rowRetirement.emittedAndRetired',
  'rowRetirement.storeRefused',
  'unreadableHistoryFile',
  'unrecognizedRecordType',
];
const UNCOUNTED = [
  'codex.threadMetadata',
  'collectionCache.unreadable',
  'collectionCache.unwritable',
  'unlistedHistoryDirectory',
];
const metrics = (rejectedRecords, affectedSessions, lastObservedAt) => ({
  operation: 'metricValidation',
  rejectedRecords,
  ...(affectedSessions === undefined ? {} : { affectedSessions }),
  ...(lastObservedAt === undefined ? {} : { lastObservedAt }),
});

const warnings = [
  ...COUNTED.flatMap((operation) =>
    [undefined, 0, 1, 2, 1_000_000, 1_000_001].map((rejectedRecords) => ({ operation, rejectedRecords })),
  ),
  ...['historyFileBudget', 'unreadableHistoryFile', 'malformedHistoryLine'].flatMap((operation) =>
    [0, 1, 1_000_001].map((withheldSessions) => ({ operation, rejectedRecords: 3, withheldSessions })),
  ),
  ...UNCOUNTED.map((operation) => ({ operation })),
  metrics(1, 1, '2026-07-15T10:00:00.000Z'),
  metrics(1, 1, '2026-07-15T10:00:00.001Z'),
  metrics(2, 1, '2026-07-08T10:00:00.000Z'),
  metrics(2, 1, '2026-07-08T09:59:59.999Z'),
  metrics(5, 4, '2026-01-02T23:59:59.999Z'),
  metrics(5, 5, '2026-07-14T00:00:00.000Z'),
  metrics(5, 6, '2026-07-14T00:00:00.000Z'),
  metrics(5, 0, '2026-07-14T00:00:00.000Z'),
  metrics(5, undefined, '2026-07-14T00:00:00.000Z'),
  metrics(5, 4),
  metrics(1, 1),
  metrics(0, 1, '2026-07-14T00:00:00.000Z'),
  metrics(1_000_001, 1, '2026-07-14T00:00:00.000Z'),
  { operation: 'somethingNew', rejectedRecords: 2 },
  { operation: 'somethingNew' },
];
/** One at a time, for a source shows only the first ones. */
const cases = warnings.map((warning) => ({
  told: sanitizeSourceWarnings('Codex sessions', [warning], NOW)[0],
  warning,
}));
const golden = path.join(import.meta.dirname, 'source-warnings.json');
await Bun.write(golden, `[\n${cases.map((entry) => JSON.stringify(entry)).join(',\n')}\n]\n`);
process.stdout.write(`${cases.length} warnings\n`);
