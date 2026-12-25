/**
 * Writes `source-warnings.json`: what the TypeScript engine says of the warnings of a collection, for the tests of
 * `src/sources/warnings.rs`. `docs/development.md` has the command.
 */
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const runtime = path.join(root, 'packages/usage-engine-runtime/src');
const { sanitizeSourceWarnings } = await import(path.join(runtime, 'source-warnings.ts'));

const NOW = new Date('2026-07-15T10:00:00.000Z');
const COUNTED = [
  'claudeDesktopSessions.clamped',
  'claudeDesktopSessions.invalidJson',
  'claudeDesktopSessions.notRegularFile',
  'claudeDesktopSessions.oversized',
  'claudeDesktopSessions.rejectedFormat',
  'claudeDesktopSessions.unreadable',
  'cursorCsv.sourceTurnsSkipped',
  'deferredUsageOwnership',
  'historyFileBudget',
  'historyRecordBudget',
  'launchEvidence.storeRefused',
  'malformedHistoryLine',
  'oversizedHistoryLine',
  'rowRetirement.emittedAndRetired',
  'rowRetirement.storeRefused',
  'rowSupersession.storeRefused',
  'skillObservationValidation',
  'unreadableHistoryFile',
  'unrecognizedRecordType',
];
const AFFECTING = ['claude.lineage-conflict', 'claude.lineage-partial', 'claude.lineage-unresolved'];
const UNCOUNTED = [
  'claudeDesktopSessions.truncated',
  'claudeDesktopSessions.wakeReadFailed',
  'claude.settings',
  'codex.threadMetadata',
  'collectionCache.unreadable',
  'collectionCache.unwritable',
  'skillObservationTruncated',
  'cursor.workspaceStorage',
  'cursorCsv.deferred',
  'cursorCsv.input',
  'cursorCsv.supersessionSkipped',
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
  ...AFFECTING.flatMap((operation) =>
    [undefined, 0, 1, 2, 1_000_000, 1_000_001].map((affectedSessions) => ({ operation, affectedSessions })),
  ),
  ...AFFECTING.map((operation) => ({ operation, rejectedRecords: 2 })),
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
const OF_THE_ENGINE = /^(rowRetirement|rowSupersession|launchEvidence)\./;
/** What the engine says comes before what a collector says, and a source shows only the first eight. */
const collector = COUNTED.filter((operation) => !OF_THE_ENGINE.test(operation)).map((operation, index) => ({
  operation,
  rejectedRecords: index + 1,
}));
const retention = { operation: 'claude.settings' };
const emitted = { operation: 'rowRetirement.emittedAndRetired', rejectedRecords: 1 };
const refused = { operation: 'rowRetirement.storeRefused', rejectedRecords: 2 };
const superseded = { operation: 'rowSupersession.storeRefused', rejectedRecords: 4 };
const launches = { operation: 'launchEvidence.storeRefused', rejectedRecords: 3 };
const lists = [
  [],
  collector,
  [...collector, retention],
  [...collector, retention, emitted, refused, launches],
  [...collector, launches, superseded, emitted, refused],
  [...collector.slice(0, 2), refused, ...collector.slice(2, 4), emitted],
];
const cases = [...warnings.map((warning) => [warning]), ...lists].map((collected) => ({
  told: sanitizeSourceWarnings('Codex sessions', collected, NOW),
  warnings: collected,
}));
const golden = path.join(import.meta.dirname, 'source-warnings.json');
await Bun.write(golden, `[\n${cases.map((entry) => JSON.stringify(entry)).join(',\n')}\n]\n`);
process.stdout.write(`${cases.length} collections\n`);
