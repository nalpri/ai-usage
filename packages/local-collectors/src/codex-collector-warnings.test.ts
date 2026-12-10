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
    withheldSessions: { omitted: 0, unreadable: 0 },
    workObservations: [],
  };
};

const collect = (result: CodexUsageSessionsResult) => {
  const storage = new TestMemoryStorage();
  // The collector reads only when the Codex sessions directory exists.
  storage.writeText('.codex/sessions/2026/rollout-present.jsonl', '');
  return Effect.runPromise(
    collectCodexResultWith(Effect.succeed(result)).pipe(Effect.provideService(LocalHistoryStorage, storage)),
  );
};

describe('Codex collector warnings', () => {
  test('state lost usage first, then validation, then skill evidence, then the session cache', async () => {
    const collected = await collect(everyWarningResult());
    // The engine publishes at most eight warnings per source (ADR 0095), so what the pass could not
    // read or left out comes before what it read but rejected, then skill evidence, and a cache that
    // could not be saved, which costs time and never usage, comes last.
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
    ]);
  });
});
