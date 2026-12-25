import { describe, expect, test } from 'bun:test';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import { LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { TestMemoryStorage } from '@ai-usage/local-machine/testing/memory-storage';
import { completeSkillObservationCollection } from '@ai-usage/report-core/skill-observation';
import { Effect } from 'effect';
import type { CodexUsageSessionsResult } from './codex-history';
import { collectCodexResultWith } from './collectors/codex';

const failure = (operation: string, filePath: string) =>
  new LocalHistoryError({ operation, path: filePath, cause: new Error('fixture failure') });

/** A Codex read result that raises every warning the Codex collector can emit. */
const everyWarningResult = (): CodexUsageSessionsResult => {
  const observationCompleteness = completeSkillObservationCollection();
  observationCompleteness.invocation.truncated = true;
  return {
    archivedWalkFailure: failure('readDir', '/fixture/.codex/archived_sessions'),
    cachePersistence: 'unwritable',
    launchEvidence: [],
    listedFiles: 4,
    malformedLines: 2,
    metricWarningContext: { affectedSessions: 1 },
    observationCompleteness,
    observations: [],
    omittedFiles: 3,
    oversizedLines: 5,
    ownershipDeferredSessions: 6,
    readFailures: [failure('readLines', '/fixture/.codex/sessions/rollout-unreadable.jsonl')],
    rejectedMetricRecords: 7,
    rejectedSkillObservationRecords: 8,
    retiredSourceSessionIds: [],
    sessions: [],
    threadMetadataFailure: failure('openDatabase', '/fixture/.codex/state.sqlite'),
    unrecognizedRecords: 2,
    unrecognizedTypes: ['future_kind'],
    withheldSessions: { omitted: 0, unreadable: 0 },
    workObservations: [],
  };
};

/** A Codex read result that raises no warning. */
const quietResult = (): CodexUsageSessionsResult => ({
  archivedWalkFailure: null,
  cachePersistence: 'unchanged',
  launchEvidence: [],
  listedFiles: 1,
  malformedLines: 0,
  metricWarningContext: { affectedSessions: 0 },
  observationCompleteness: completeSkillObservationCollection(),
  observations: [],
  omittedFiles: 0,
  oversizedLines: 0,
  ownershipDeferredSessions: 0,
  readFailures: [],
  rejectedMetricRecords: 0,
  rejectedSkillObservationRecords: 0,
  retiredSourceSessionIds: [],
  sessions: [],
  threadMetadataFailure: null,
  unrecognizedRecords: 0,
  unrecognizedTypes: [],
  withheldSessions: { omitted: 0, unreadable: 0 },
  workObservations: [],
});

const collect = (result: CodexUsageSessionsResult) => {
  const storage = new TestMemoryStorage();
  // The collector reads only when the Codex sessions directory exists.
  storage.writeText('.codex/sessions/2026/rollout-present.jsonl', '');
  return Effect.runPromise(
    collectCodexResultWith(Effect.succeed(result)).pipe(Effect.provideService(LocalHistoryStorage, storage)),
  );
};

describe('Codex collector warnings', () => {
  test('state lost usage first, then validation, then skill evidence, then the session cache, then unrecognized records', async () => {
    const collected = await collect(everyWarningResult());
    // The engine publishes at most eight warnings per source (ADR 0095), so what the pass could not
    // read or left out comes before what it read but rejected, then skill evidence, then a cache that
    // could not be saved, which costs time and never usage, and last the records nothing collected
    // depends on.
    expect(collected.warnings.map(({ operation }) => operation)).toEqual([
      'unreadableHistoryFile',
      'historyFileBudget',
      'unlistedHistoryDirectory',
      'deferredUsageOwnership',
      'codex.threadMetadata',
      'malformedHistoryLine',
      'oversizedHistoryLine',
      'metricValidation',
      'skillObservationValidation',
      'skillObservationTruncated',
      'collectionCache.unwritable',
      'unrecognizedRecordType',
    ]);
    expect(collected.warnings.every(({ harness }) => harness === 'codex')).toBe(true);
  });

  test('keeps that order when only some warnings apply', async () => {
    const collected = await collect({
      ...everyWarningResult(),
      archivedWalkFailure: null,
      ownershipDeferredSessions: 0,
      threadMetadataFailure: null,
      rejectedSkillObservationRecords: 0,
    });
    expect(collected.warnings.map(({ operation }) => operation)).toEqual([
      'unreadableHistoryFile',
      'historyFileBudget',
      'malformedHistoryLine',
      'oversizedHistoryLine',
      'metricValidation',
      'skillObservationTruncated',
      'collectionCache.unwritable',
      'unrecognizedRecordType',
    ]);
  });

  test.each(['unreadable', 'unwritable', 'oversize'] as const)(
    'warns about an %s session cache only when the pass listed at least one rollout',
    async (cachePersistence) => {
      const none = await collect({ ...quietResult(), cachePersistence, listedFiles: 0 });
      expect(none.warnings).toEqual([]);

      const one = await collect({ ...quietResult(), cachePersistence, listedFiles: 1 });
      expect(one.warnings.map(({ operation }) => operation)).toEqual([`collectionCache.${cachePersistence}`]);
    },
  );

  test('names the unrecognized record types it kept, and says type or layout', async () => {
    const collected = await collect({ ...quietResult(), unrecognizedRecords: 2, unrecognizedTypes: ['future_kind'] });
    expect(collected.warnings).toEqual([
      {
        harness: 'codex',
        operation: 'unrecognizedRecordType',
        message:
          'Ignored 2 codex history record(s) of a type or layout this reader does not recognize (types: future_kind); nothing collected depends on them.',
        rejectedRecords: 2,
      },
    ]);
  });

  test('leaves the type list out when only a line of another layout was counted', async () => {
    const collected = await collect({ ...quietResult(), unrecognizedRecords: 1, unrecognizedTypes: [] });
    expect(collected.warnings).toEqual([
      {
        harness: 'codex',
        operation: 'unrecognizedRecordType',
        message:
          'Ignored 1 codex history record(s) of a type or layout this reader does not recognize; nothing collected depends on them.',
        rejectedRecords: 1,
      },
    ]);
  });
});
